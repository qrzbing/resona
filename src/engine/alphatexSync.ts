import * as alphaTab from '@coderline/alphatab';
import type {
  BeatSyncEntry,
  DiagnosticItem,
  InstrumentFamily,
  NoteSyncEntry,
  ScoreTrackInfo,
  SyncIndex,
  TimelineStep,
} from '../types';

export function classifyInstrumentFamily(
  program: number,
  isPercussion: boolean,
  isStringed: boolean,
  stringCount: number,
  name: string,
): InstrumentFamily {
  if (isPercussion) return 'percussion';
  if (program >= 24 && program <= 31) return 'guitar';
  if (program >= 32 && program <= 39) return 'bass';
  if ((program >= 0 && program <= 7) || (program >= 16 && program <= 23)) return 'piano';
  if (isStringed) {
    return stringCount <= 4 && /bass|贝斯/i.test(name) ? 'bass' : 'guitar';
  }
  if (program >= 40 && program <= 55) return 'strings';
  if (program >= 56 && program <= 79) return 'wind';
  return 'other';
}

export function getInstrumentFamilyLabel(family: InstrumentFamily): string {
  switch (family) {
    case 'piano':
      return '键盘';
    case 'guitar':
      return '吉他';
    case 'bass':
      return '贝斯';
    case 'strings':
      return '弦乐';
    case 'wind':
      return '管乐';
    case 'percussion':
      return '鼓组';
    default:
      return '声部';
  }
}

export function scoreNeedsFullGm(tracks: readonly ScoreTrackInfo[]): boolean {
  return tracks.some((t) => t.isPercussion || t.program !== 0);
}

export function describeNonPianoTracks(tracks: readonly ScoreTrackInfo[]): string {
  const labels: string[] = [];
  for (const t of tracks) {
    if (!t.isPercussion && t.program === 0) continue;
    const label = t.name || getInstrumentFamilyLabel(t.instrumentFamily);
    if (!labels.includes(label)) labels.push(label);
  }
  if (labels.length === 0) return '';
  if (labels.length <= 3) return labels.join('、');
  return `${labels.slice(0, 3).join('、')}等`;
}

export function makeBeatKey(
  trackIndex: number,
  staffIndex: number,
  barIndex: number,
  voiceIndex: number,
  beatIndex: number,
): string {
  return `${trackIndex}:${staffIndex}:${barIndex}:${voiceIndex}:${beatIndex}`;
}

export function makeNoteKey(
  trackIndex: number,
  staffIndex: number,
  barIndex: number,
  voiceIndex: number,
  beatIndex: number,
  noteIndex: number,
): string {
  return `${trackIndex}:${staffIndex}:${barIndex}:${voiceIndex}:${beatIndex}:${noteIndex}`;
}

export function beatKeyFromModel(beat: alphaTab.model.Beat): string {
  const voice = beat.voice;
  const bar = voice.bar;
  const staff = bar.staff;
  const track = staff.track;
  return makeBeatKey(track.index, staff.index, bar.index, voice.index, beat.index);
}

export function noteKeyFromModel(note: alphaTab.model.Note): string {
  const beat = note.beat;
  const voice = beat.voice;
  const bar = voice.bar;
  const staff = bar.staff;
  const track = staff.track;
  return makeNoteKey(track.index, staff.index, bar.index, voice.index, beat.index, note.index);
}

function collectDiagnostics(
  importer: alphaTab.importer.AlphaTexImporter,
  err?: unknown,
): DiagnosticItem[] {
  const items: DiagnosticItem[] = [];
  const seen = new Set<string>();

  const pushDiag = (d: alphaTab.importer.alphaTex.AlphaTexDiagnostic) => {
    const start = d.start;
    const end = d.end ?? d.start;
    const from = start?.offset ?? 0;
    const to = Math.max(from + 1, end?.offset ?? from + 1);
    const line = start?.line ?? 1;
    const col = start?.col ?? 1;
    const severity: DiagnosticItem['severity'] =
      d.severity === alphaTab.importer.alphaTex.AlphaTexDiagnosticsSeverity.Error
        ? 'error'
        : d.severity === alphaTab.importer.alphaTex.AlphaTexDiagnosticsSeverity.Warning
          ? 'warning'
          : 'hint';
    const sig = `${severity}:${d.code}:${from}:${to}:${d.message}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    items.push({ severity, code: d.code, message: d.message, from, to, line, col });
  };

  for (const bag of [
    importer.lexerDiagnostics,
    importer.parserDiagnostics,
    importer.semanticDiagnostics,
  ]) {
    if (!bag) continue;
    for (const d of bag.items) {
      pushDiag(d);
    }
  }

  if (err && typeof err === 'object' && 'iterateDiagnostics' in err) {
    const iterable = (
      err as alphaTab.importer.AlphaTexErrorWithDiagnostics
    ).iterateDiagnostics();
    for (const d of iterable) {
      pushDiag(d);
    }
  } else if (err instanceof Error && items.length === 0) {
    items.push({
      severity: 'error',
      code: 0,
      message: err.message,
      from: 0,
      to: 1,
      line: 1,
      col: 1,
    });
  }

  return items;
}

export interface ParseSyncResult {
  score: alphaTab.model.Score | null;
  syncIndex: SyncIndex | null;
  diagnostics: DiagnosticItem[];
  hasErrors: boolean;
}

/**
 * Parses alphaTex using alphaTab's official AlphaTexImporter and builds a
 * bidirectional AST <-> Score sync index at exact Beat and Note character offsets.
 */
export function parseAlphaTexWithSync(alphaTex: string): ParseSyncResult {
  const settings = new alphaTab.Settings();
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(alphaTex, settings);

  let score: alphaTab.model.Score | null = null;
  let caughtErr: unknown = undefined;
  try {
    score = importer.readScore();
  } catch (err) {
    caughtErr = err;
  }

  const diagnostics = collectDiagnostics(importer, caughtErr);
  const hasErrors = !score || diagnostics.some((d) => d.severity === 'error');

  if (!score || !importer.scoreNode) {
    return { score: null, syncIndex: null, diagnostics, hasErrors: true };
  }

  const syncIndex = buildSyncIndexFromAst(alphaTex, score, importer.scoreNode, diagnostics);
  return { score, syncIndex, diagnostics, hasErrors };
}

function buildSyncIndexFromAst(
  source: string,
  score: alphaTab.model.Score,
  scoreNode: alphaTab.importer.alphaTex.AlphaTexScoreNode,
  diagnostics: DiagnosticItem[],
): SyncIndex {
  const beatByKey = new Map<string, BeatSyncEntry>();
  const noteByKey = new Map<string, NoteSyncEntry>();
  const beatsByOffset: BeatSyncEntry[] = [];
  const notesByOffset: NoteSyncEntry[] = [];
  const beatsByBarStaff = new Map<string, BeatSyncEntry[]>();
  const beatsByBarStaffVoice = new Map<string, BeatSyncEntry[]>();

  // Walk AST bars and align with Score's tracks / staves / voices / bars.
  let trackIndex = 0;
  let staffIndex = 0;
  let voiceIndex = 0;
  let barIndex = 0;

  let hasSeenTrackTag = false;
  let hasSeenStaffInTrack = false;
  let hasSeenVoiceInStaff = false;
  let hasContentInCurrentTrack = false;
  let hasContentInCurrentStaff = false;
  let hasContentInCurrentVoice = false;

  // Track section text per masterBar for HUD context
  const sectionByBar = new Map<number, string>();
  for (const mb of score.masterBars) {
    if (mb.section) {
      const label = [mb.section.marker, mb.section.text].filter(Boolean).join(' · ');
      if (label) sectionByBar.set(mb.index, label);
    }
  }

  for (const barNode of scoreNode.bars) {
    for (const meta of barNode.metaData) {
      const tag = meta.tag?.tag?.text?.toLowerCase();
      if (tag === 'track') {
        if (hasSeenTrackTag || hasContentInCurrentTrack) {
          trackIndex += 1;
        }
        hasSeenTrackTag = true;
        staffIndex = 0;
        voiceIndex = 0;
        barIndex = 0;
        hasSeenStaffInTrack = false;
        hasSeenVoiceInStaff = false;
        hasContentInCurrentTrack = false;
        hasContentInCurrentStaff = false;
        hasContentInCurrentVoice = false;
      } else if (tag === 'staff') {
        if (hasSeenStaffInTrack || hasContentInCurrentStaff) {
          staffIndex += 1;
        }
        hasSeenStaffInTrack = true;
        voiceIndex = 0;
        barIndex = 0;
        hasSeenVoiceInStaff = false;
        hasContentInCurrentStaff = false;
        hasContentInCurrentVoice = false;
      } else if (tag === 'voice') {
        if (hasSeenVoiceInStaff || hasContentInCurrentVoice) {
          voiceIndex += 1;
        }
        hasSeenVoiceInStaff = true;
        barIndex = 0;
        hasContentInCurrentVoice = false;
      }
    }

    const astBeats = barNode.beats ?? [];
    const hasBarContent = astBeats.length > 0 || Boolean(barNode.pipe);
    if (!hasBarContent) {
      continue;
    }

    const track = score.tracks[trackIndex];
    const staff = track?.staves[staffIndex];
    const bar = staff?.bars[barIndex];
    const voice = bar?.voices[voiceIndex];

    if (bar && voice) {
      hasContentInCurrentTrack = true;
      hasContentInCurrentStaff = true;
      hasContentInCurrentVoice = true;

      const masterBar = bar.masterBar;
      const barStartTick = masterBar.start;
      const barStaffKey = `${track.index}:${bar.index}:${staff.index}`;
      let barStaffList = beatsByBarStaff.get(barStaffKey);
      if (!barStaffList) {
        barStaffList = [];
        beatsByBarStaff.set(barStaffKey, barStaffList);
      }
      const barStaffVoiceKey = `${track.index}:${bar.index}:${staff.index}:${voice.index}`;
      let barStaffVoiceList = beatsByBarStaffVoice.get(barStaffVoiceKey);
      if (!barStaffVoiceList) {
        barStaffVoiceList = [];
        beatsByBarStaffVoice.set(barStaffVoiceKey, barStaffVoiceList);
      }

      let modelBeatCursor = 0;
      for (const astBeat of astBeats) {
        const multiplier = Math.max(1, astBeat.beatMultiplierValue?.value ?? 1);
        const beatFrom = astBeat.start?.offset ?? 0;
        const beatTo = Math.max(beatFrom + 1, astBeat.end?.offset ?? beatFrom + 1);
        const beatLine = astBeat.start?.line ?? 1;
        const beatCol = astBeat.start?.col ?? 1;
        const beatRaw = source.slice(beatFrom, beatTo).trim();
        const astNotes = astBeat.notes?.notes ?? [];

        for (let m = 0; m < multiplier; m++) {
          const modelBeat = voice.beats[modelBeatCursor];
          if (!modelBeat) break;
          modelBeatCursor += 1;

          const beatKey = makeBeatKey(
            track.index,
            staff.index,
            bar.index,
            voice.index,
            modelBeat.index,
          );

          const noteEntries: NoteSyncEntry[] = [];
          for (let ni = 0; ni < modelBeat.notes.length; ni++) {
            const modelNote = modelBeat.notes[ni];
            const astNote = astNotes[ni];
            const nFrom = astNote?.start?.offset ?? beatFrom;
            const nTo = Math.max(nFrom + 1, astNote?.end?.offset ?? beatTo);
            const nLine = astNote?.start?.line ?? beatLine;
            const nCol = astNote?.start?.col ?? beatCol;
            const nRaw = source.slice(nFrom, nTo).trim();

            const noteKey = makeNoteKey(
              track.index,
              staff.index,
              bar.index,
              voice.index,
              modelBeat.index,
              modelNote.index,
            );
            const isFrettedNote =
              !track.isPercussion &&
              staff.isStringed &&
              typeof modelNote.fret === 'number' &&
              modelNote.fret >= 0 &&
              typeof modelNote.string === 'number' &&
              modelNote.string >= 1;
            const totalStrings = staff.stringTuning?.tunings?.length || 6;
            const noteEntry: NoteSyncEntry = {
              key: noteKey,
              beatKey,
              trackIndex: track.index,
              staffIndex: staff.index,
              barIndex: bar.index,
              voiceIndex: voice.index,
              beatIndex: modelBeat.index,
              noteIndex: modelNote.index,
              midi: modelNote.realValue,
              isTieDestination: modelNote.isTieDestination,
              fret: isFrettedNote ? modelNote.fret : null,
              stringNumber: isFrettedNote
                ? Math.max(1, totalStrings - modelNote.string + 1)
                : null,
              from: nFrom,
              to: nTo,
              line: nLine,
              col: nCol,
              rawText: nRaw,
            };
            noteEntries.push(noteEntry);
            noteByKey.set(noteKey, noteEntry);
            notesByOffset.push(noteEntry);
          }

          const beatEntry: BeatSyncEntry = {
            key: beatKey,
            trackIndex: track.index,
            staffIndex: staff.index,
            barIndex: bar.index,
            voiceIndex: voice.index,
            beatIndex: modelBeat.index,
            isRest: modelBeat.isRest,
            isGrace: modelBeat.graceType !== alphaTab.model.GraceType.None,
            barStartTick,
            tickInBar: modelBeat.playbackStart,
            absoluteTick: barStartTick + modelBeat.playbackStart,
            playbackDuration: modelBeat.playbackDuration,
            durationValue: modelBeat.duration,
            dots: modelBeat.dots,
            tupletNumerator: modelBeat.tupletNumerator,
            tupletDenominator: modelBeat.tupletDenominator,
            chordName: modelBeat.chord?.name ?? null,
            sectionText: sectionByBar.get(bar.index) ?? null,
            keySignature: masterBar.keySignature,
            keySignatureType: masterBar.keySignatureType,
            clef: bar.clef,
            from: beatFrom,
            to: beatTo,
            line: beatLine,
            col: beatCol,
            rawText: beatRaw,
            notes: noteEntries,
          };

          beatByKey.set(beatKey, beatEntry);
          beatsByOffset.push(beatEntry);
          barStaffList.push(beatEntry);
          barStaffVoiceList.push(beatEntry);
        }
      }

      barIndex += 1;
    } else if (hasBarContent) {
      barIndex += 1;
    }
  }

  beatsByOffset.sort((a, b) => a.from - b.from || a.to - b.to);
  notesByOffset.sort((a, b) => a.from - b.from || a.to - b.to);

  // Build global musical timeline steps across all tracks/staves for Prev/Next beat stepping
  const stepMap = new Map<number, TimelineStep>();
  for (const beat of beatByKey.values()) {
    let step = stepMap.get(beat.absoluteTick);
    if (!step) {
      step = {
        index: 0,
        absoluteTick: beat.absoluteTick,
        barIndex: beat.barIndex,
        tickInBar: beat.tickInBar,
        beats: [],
      };
      stepMap.set(beat.absoluteTick, step);
    }
    step.beats.push(beat);
  }

  const timeline = Array.from(stepMap.values()).sort((a, b) => a.absoluteTick - b.absoluteTick);
  timeline.forEach((step, idx) => {
    step.index = idx;
    step.beats.sort(
      (a, b) =>
        a.trackIndex - b.trackIndex || a.staffIndex - b.staffIndex || a.voiceIndex - b.voiceIndex,
    );
  });

  const barStartTicks: number[] = [];
  const barEndTicks: number[] = [];
  for (let i = 0; i < score.masterBars.length; i++) {
    const mb = score.masterBars[i];
    const start = mb.start;
    const end =
      i + 1 < score.masterBars.length
        ? score.masterBars[i + 1].start
        : start + mb.calculateDuration();
    barStartTicks.push(start);
    barEndTicks.push(end);
  }

  const tracks: ScoreTrackInfo[] = score.tracks.map((t, idx) => {
    const rawName = (t.name || '').trim();
    const rawShort = (t.shortName || '').trim();
    const fallbackName = score.tracks.length > 1 ? `声部 ${idx + 1}` : 'Piano';
    const name = rawName || rawShort || fallbackName;
    const shortName = rawShort || rawName || (score.tracks.length > 1 ? `P${idx + 1}` : 'Piano');
    const isPercussion = Boolean(t.isPercussion);
    const tStaffCount = t.staves.length;
    const program = t.playbackInfo?.program ?? 0;
    const hasTablature = !isPercussion && t.staves.some((s) => Boolean(s.showTablature));
    const hasStandardNotation = t.staves.some((s) => Boolean(s.showStandardNotation));
    const isStringed = !isPercussion && t.staves.some((s) => Boolean(s.isStringed));
    const stringCount =
      t.staves.find((s) => Boolean(s.isStringed))?.stringTuning?.tunings?.length ?? 0;
    const instrumentFamily = classifyInstrumentFamily(
      program,
      isPercussion,
      isStringed,
      stringCount,
      name,
    );
    const isTwoHandPiano = !isPercussion && !isStringed && !hasTablature && tStaffCount >= 2;
    return {
      index: t.index,
      name,
      shortName,
      staffCount: tStaffCount,
      isTwoHandPiano,
      isPercussion,
      program,
      instrumentFamily,
      hasTablature,
      hasStandardNotation,
      isStringed,
    };
  });

  const staffCount = score.tracks[0]?.staves.length ?? 0;
  const isTwoHandPiano = score.tracks.length === 1 && Boolean(tracks[0]?.isTwoHandPiano);

  return {
    isTwoHandPiano,
    trackCount: score.tracks.length,
    tracks,
    staffCount,
    barCount: score.masterBars.length,
    beatByKey,
    noteByKey,
    beatsByOffset,
    notesByOffset,
    beatsByBarStaff,
    beatsByBarStaffVoice,
    timeline,
    barStartTicks,
    barEndTicks,
    diagnostics,
  };
}

/**
 * Given a character offset in the alphaTex text editor, find the closest matching
 * NoteSyncEntry and BeatSyncEntry.
 */
export function findSyncAtOffset(
  index: SyncIndex,
  offset: number,
): { beat: BeatSyncEntry | null; note: NoteSyncEntry | null } {
  // 1. Exact note hit
  for (const n of index.notesByOffset) {
    if (offset >= n.from && offset <= n.to) {
      return { beat: index.beatByKey.get(n.beatKey) ?? null, note: n };
    }
  }
  // 2. Exact beat hit
  for (const b of index.beatsByOffset) {
    if (offset >= b.from && offset <= b.to) {
      return { beat: b, note: b.notes[0] ?? null };
    }
  }
  // 3. Nearest beat within the same line / small radius (<= 16 chars)
  let best: BeatSyncEntry | null = null;
  let bestDist = Infinity;
  for (const b of index.beatsByOffset) {
    const dist = offset < b.from ? b.from - offset : offset > b.to ? offset - b.to : 0;
    if (dist < bestDist) {
      bestDist = dist;
      best = b;
    }
  }
  if (best && bestDist <= 24) {
    return { beat: best, note: best.notes[0] ?? null };
  }
  return { beat: null, note: null };
}

function findBeatInVoiceList(
  list: BeatSyncEntry[],
  tickInBar: number,
): BeatSyncEntry | null {
  if (list.length === 0) return null;
  let covering: BeatSyncEntry | null = null;
  for (const b of list) {
    if (b.tickInBar === tickInBar) return b;
    if (b.tickInBar <= tickInBar && tickInBar < b.tickInBar + Math.max(1, b.playbackDuration)) {
      covering = b;
    }
  }
  if (covering) return covering;

  let fallback = list[0];
  for (const b of list) {
    if (b.tickInBar <= tickInBar) fallback = b;
  }
  return fallback;
}

/**
 * Find all beats sounding across every voice on `(trackIndex, staffIndex)` at `(barIndex, tickInBar)`.
 * Returns one beat per active voice (exact onset first, else sustained covering beat).
 */
export function findCompanionBeats(
  index: SyncIndex,
  barIndex: number,
  staffIndex: number,
  tickInBar: number,
  trackIndex = 0,
): BeatSyncEntry[] {
  const all = index.beatsByBarStaff.get(`${trackIndex}:${barIndex}:${staffIndex}`);
  if (!all || all.length === 0) return [];

  const voiceIds = new Set<number>();
  for (const b of all) voiceIds.add(b.voiceIndex);

  const sortedVoices = Array.from(voiceIds).sort((a, b) => a - b);
  const results: BeatSyncEntry[] = [];
  for (const v of sortedVoices) {
    const vList = index.beatsByBarStaffVoice.get(`${trackIndex}:${barIndex}:${staffIndex}:${v}`);
    if (!vList || vList.length === 0) continue;
    const hit = findBeatInVoiceList(vList, tickInBar);
    if (hit) results.push(hit);
  }
  return results;
}

/**
 * Find the primary beat sounding on `(trackIndex, staffIndex)` at `(barIndex, tickInBar)`.
 * Prefers a non-rest voice when multiple voices exist.
 */
export function findCompanionBeat(
  index: SyncIndex,
  barIndex: number,
  staffIndex: number,
  tickInBar: number,
  trackIndex = 0,
): BeatSyncEntry | null {
  const beats = findCompanionBeats(index, barIndex, staffIndex, tickInBar, trackIndex);
  if (beats.length === 0) return null;
  return beats.find((b) => !b.isRest && b.notes.length > 0) ?? beats[0];
}
