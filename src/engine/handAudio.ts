import * as alphaTab from '@coderline/alphatab';
import type { TrackMixState } from '../types';

export const RH_CHANNELS = [0, 1] as const;
export const LH_CHANNELS = [2, 3] as const;
export const PERCUSSION_CHANNEL = 9;
export const ALPHATAB_METRONOME_CHANNEL = 16;

export const DEFAULT_TRACK_MIX: TrackMixState = {
  muted: false,
  muteRh: false,
  muteLh: false,
  volume: 1,
};

export interface TrackChannelGroup {
  trackIndex: number;
  name: string;
  isTwoHand: boolean;
  isPercussion: boolean;
  rhChannels: number[];
  lhChannels: number[];
  allChannels: number[];
}

export interface MidiChannelLayout {
  tracks: TrackChannelGroup[];
  allPlayableChannels: number[];
  metronomeChannel: number;
  isDualChannel: boolean;
}

export function getEffectiveTrackMix(
  trackMixes: Record<number, TrackMixState>,
  trackIndex: number,
): TrackMixState {
  const m = trackMixes[trackIndex];
  if (!m) return DEFAULT_TRACK_MIX;
  return {
    muted: Boolean(m.muted),
    muteRh: Boolean(m.muteRh),
    muteLh: Boolean(m.muteLh),
    volume: typeof m.volume === 'number' && Number.isFinite(m.volume) ? m.volume : 1,
  };
}

/**
 * Computes exact muted MIDI channels from the current multi-track mixer state.
 */
export function computeMutedChannels(
  layout: MidiChannelLayout | null,
  trackMixes: Record<number, TrackMixState>,
): number[] {
  if (!layout) return [];
  const muted = new Set<number>();
  for (const group of layout.tracks) {
    const mix = getEffectiveTrackMix(trackMixes, group.trackIndex);
    if (mix.muted) {
      for (const ch of group.allChannels) muted.add(ch);
      continue;
    }
    if (group.isTwoHand) {
      if (mix.muteRh) {
        for (const ch of group.rhChannels) muted.add(ch);
      }
      if (mix.muteLh) {
        for (const ch of group.lhChannels) muted.add(ch);
      }
    }
  }
  return Array.from(muted).sort((a, b) => a - b);
}

/**
 * Computes exact per-channel volume multipliers (0..1) from the current mixer state.
 */
export function computeChannelVolumes(
  layout: MidiChannelLayout | null,
  trackMixes: Record<number, TrackMixState>,
): Record<number, number> {
  const out: Record<number, number> = {};
  if (!layout) return out;
  for (const group of layout.tracks) {
    const mix = getEffectiveTrackMix(trackMixes, group.trackIndex);
    const vol = Math.max(0, Math.min(1, mix.volume));
    for (const ch of group.allChannels) {
      out[ch] = vol;
    }
  }
  return out;
}

/**
 * Computes which MIDI channels should sound as accompaniment during Wait Mode:
 * - Never includes the player's target hand(s) on `targetTrackIndex`
 * - Includes the non-target hand of `targetTrackIndex` (if two-hand & unmuted)
 * - Includes all unmuted channels of every other track (e.g. Piano 2 while practicing Piano 1)
 */
export function computeWaitAccompanimentChannels(
  layout: MidiChannelLayout | null,
  trackMixes: Record<number, TrackMixState>,
  targetTrackIndex: number,
  effectiveHand: 'rh' | 'lh' | 'both',
): number[] {
  if (!layout) return [];
  const acc = new Set<number>();
  for (const group of layout.tracks) {
    const mix = getEffectiveTrackMix(trackMixes, group.trackIndex);
    if (group.trackIndex === targetTrackIndex) {
      if (!group.isTwoHand || mix.muted) continue;
      if (effectiveHand === 'rh' && !mix.muteLh) {
        for (const ch of group.lhChannels) acc.add(ch);
      } else if (effectiveHand === 'lh' && !mix.muteRh) {
        for (const ch of group.rhChannels) acc.add(ch);
      }
      continue;
    }

    // Other tracks (e.g. Piano 2, Strings, etc.)
    if (mix.muted) continue;
    if (group.isTwoHand) {
      if (!mix.muteRh) {
        for (const ch of group.rhChannels) acc.add(ch);
      }
      if (!mix.muteLh) {
        for (const ch of group.lhChannels) acc.add(ch);
      }
    } else {
      for (const ch of group.allChannels) acc.add(ch);
    }
  }
  return Array.from(acc).sort((a, b) => a - b);
}

interface BuiltMultiTrackResult {
  midiFile: alphaTab.midi.MidiFile;
  layout: MidiChannelLayout;
}

function nextMelodicChannel(cursor: { value: number }): number {
  if (cursor.value === PERCUSSION_CHANNEL) {
    cursor.value += 1;
  }
  const ch = cursor.value;
  cursor.value += 1;
  return ch;
}

/**
 * Clones a score (single-track or multi-track) into an internal playback score where
 * every two-hand piano track (2+ staves, non-percussion) is split into independent RH
 * and LH MIDI channels while keeping each track isolated from the others.
 *
 * Single-track 2-staff piano scores receive exact channels RH=[0,1], LH=[2,3]
 * (100% backward compatible).
 */
export function buildMultiTrackPianoMidi(
  score: alphaTab.model.Score,
  settings: alphaTab.Settings,
): BuiltMultiTrackResult | null {
  if (score.tracks.length === 0) return null;

  try {
    const raw = alphaTab.model.JsonConverter.scoreToJsObject(score);
    const cloned = alphaTab.model.JsonConverter.jsObjectToScore(raw, settings);
    if (cloned.tracks.length === 0) return null;

    const origTracks = [...cloned.tracks];
    const rebuiltTracks: alphaTab.model.Track[] = [];
    const channelCursor = { value: 0 };

    type PendingGroup = {
      trackIndex: number;
      name: string;
      isTwoHand: boolean;
      isPercussion: boolean;
      rhTrack: alphaTab.model.Track;
      lhTrack: alphaTab.model.Track | null;
    };
    const pendingGroups: PendingGroup[] = [];

    for (let ti = 0; ti < origTracks.length; ti++) {
      const origTrack = origTracks[ti];
      const isPercussion = Boolean(origTrack.isPercussion);
      const isStringedOrTab =
        !isPercussion && origTrack.staves.some((s) => Boolean(s.isStringed || s.showTablature));
      const trackName = (origTrack.name || origTrack.shortName || `声部 ${ti + 1}`).trim();

      if (!isPercussion && !isStringedOrTab && origTrack.staves.length >= 2) {
        const staves = [...origTrack.staves];
        const baseProgram = origTrack.playbackInfo.program;
        const baseVolume = origTrack.playbackInfo.volume;
        const baseBalance = origTrack.playbackInfo.balance;

        // Staff 0 -> RH sub-track
        origTrack.staves = [staves[0]];
        staves[0].track = origTrack;
        staves[0].index = 0;
        origTrack.playbackInfo.primaryChannel = nextMelodicChannel(channelCursor);
        origTrack.playbackInfo.secondaryChannel = nextMelodicChannel(channelCursor);
        origTrack.playbackInfo.isMute = false;
        origTrack.playbackInfo.isSolo = false;

        // Remaining staves (staff 1+) -> LH sub-track
        const lhTrack = new alphaTab.model.Track();
        lhTrack.name = `${trackName} LH`;
        lhTrack.shortName = 'LH';
        lhTrack.playbackInfo.program = baseProgram;
        lhTrack.playbackInfo.volume = baseVolume;
        lhTrack.playbackInfo.balance = baseBalance;
        lhTrack.playbackInfo.primaryChannel = nextMelodicChannel(channelCursor);
        lhTrack.playbackInfo.secondaryChannel = nextMelodicChannel(channelCursor);
        lhTrack.playbackInfo.isMute = false;
        lhTrack.playbackInfo.isSolo = false;

        for (let si = 1; si < staves.length; si++) {
          const s = staves[si];
          s.track = lhTrack;
          s.index = si - 1;
          lhTrack.staves.push(s);
        }

        rebuiltTracks.push(origTrack, lhTrack);
        pendingGroups.push({
          trackIndex: ti,
          name: trackName,
          isTwoHand: true,
          isPercussion: false,
          rhTrack: origTrack,
          lhTrack,
        });
      } else {
        if (isPercussion) {
          origTrack.playbackInfo.primaryChannel = PERCUSSION_CHANNEL;
          origTrack.playbackInfo.secondaryChannel = PERCUSSION_CHANNEL;
        } else {
          origTrack.playbackInfo.primaryChannel = nextMelodicChannel(channelCursor);
          origTrack.playbackInfo.secondaryChannel = nextMelodicChannel(channelCursor);
        }
        origTrack.playbackInfo.isMute = false;
        origTrack.playbackInfo.isSolo = false;
        rebuiltTracks.push(origTrack);
        pendingGroups.push({
          trackIndex: ti,
          name: trackName,
          isTwoHand: false,
          isPercussion,
          rhTrack: origTrack,
          lhTrack: null,
        });
      }
    }

    cloned.tracks = [];
    for (const t of rebuiltTracks) {
      cloned.addTrack(t);
    }
    cloned.finish(settings);

    const midiFile = new alphaTab.midi.MidiFile();
    const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midiFile);
    const generator = new alphaTab.midi.MidiFileGenerator(cloned, settings, handler);
    generator.generate();

    const groups: TrackChannelGroup[] = [];
    const allPlayableSet = new Set<number>();

    for (const pg of pendingGroups) {
      const rhChannels = Array.from(
        new Set([pg.rhTrack.playbackInfo.primaryChannel, pg.rhTrack.playbackInfo.secondaryChannel]),
      ).sort((a, b) => a - b);
      const lhChannels = pg.lhTrack
        ? Array.from(
            new Set([
              pg.lhTrack.playbackInfo.primaryChannel,
              pg.lhTrack.playbackInfo.secondaryChannel,
            ]),
          ).sort((a, b) => a - b)
        : [];
      const allChannels = Array.from(new Set([...rhChannels, ...lhChannels])).sort((a, b) => a - b);
      for (const ch of allChannels) allPlayableSet.add(ch);
      groups.push({
        trackIndex: pg.trackIndex,
        name: pg.name,
        isTwoHand: pg.isTwoHand,
        isPercussion: pg.isPercussion,
        rhChannels,
        lhChannels,
        allChannels,
      });
    }

    let maxChannel = 0;
    for (const ev of midiFile.events) {
      const ch = (ev as { channel?: number }).channel;
      if (typeof ch === 'number' && ch > maxChannel) {
        maxChannel = ch;
      }
    }
    for (const ch of allPlayableSet) {
      if (ch > maxChannel) maxChannel = ch;
    }

    const layout: MidiChannelLayout = {
      tracks: groups,
      allPlayableChannels: Array.from(allPlayableSet).sort((a, b) => a - b),
      metronomeChannel: maxChannel + 1,
      isDualChannel: groups.some((g) => g.isTwoHand),
    };

    return { midiFile, layout };
  } catch (err) {
    console.warn('[handAudio] Failed to build multi-track MIDI:', err);
    return null;
  }
}

/**
 * Fallback channel layout directly from alphaTab's original Score (if cloning failed).
 */
export function buildFallbackChannelLayout(score: alphaTab.model.Score): MidiChannelLayout {
  const groups: TrackChannelGroup[] = [];
  const allPlayableSet = new Set<number>();
  let maxCh = 0;

  for (const t of score.tracks) {
    const chs = Array.from(
      new Set([t.playbackInfo.primaryChannel, t.playbackInfo.secondaryChannel]),
    ).sort((a, b) => a - b);
    for (const ch of chs) {
      allPlayableSet.add(ch);
      if (ch > maxCh) maxCh = ch;
    }
    groups.push({
      trackIndex: t.index,
      name: (t.name || t.shortName || `声部 ${t.index + 1}`).trim(),
      isTwoHand: false,
      isPercussion: Boolean(t.isPercussion),
      rhChannels: chs,
      lhChannels: [],
      allChannels: chs,
    });
  }

  return {
    tracks: groups,
    allPlayableChannels: Array.from(allPlayableSet).sort((a, b) => a - b),
    metronomeChannel: maxCh + 1,
    isDualChannel: false,
  };
}

interface SustainSpan {
  startTick: number;
  endTick: number;
}

/**
 * Extracts sustain pedal spans [downTick, upTick] from all staves of a single track
 * (each piano in a multi-piano score owns its own independent sustain pedal!).
 */
function extractSustainPedalSpansForTrack(
  score: alphaTab.model.Score,
  trackIndex: number,
): SustainSpan[] {
  const track = score.tracks[trackIndex];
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
 * Applies realistic acoustic piano sustain pedal to an alphaTab MidiFile per track.
 * Because alphaTab's built-in TinySoundFont ignores MIDI CC64 (HoldPedal), we extend
 * NoteOff ticks for any note released inside its own track's [Ped. ... *] span up to
 * the pedal release tick (clamped safely before any re-strike of the same pitch on the
 * same channel), and also append standard MIDI CC64 events for spec completeness.
 */
export function applySustainPedalToMidi(
  midiFile: alphaTab.midi.MidiFile,
  score: alphaTab.model.Score,
  layout: MidiChannelLayout,
): boolean {
  // Collect sustain spans mapped by channel so Piano 1's pedal never sustains Piano 2!
  const spansByChannel = new Map<number, SustainSpan[]>();
  const pedalEmitTargets: Array<{ channels: number[]; spans: SustainSpan[] }> = [];
  let anySpans = false;

  for (const group of layout.tracks) {
    if (group.isPercussion) continue;
    const spans = extractSustainPedalSpansForTrack(score, group.trackIndex);
    if (spans.length === 0) continue;
    anySpans = true;
    for (const ch of group.allChannels) {
      spansByChannel.set(ch, spans);
    }
    pedalEmitTargets.push({ channels: group.allChannels, spans });
  }

  if (!anySpans) return false;

  const NOTE_ON = alphaTab.midi.MidiEventType.NoteOn;
  const NOTE_OFF = alphaTab.midi.MidiEventType.NoteOff;
  const END_OF_TRACK = alphaTab.midi.MidiEventType.EndOfTrack;

  type NotePair = {
    onEv: alphaTab.midi.NoteOnEvent;
    offEv: alphaTab.midi.NoteOffEvent;
    channel: number;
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
        list.push({ onEv, offEv, channel: offEv.channel });
      }
    }
  }

  let modified = false;
  for (const list of pairsByKey.values()) {
    for (let i = 0; i < list.length; i++) {
      const { onEv, offEv, channel } = list[i];
      const spans = spansByChannel.get(channel);
      if (!spans || spans.length === 0) continue;

      const tOn = onEv.tick;
      const tOff = offEv.tick;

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

  // Emit CC64 ControlChange markers for each active channel of tracks that have pedals
  for (const target of pedalEmitTargets) {
    for (const ch of target.channels) {
      if (!activeChannels.has(ch)) continue;
      for (const sp of target.spans) {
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
  return modified || anySpans;
}

/**
 * Replaces the events of alphaTab's generated MidiFile in-place (during api.midiLoad)
 * so alphaTab loads our multi-track / per-hand channel-isolated MIDI (plus independent
 * per-piano sustain pedal extension) without triggering recursive loads.
 */
export function patchMidiFileForTracks(
  targetMidi: alphaTab.midi.MidiFile,
  score: alphaTab.model.Score,
  settings: alphaTab.Settings,
): MidiChannelLayout {
  const built = buildMultiTrackPianoMidi(score, settings);
  if (built) {
    applySustainPedalToMidi(built.midiFile, score, built.layout);
    targetMidi.division = built.midiFile.division;
    targetMidi.events.splice(0, targetMidi.events.length, ...built.midiFile.events);
    return built.layout;
  }
  const fallback = buildFallbackChannelLayout(score);
  applySustainPedalToMidi(targetMidi, score, fallback);
  return fallback;
}

/**
 * Applies live per-track and per-hand mute + volume states to alphaTab's synthesizer
 * channels without interrupting ongoing playback. When external MIDI Out is active,
 * mutes all internal score channels while keeping alphaTab's clock & midiEventsPlayed running.
 */
export function applyTrackMixState(
  api: alphaTab.AlphaTabApi | null,
  layout: MidiChannelLayout | null,
  trackMixes: Record<number, TrackMixState>,
  muteAllInternal = false,
): void {
  const player = api?.player;
  if (!player) return;

  // Keep alphaTab's Bank-128 SoundFont metronome muted (we synthesize crisp clicks via Web Audio)
  player.setChannelMute(ALPHATAB_METRONOME_CHANNEL, true);
  if (layout) {
    player.setChannelMute(layout.metronomeChannel, true);
  }

  if (!layout) {
    if (muteAllInternal) {
      for (const ch of [...RH_CHANNELS, ...LH_CHANNELS]) {
        player.setChannelVolume(ch, 1);
        player.setChannelMute(ch, true);
      }
    }
    return;
  }

  for (const group of layout.tracks) {
    const mix = getEffectiveTrackMix(trackMixes, group.trackIndex);
    const vol = Math.max(0, Math.min(1, mix.volume));

    if (muteAllInternal) {
      for (const ch of group.allChannels) {
        player.setChannelVolume(ch, vol);
        player.setChannelMute(ch, true);
      }
      continue;
    }

    if (group.isTwoHand) {
      const rhMuted = mix.muted || mix.muteRh;
      const lhMuted = mix.muted || mix.muteLh;
      for (const ch of group.rhChannels) {
        player.setChannelVolume(ch, vol);
        player.setChannelMute(ch, rhMuted);
      }
      for (const ch of group.lhChannels) {
        player.setChannelVolume(ch, vol);
        player.setChannelMute(ch, lhMuted);
      }
    } else {
      for (const ch of group.allChannels) {
        player.setChannelVolume(ch, vol);
        player.setChannelMute(ch, mix.muted);
      }
    }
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
 * Routes percussion tracks to GM Channel 10 (index 9) so drum hits sound as drums.
 */
export function auditionMidiNotes(
  api: alphaTab.AlphaTabApi | null,
  midiKeys: number[],
  durationMs = 520,
  velocity = 96,
  programOverride?: number,
  isPercussion = false,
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
  const ch = isPercussion ? PERCUSSION_CHANNEL : 0;
  const program = isPercussion
    ? 0
    : typeof programOverride === 'number' && Number.isFinite(programOverride)
      ? programOverride
      : (api.score?.tracks[0]?.playbackInfo?.program ?? 0);

  handler.addTempo(0, tempo);
  handler.addProgramChange(0, 0, ch, program);
  handler.addControlChange(0, 0, ch, 7, 127);
  handler.addControlChange(0, 0, ch, 11, 127);

  for (const key of uniqueKeys) {
    handler.addNote(0, 0, ticks, key, velocity, ch);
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
