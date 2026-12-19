import * as alphaTab from '@coderline/alphatab';

export const RH_CHANNELS = [0, 1] as const;
export const LH_CHANNELS = [2, 3] as const;
export const ALPHATAB_METRONOME_CHANNEL = 16;

/**
 * Clones a 1-track, 2-staff piano score into a temporary 2-track score so that
 * Right Hand (staff 0 -> channels 0/1) and Left Hand (staff 1 -> channels 2/3)
 * get independent MIDI channels, enabling live mid-playback RH/LH mute/solo
 * while keeping the rendered grand-staff brace intact.
 */
export function buildDualChannelPianoMidi(
  score: alphaTab.model.Score,
  settings: alphaTab.Settings,
): alphaTab.midi.MidiFile | null {
  if (score.tracks.length !== 1 || score.tracks[0].staves.length < 2) {
    return null;
  }

  try {
    const raw = alphaTab.model.JsonConverter.scoreToJsObject(score);
    const cloned = alphaTab.model.JsonConverter.jsObjectToScore(raw, settings);
    const origTrack = cloned.tracks[0];
    if (!origTrack || origTrack.staves.length < 2) return null;

    const staves = [...origTrack.staves];
    const baseProgram = origTrack.playbackInfo.program;
    const baseVolume = origTrack.playbackInfo.volume;
    const baseBalance = origTrack.playbackInfo.balance;

    // Keep staff 0 on Track 0 (channels 0/1)
    origTrack.staves = [staves[0]];
    staves[0].track = origTrack;
    staves[0].index = 0;
    origTrack.playbackInfo.primaryChannel = RH_CHANNELS[0];
    origTrack.playbackInfo.secondaryChannel = RH_CHANNELS[1];

    // Move remaining staves (staff 1 = Left Hand) to Track 1 (channels 2/3)
    const lhTrack = new alphaTab.model.Track();
    lhTrack.name = `${origTrack.name} LH`;
    lhTrack.shortName = 'LH';
    lhTrack.playbackInfo.program = baseProgram;
    lhTrack.playbackInfo.volume = baseVolume;
    lhTrack.playbackInfo.balance = baseBalance;
    lhTrack.playbackInfo.primaryChannel = LH_CHANNELS[0];
    lhTrack.playbackInfo.secondaryChannel = LH_CHANNELS[1];
    lhTrack.playbackInfo.isMute = false;
    lhTrack.playbackInfo.isSolo = false;

    for (let i = 1; i < staves.length; i++) {
      const s = staves[i];
      s.track = lhTrack;
      s.index = i - 1;
      lhTrack.staves.push(s);
    }

    cloned.addTrack(lhTrack);
    cloned.finish(settings);

    const midiFile = new alphaTab.midi.MidiFile();
    const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midiFile);
    const generator = new alphaTab.midi.MidiFileGenerator(cloned, settings, handler);
    generator.generate();
    return midiFile;
  } catch (err) {
    console.warn('[handAudio] Failed to build dual-channel MIDI:', err);
    return null;
  }
}

interface SustainSpan {
  startTick: number;
  endTick: number;
}

/**
 * Extracts global piano sustain pedal spans [downTick, upTick] from all staves
 * of the primary track (real piano right pedal sustains both RH and LH dampers).
 */
function extractSustainPedalSpans(score: alphaTab.model.Score): SustainSpan[] {
  const track = score.tracks[0];
  if (!track || score.masterBars.length === 0) return [];

  const barStarts: number[] = [];
  const barDurs: number[] = [];
  for (let i = 0; i < score.masterBars.length; i++) {
    const mb = score.masterBars[i];
    const start = mb.start;
    const end =
      i + 1 < score.masterBars.length
        ? score.masterBars[i + 1].start
        : start + mb.calculateDuration();
    barStarts.push(start);
    barDurs.push(Math.max(1, end - start));
  }
  const scoreEndTick =
    barStarts.length > 0
      ? barStarts[barStarts.length - 1] + barDurs[barDurs.length - 1]
      : 0;

  const rawMarkers: Array<{ tick: number; type: alphaTab.model.SustainPedalMarkerType }> = [];
  for (const staff of track.staves) {
    for (const bar of staff.bars) {
      if (!bar.sustainPedals || bar.sustainPedals.length === 0) continue;
      const bStart = barStarts[bar.index] ?? bar.masterBar.start;
      const bDur = barDurs[bar.index] ?? bar.masterBar.calculateDuration();
      for (const m of bar.sustainPedals) {
        const tick = Math.round(bStart + bDur * Math.max(0, Math.min(1, m.ratioPosition)));
        rawMarkers.push({ tick, type: m.pedalType });
      }
    }
  }

  if (rawMarkers.length === 0) return [];

  // Process Up (2) before Down (0) when at the exact same tick for crisp re-pedaling
  rawMarkers.sort((a, b) => a.tick - b.tick || b.type - a.type);

  const spans: SustainSpan[] = [];
  let activeDown: number | null = null;
  for (const m of rawMarkers) {
    if (m.type === alphaTab.model.SustainPedalMarkerType.Down) {
      if (activeDown !== null && m.tick > activeDown) {
        spans.push({ startTick: activeDown, endTick: Math.max(activeDown + 1, m.tick - 12) });
      }
      activeDown = m.tick;
    } else if (m.type === alphaTab.model.SustainPedalMarkerType.Up) {
      if (activeDown !== null) {
        if (m.tick > activeDown) {
          spans.push({ startTick: activeDown, endTick: m.tick });
        }
        activeDown = null;
      }
    }
  }
  if (activeDown !== null && scoreEndTick > activeDown) {
    spans.push({ startTick: activeDown, endTick: scoreEndTick });
  }

  return spans;
}

/**
 * Applies realistic acoustic piano sustain pedal to an alphaTab MidiFile.
 * Because alphaTab's built-in TinySoundFont ignores MIDI CC64 (HoldPedal), we extend
 * NoteOff ticks for any note released inside a [Ped. ... *] span up to the pedal release
 * tick (clamped safely before any re-strike of the same pitch on the same channel).
 * We also append standard MIDI CC64 events for spec completeness.
 */
export function applySustainPedalToMidi(
  midiFile: alphaTab.midi.MidiFile,
  score: alphaTab.model.Score,
): boolean {
  const spans = extractSustainPedalSpans(score);
  if (spans.length === 0) return false;

  const NOTE_ON = alphaTab.midi.MidiEventType.NoteOn;
  const NOTE_OFF = alphaTab.midi.MidiEventType.NoteOff;
  const END_OF_TRACK = alphaTab.midi.MidiEventType.EndOfTrack;

  type NotePair = {
    onEv: alphaTab.midi.NoteOnEvent;
    offEv: alphaTab.midi.NoteOffEvent;
  };
  const pairsByKey = new Map<string, NotePair[]>();
  const openByKey = new Map<string, alphaTab.midi.NoteOnEvent[]>();
  const activeChannels = new Set<number>();

  for (const ev of midiFile.events) {
    if (ev.command === NOTE_ON) {
      const onEv = ev as alphaTab.midi.NoteOnEvent;
      activeChannels.add(onEv.channel);
      const k = `${onEv.channel}:${onEv.noteKey}`;
      let q = openByKey.get(k);
      if (!q) {
        q = [];
        openByKey.set(k, q);
      }
      q.push(onEv);
    } else if (ev.command === NOTE_OFF) {
      const offEv = ev as alphaTab.midi.NoteOffEvent;
      const k = `${offEv.channel}:${offEv.noteKey}`;
      const q = openByKey.get(k);
      const onEv = q?.shift();
      if (onEv) {
        let list = pairsByKey.get(k);
        if (!list) {
          list = [];
          pairsByKey.set(k, list);
        }
        list.push({ onEv, offEv });
      }
    }
  }

  let modified = false;
  for (const list of pairsByKey.values()) {
    for (let i = 0; i < list.length; i++) {
      const { onEv, offEv } = list[i];
      const tOn = onEv.tick;
      const tOff = offEv.tick;

      // Find a sustain span covering the note's release.
      // Exclude a note from an earlier bar whose NoteOff coincides with a fresh re-pedal start
      // (tOn < sp.startTick - 24 && tOff <= sp.startTick), so harmony changes cleanly at barlines.
      let targetOff = tOff;
      for (const sp of spans) {
        if (sp.startTick > tOff) break;
        const caughtByPedal = tOff > sp.startTick || tOn >= sp.startTick - 24;
        if (caughtByPedal && tOff < sp.endTick && tOn < sp.endTick) {
          targetOff = Math.max(targetOff, sp.endTick);
        }
      }

      if (targetOff > tOff) {
        const nextOn = i + 1 < list.length ? list[i + 1].onEv.tick : Infinity;
        const clamped = Math.min(targetOff, Math.max(tOff, nextOn - 16));
        if (clamped > tOff) {
          offEv.tick = clamped;
          modified = true;
        }
      }
    }
  }

  // Emit CC64 ControlChange markers too for spec fidelity
  for (const ch of activeChannels) {
    for (const sp of spans) {
      midiFile.events.push(
        new alphaTab.midi.ControlChangeEvent(
          0,
          sp.startTick,
          ch,
          alphaTab.midi.ControllerType.HoldPedal,
          127,
        ),
      );
      midiFile.events.push(
        new alphaTab.midi.ControlChangeEvent(
          0,
          sp.endTick,
          ch,
          alphaTab.midi.ControllerType.HoldPedal,
          0,
        ),
      );
    }
  }

  // Ensure EndOfTrack stays >= max event tick and re-sort events stably:
  // at identical tick, NoteOff (144) comes before ControlChange (176) before NoteOn (128), EndOfTrack last.
  const orderWeight = (cmd: alphaTab.midi.MidiEventType): number => {
    if (cmd === END_OF_TRACK) return 99;
    if (cmd === NOTE_OFF) return 10;
    if (cmd === NOTE_ON) return 30;
    return 20;
  };

  let maxNonEndTick = 0;
  for (const ev of midiFile.events) {
    if (ev.command !== END_OF_TRACK && ev.tick > maxNonEndTick) {
      maxNonEndTick = ev.tick;
    }
  }
  for (const ev of midiFile.events) {
    if (ev.command === END_OF_TRACK && ev.tick < maxNonEndTick) {
      ev.tick = maxNonEndTick;
    }
  }

  midiFile.events.sort((a, b) => a.tick - b.tick || orderWeight(a.command) - orderWeight(b.command));
  return modified || spans.length > 0;
}

/**
 * Replaces the events of alphaTab's generated MidiFile in-place (during api.midiLoad)
 * so alphaTab loads our dual-channel MIDI (plus realistic sustain pedal extension)
 * without triggering recursive loads.
 */
export function patchMidiFileForDualHand(
  targetMidi: alphaTab.midi.MidiFile,
  score: alphaTab.model.Score,
  settings: alphaTab.Settings,
): boolean {
  const dual = buildDualChannelPianoMidi(score, settings);
  if (dual) {
    applySustainPedalToMidi(dual, score);
    targetMidi.division = dual.division;
    targetMidi.events.splice(0, targetMidi.events.length, ...dual.events);
    return true;
  }
  // Single-staff score: still apply sustain pedal if present
  applySustainPedalToMidi(targetMidi, score);
  return false;
}

/**
 * Applies live RH / LH mute states to alphaTab's synthesizer channels
 * without interrupting ongoing playback. When external MIDI Out is active,
 * mutes all internal score channels (0..3) while keeping alphaTab's playback
 * clock and `midiEventsPlayed` stream running. Always mutes alphaTab's internal
 * SoundFont metronome channel (16) so our Web Audio woodblock clicker has sole
 * control regardless of whether the loaded SoundFont has Bank 128 percussion.
 */
export function applyHandMuteState(
  api: alphaTab.AlphaTabApi | null,
  isDualChannel: boolean,
  muteRh: boolean,
  muteLh: boolean,
  muteAllInternal = false,
): void {
  const player = api?.player;
  if (!player) return;

  // Keep alphaTab's Bank-128 SoundFont metronome muted (we synthesize crisp clicks via Web Audio)
  player.setChannelMute(ALPHATAB_METRONOME_CHANNEL, true);

  if (muteAllInternal) {
    for (const ch of RH_CHANNELS) {
      player.setChannelVolume(ch, 1);
      player.setChannelMute(ch, true);
    }
    for (const ch of LH_CHANNELS) {
      player.setChannelVolume(ch, 1);
      player.setChannelMute(ch, true);
    }
    return;
  }

  if (!isDualChannel) {
    for (const ch of RH_CHANNELS) {
      player.setChannelVolume(ch, 1);
      player.setChannelMute(ch, false);
    }
    return;
  }

  for (const ch of RH_CHANNELS) {
    player.setChannelVolume(ch, 1);
    player.setChannelMute(ch, muteRh);
  }
  for (const ch of LH_CHANNELS) {
    player.setChannelVolume(ch, 1);
    player.setChannelMute(ch, muteLh);
  }
}

/**
 * Synchronously activates Web Audio output inside a user gesture handler (iOS Safari requirement).
 */
export function unlockAudioOutput(api: alphaTab.AlphaTabApi | null): void {
  try {
    api?.player?.output?.activate();
  } catch {
    // ignore if player is not ready yet
  }
}

/**
 * Auditions one or more MIDI pitches immediately via alphaTab's loaded SoundFont.
 */
export function auditionMidiNotes(
  api: alphaTab.AlphaTabApi | null,
  midiKeys: number[],
  durationMs = 520,
  velocity = 96,
): void {
  const player = api?.player;
  if (!player || !api?.isReadyForPlayback || midiKeys.length === 0) return;

  const uniqueKeys = Array.from(
    new Set(midiKeys.filter((k) => Number.isFinite(k) && k >= 21 && k <= 108)),
  );
  if (uniqueKeys.length === 0) return;

  unlockAudioOutput(api);

  const midi = new alphaTab.midi.MidiFile();
  const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midi);
  const tempo = 120; // 1 quarter = 500ms = 960 ticks
  const ticks = Math.max(240, Math.round((durationMs / 500) * 960));
  const program = api.score?.tracks[0]?.playbackInfo?.program ?? 0;

  handler.addTempo(0, tempo);
  handler.addProgramChange(0, 0, 0, program);
  handler.addControlChange(0, 0, 0, 7, 127);
  handler.addControlChange(0, 0, 0, 11, 127);

  for (const key of uniqueKeys) {
    handler.addNote(0, 0, ticks, key, velocity, 0);
  }
  handler.finishTrack(0, ticks + 120);

  try {
    player.playOneTimeMidiFile(midi);
  } catch (err) {
    console.warn('[handAudio] playOneTimeMidiFile failed:', err);
  }
}

/**
 * Plays a short rolling C-major grand piano chord (bass + mid + treble)
 * so users can immediately audition timbre after switching SoundFonts.
 */
export function auditionPianoPhrase(api: alphaTab.AlphaTabApi | null): void {
  const player = api?.player;
  if (!player || !api?.isReadyForPlayback) return;

  unlockAudioOutput(api);

  const midi = new alphaTab.midi.MidiFile();
  const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midi);
  const program = api.score?.tracks[0]?.playbackInfo?.program ?? 0;

  handler.addTempo(0, 120);
  handler.addProgramChange(0, 0, 0, program);
  handler.addControlChange(0, 0, 0, 7, 127);
  handler.addControlChange(0, 0, 0, 11, 127);

  // Rolling grand piano chord: C3 -> G3 -> C4 -> E4 -> G4 -> C5 (medium-strong velocity)
  const notes: Array<{ key: number; tick: number; dur: number; vel: number }> = [
    { key: 48, tick: 0, dur: 1920, vel: 88 },
    { key: 55, tick: 90, dur: 1830, vel: 82 },
    { key: 60, tick: 180, dur: 1740, vel: 90 },
    { key: 64, tick: 270, dur: 1650, vel: 94 },
    { key: 67, tick: 360, dur: 1560, vel: 96 },
    { key: 72, tick: 460, dur: 1460, vel: 102 },
  ];

  for (const n of notes) {
    handler.addNote(0, n.tick, n.dur, n.key, n.vel, 0);
  }
  handler.finishTrack(0, 2160);

  try {
    player.playOneTimeMidiFile(midi);
  } catch (err) {
    console.warn('[handAudio] auditionPianoPhrase failed:', err);
  }
}
