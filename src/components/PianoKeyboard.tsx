import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Lock, Maximize2, Minimize2, Unlock, Waves, X } from 'lucide-react';
import type { FollowHandMode } from '../types';
import { isBlackKey, midiToScientific } from '../engine/musicTheory';

export interface ActiveHandBeat {
  key: string;
  midis: number[];
  strikeMidis: number[]; // excludes tie destinations
  lifting: boolean;
}

export interface WaitKeyboardFeedback {
  active: boolean;
  phase: 'count-in' | 'playing' | 'waiting' | 'finished';
  effectiveHand: 'rh' | 'lh' | 'both';
  expectedMidis: number[];
  expectedRhMidis: number[];
  expectedLhMidis: number[];
  matchedMidis: number[];
  wrongMidis: number[];
  justMatchedMidis: number[];
}

interface PianoKeyboardProps {
  rhBeats: ActiveHandBeat[];
  lhBeats: ActiveHandBeat[];
  externalMidis?: number[];
  externalSustain?: boolean;
  waitFeedback?: WaitKeyboardFeedback | null;
  primaryStaffIndex: number; // 0 = RH, 1 = LH
  followHand: FollowHandMode;
  scoreMidiRange: { min: number; max: number } | null;
  keySignature: number;
  autoCenter: boolean;
  computerKeysEnabled: boolean;
  activeTrackLabel?: string | null;
  onCycleActiveTrack?: () => void;
  onToggleAutoCenter: () => void;
  onClose: () => void;
  onNoteOn: (midi: number, velocity?: number) => void;
  onNoteOff: (midi: number) => void;
  onSustainChange: (enabled: boolean) => void;
  onReleaseAll: () => void;
}

const DEFAULT_MIN_MIDI = 36; // C2
const DEFAULT_MAX_MIDI = 96; // C7
const WHITE_KEY_W = 28;
const BLACK_KEY_W = 18;
const STRIKE_DURATION_MS = 280;

// Desktop polyphonic keyboard layout (centered on Middle C4 = 60, avoids Space/Arrow shortcuts)
const COMPUTER_KEY_TO_MIDI: Record<string, number> = {
  // Lower octave white keys (C3..B3)
  KeyZ: 48,
  KeyX: 50,
  KeyC: 52,
  KeyV: 53,
  KeyB: 55,
  KeyN: 57,
  KeyM: 59,
  // Main octave white keys (C4..E5)
  KeyA: 60,
  KeyS: 62,
  KeyD: 64,
  KeyF: 65,
  KeyG: 67,
  KeyH: 69,
  KeyJ: 71,
  KeyK: 72,
  KeyL: 74,
  Semicolon: 76,
  // Main octave black keys (C#4..D#5)
  KeyW: 61,
  KeyE: 63,
  KeyT: 66,
  KeyY: 68,
  KeyU: 70,
  KeyO: 73,
  KeyP: 75,
};

interface KeySpec {
  midi: number;
  black: boolean;
  left: number;
  width: number;
  anchorLabel: string | null;
}

function clampToOctaveBounds(minMidi: number, maxMidi: number): { min: number; max: number } {
  const lo = Math.max(21, Math.floor((minMidi - 2) / 12) * 12);
  const hi = Math.min(108, Math.ceil((maxMidi + 3) / 12) * 12);
  if (hi - lo < 24) {
    return { min: Math.max(21, lo), max: Math.min(108, lo + 24) };
  }
  return { min: lo, max: hi };
}

function buildKeyboardLayout(
  minMidi: number,
  maxMidi: number,
  whiteW: number,
  blackW: number,
): { whiteKeys: KeySpec[]; blackKeys: KeySpec[]; totalWidth: number; whiteCount: number } {
  const whiteKeys: KeySpec[] = [];
  const blackKeys: KeySpec[] = [];
  let whiteIndex = 0;

  for (let midi = minMidi; midi <= maxMidi; midi++) {
    const black = isBlackKey(midi);
    const pc = midi % 12;
    const octave = Math.floor(midi / 12) - 1;
    if (!black) {
      whiteKeys.push({
        midi,
        black: false,
        left: whiteIndex * whiteW,
        width: whiteW,
        anchorLabel: pc === 0 ? `C${octave}` : null,
      });
      whiteIndex += 1;
    } else {
      const left = whiteIndex * whiteW - blackW / 2;
      blackKeys.push({
        midi,
        black: true,
        left,
        width: blackW,
        anchorLabel: null,
      });
    }
  }

  return { whiteKeys, blackKeys, totalWidth: whiteIndex * whiteW, whiteCount: whiteIndex };
}

export function PianoKeyboard({
  rhBeats,
  lhBeats,
  externalMidis = [],
  externalSustain = false,
  waitFeedback = null,
  primaryStaffIndex,
  followHand,
  scoreMidiRange,
  keySignature,
  autoCenter,
  computerKeysEnabled,
  activeTrackLabel = null,
  onCycleActiveTrack,
  onToggleAutoCenter,
  onClose,
  onNoteOn,
  onNoteOff,
  onSustainChange,
  onReleaseAll,
}: PianoKeyboardProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const keysRef = useRef<HTMLDivElement | null>(null);
  const [pressedMidis, setPressedMidis] = useState<number[]>([]);
  const [fitAllMode, setFitAllMode] = useState(false);
  const [scrollLocked, setScrollLocked] = useState(false);
  const [sustainOn, setSustainOn] = useState(false);
  const [containerWidth, setContainerWidth] = useState(360);
  const [scrollLeftState, setScrollLeftState] = useState(0);

  // Multi-source active key tracking: pointerId -> midi, keyboard code -> midi, midi -> ref count
  const pointerMidiRef = useRef<Map<number, number>>(new Map());
  const compKeyMidiRef = useRef<Map<string, number>>(new Map());
  const midiCountsRef = useRef<Map<number, number>>(new Map());

  const callbacksRef = useRef({ onNoteOn, onNoteOff, onSustainChange, onReleaseAll });
  callbacksRef.current = { onNoteOn, onNoteOff, onSustainChange, onReleaseAll };

  const isTouchLocked = fitAllMode || scrollLocked;

  const syncPressedState = useCallback(() => {
    const sorted = Array.from(midiCountsRef.current.keys()).sort((a, b) => a - b);
    setPressedMidis((prev) => {
      if (prev.length === sorted.length && prev.every((v, i) => v === sorted[i])) {
        return prev;
      }
      return sorted;
    });
  }, []);

  const acquireMidi = useCallback(
    (midi: number) => {
      const prev = midiCountsRef.current.get(midi) ?? 0;
      midiCountsRef.current.set(midi, prev + 1);
      if (prev === 0) {
        callbacksRef.current.onNoteOn(midi, 0.78);
      }
      syncPressedState();
    },
    [syncPressedState],
  );

  const releaseMidi = useCallback(
    (midi: number) => {
      const prev = midiCountsRef.current.get(midi) ?? 0;
      if (prev <= 1) {
        midiCountsRef.current.delete(midi);
        if (prev >= 1) {
          callbacksRef.current.onNoteOff(midi);
        }
      } else {
        midiCountsRef.current.set(midi, prev - 1);
      }
      syncPressedState();
    },
    [syncPressedState],
  );

  const releaseAllInputs = useCallback(() => {
    pointerMidiRef.current.clear();
    compKeyMidiRef.current.clear();
    if (midiCountsRef.current.size > 0) {
      for (const midi of midiCountsRef.current.keys()) {
        callbacksRef.current.onNoteOff(midi);
      }
      midiCountsRef.current.clear();
      setPressedMidis([]);
    }
  }, []);

  // Per-hand, per-voice strike animation tracking: distinguishes fresh Attack (落下) vs Sustain (按住延续).
  const [rhStrike, setRhStrike] = useState<{ active: boolean; parity: 'a' | 'b'; midis: Set<number> }>({
    active: false,
    parity: 'a',
    midis: new Set(),
  });
  const [lhStrike, setLhStrike] = useState<{ active: boolean; parity: 'a' | 'b'; midis: Set<number> }>({
    active: false,
    parity: 'a',
    midis: new Set(),
  });

  const prevRhKeysRef = useRef<Set<string>>(new Set());
  const prevLhKeysRef = useRef<Set<string>>(new Set());
  const rhStrikeTimerRef = useRef<number | null>(null);
  const lhStrikeTimerRef = useRef<number | null>(null);

  const rhKeySig = useMemo(() => rhBeats.map((b) => b.key).join('|'), [rhBeats]);
  const lhKeySig = useMemo(() => lhBeats.map((b) => b.key).join('|'), [lhBeats]);

  useEffect(() => {
    const nextSet = new Set(rhBeats.map((b) => b.key));
    if (nextSet.size === 0) {
      prevRhKeysRef.current = nextSet;
      setRhStrike((s) => (s.active ? { ...s, active: false, midis: new Set() } : s));
      return;
    }
    const newlyStruck: number[] = [];
    for (const b of rhBeats) {
      if (!prevRhKeysRef.current.has(b.key)) {
        for (const m of b.strikeMidis) newlyStruck.push(m);
      }
    }
    prevRhKeysRef.current = nextSet;
    if (newlyStruck.length > 0) {
      if (rhStrikeTimerRef.current) window.clearTimeout(rhStrikeTimerRef.current);
      setRhStrike((prev) => ({
        active: true,
        parity: prev.parity === 'a' ? 'b' : 'a',
        midis: new Set(newlyStruck),
      }));
      rhStrikeTimerRef.current = window.setTimeout(() => {
        setRhStrike((prev) => ({ ...prev, active: false }));
      }, STRIKE_DURATION_MS);
    }
  }, [rhKeySig, rhBeats]);

  useEffect(() => {
    const nextSet = new Set(lhBeats.map((b) => b.key));
    if (nextSet.size === 0) {
      prevLhKeysRef.current = nextSet;
      setLhStrike((s) => (s.active ? { ...s, active: false, midis: new Set() } : s));
      return;
    }
    const newlyStruck: number[] = [];
    for (const b of lhBeats) {
      if (!prevLhKeysRef.current.has(b.key)) {
        for (const m of b.strikeMidis) newlyStruck.push(m);
      }
    }
    prevLhKeysRef.current = nextSet;
    if (newlyStruck.length > 0) {
      if (lhStrikeTimerRef.current) window.clearTimeout(lhStrikeTimerRef.current);
      setLhStrike((prev) => ({
        active: true,
        parity: prev.parity === 'a' ? 'b' : 'a',
        midis: new Set(newlyStruck),
      }));
      lhStrikeTimerRef.current = window.setTimeout(() => {
        setLhStrike((prev) => ({ ...prev, active: false }));
      }, STRIKE_DURATION_MS);
    }
  }, [lhKeySig, lhBeats]);

  useEffect(() => {
    return () => {
      if (rhStrikeTimerRef.current) window.clearTimeout(rhStrikeTimerRef.current);
      if (lhStrikeTimerRef.current) window.clearTimeout(lhStrikeTimerRef.current);
      pointerMidiRef.current.clear();
      compKeyMidiRef.current.clear();
      midiCountsRef.current.clear();
      callbacksRef.current.onReleaseAll();
    };
  }, []);

  // Global safety listeners so lifting a finger outside the keyboard, switching tabs,
  // or browser touch scroll cancellation never leaves a stuck note.
  useEffect(() => {
    const handlePointerEnd = (e: PointerEvent) => {
      const prevMidi = pointerMidiRef.current.get(e.pointerId);
      if (prevMidi === undefined) return;
      pointerMidiRef.current.delete(e.pointerId);
      if (prevMidi >= 0) {
        releaseMidi(prevMidi);
      }
    };

    const handleBlur = () => {
      releaseAllInputs();
    };

    const handleVisibility = () => {
      if (document.hidden) releaseAllInputs();
    };

    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);
    window.addEventListener('blur', handleBlur);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [releaseMidi, releaseAllInputs]);

  // Desktop computer keyboard polyphony (A-L / W-P / Z-M) while virtual keyboard is open
  useEffect(() => {
    if (!computerKeysEnabled) {
      for (const midi of compKeyMidiRef.current.values()) {
        releaseMidi(midi);
      }
      compKeyMidiRef.current.clear();
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const midi = COMPUTER_KEY_TO_MIDI[e.code];
      if (midi === undefined) return;
      if (compKeyMidiRef.current.has(e.code)) return;
      e.preventDefault();
      compKeyMidiRef.current.set(e.code, midi);
      acquireMidi(midi);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const midi = compKeyMidiRef.current.get(e.code);
      if (midi === undefined) return;
      compKeyMidiRef.current.delete(e.code);
      releaseMidi(midi);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [computerKeysEnabled, acquireMidi, releaseMidi]);

  // Observe available viewport width for fit-all overview mode & off-screen detection
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      setContainerWidth(Math.max(200, el.clientWidth - 12));
      setScrollLeftState(el.scrollLeft);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const range = useMemo(() => {
    if (fitAllMode && scoreMidiRange) {
      return clampToOctaveBounds(scoreMidiRange.min, scoreMidiRange.max);
    }
    const min = Math.min(DEFAULT_MIN_MIDI, scoreMidiRange?.min ?? DEFAULT_MIN_MIDI);
    const max = Math.max(DEFAULT_MAX_MIDI, scoreMidiRange?.max ?? DEFAULT_MAX_MIDI);
    return { min: Math.max(21, min), max: Math.min(108, max) };
  }, [fitAllMode, scoreMidiRange]);

  const layout = useMemo(() => {
    if (!fitAllMode) {
      return buildKeyboardLayout(range.min, range.max, WHITE_KEY_W, BLACK_KEY_W);
    }
    let whites = 0;
    for (let m = range.min; m <= range.max; m++) {
      if (!isBlackKey(m)) whites += 1;
    }
    const whiteW = Math.max(10, Math.min(WHITE_KEY_W, containerWidth / Math.max(14, whites)));
    const blackW = Math.max(6.5, whiteW * 0.64);
    return buildKeyboardLayout(range.min, range.max, whiteW, blackW);
  }, [fitAllMode, range, containerWidth]);

  const keyXMap = useMemo(() => {
    const map = new Map<number, number>();
    for (const k of layout.whiteKeys) map.set(k.midi, k.left + k.width / 2);
    for (const k of layout.blackKeys) map.set(k.midi, k.left + k.width / 2);
    return map;
  }, [layout]);

  const rhMidis = useMemo(() => {
    const s = new Set<number>();
    for (const b of rhBeats) for (const m of b.midis) s.add(m);
    return Array.from(s).sort((a, b) => a - b);
  }, [rhBeats]);

  const lhMidis = useMemo(() => {
    const s = new Set<number>();
    for (const b of lhBeats) for (const m of b.midis) s.add(m);
    return Array.from(s).sort((a, b) => a - b);
  }, [lhBeats]);

  const rhSet = useMemo(() => {
    const s = new Set<number>();
    for (const b of rhBeats) {
      if (!b.lifting) for (const m of b.midis) s.add(m);
    }
    return s;
  }, [rhBeats]);

  const lhSet = useMemo(() => {
    const s = new Set<number>();
    for (const b of lhBeats) {
      if (!b.lifting) for (const m of b.midis) s.add(m);
    }
    return s;
  }, [lhBeats]);

  const waitActive = Boolean(waitFeedback?.active);
  const waitExpectedMidis = useMemo(
    () => (waitActive && waitFeedback ? waitFeedback.expectedMidis : []),
    [waitActive, waitFeedback],
  );
  const waitExpectedSet = useMemo(() => new Set(waitExpectedMidis), [waitExpectedMidis]);
  const waitExpectedRhSet = useMemo(
    () => new Set(waitActive && waitFeedback ? waitFeedback.expectedRhMidis : []),
    [waitActive, waitFeedback],
  );
  const waitExpectedLhSet = useMemo(
    () => new Set(waitActive && waitFeedback ? waitFeedback.expectedLhMidis : []),
    [waitActive, waitFeedback],
  );
  const waitCorrectSet = useMemo(() => {
    const s = new Set<number>();
    if (waitActive && waitFeedback) {
      for (const m of waitFeedback.matchedMidis) s.add(m);
      for (const m of waitFeedback.justMatchedMidis) s.add(m);
    }
    return s;
  }, [waitActive, waitFeedback]);
  const waitWrongSet = useMemo(
    () => new Set(waitActive && waitFeedback ? waitFeedback.wrongMidis : []),
    [waitActive, waitFeedback],
  );


  const scrollToMidis = useCallback(
    (midis: number[], behavior: ScrollBehavior = 'smooth') => {
      const el = scrollRef.current;
      if (!el || midis.length === 0 || layout.totalWidth <= el.clientWidth) return;
      const xs = midis.map((m) => keyXMap.get(m)).filter((x): x is number => x !== undefined);
      if (xs.length === 0) return;
      const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
      const targetLeft = Math.max(0, midX - el.clientWidth / 2);
      el.scrollTo({ left: targetLeft, behavior });
    },
    [keyXMap, layout.totalWidth],
  );

  // Initial scroll near Middle C (C4 = 60) in normal mode (only when keyboard overflows viewport)
  useEffect(() => {
    if (fitAllMode) return;
    const el = scrollRef.current;
    if (!el) return;
    if (layout.totalWidth <= el.clientWidth) {
      el.scrollLeft = 0;
      setScrollLeftState(0);
      return;
    }
    const c4x = keyXMap.get(60) ?? 0;
    el.scrollLeft = Math.max(0, c4x - el.clientWidth / 2);
    setScrollLeftState(el.scrollLeft);
  }, [keyXMap, fitAllMode, layout.totalWidth]);

  // Smart auto-center: respects followHand & prioritizes waiting targets during Wait Mode
  useEffect(() => {
    if (!autoCenter || fitAllMode || scrollLocked) return;
    if (!waitActive && pressedMidis.length > 0) return;
    const el = scrollRef.current;
    if (!el || layout.totalWidth <= el.clientWidth) return;

    const getXs = (list: number[]) =>
      list.map((m) => keyXMap.get(m)).filter((x): x is number => x !== undefined);

    let targetMidis: number[] = [];

    if (waitActive && waitExpectedMidis.length > 0) {
      targetMidis = waitExpectedMidis;
    } else if (followHand === 'rh' && rhMidis.length > 0) {
      targetMidis = rhMidis;
    } else if (followHand === 'lh' && lhMidis.length > 0) {
      targetMidis = lhMidis;
    } else {
      const both = [...rhMidis, ...lhMidis];
      const bothXs = getXs(both);
      if (bothXs.length > 0) {
        const span = Math.max(...bothXs) - Math.min(...bothXs);
        if (span <= el.clientWidth - 44) {
          targetMidis = both;
        } else {
          targetMidis =
            primaryStaffIndex === 1 && lhMidis.length > 0
              ? lhMidis
              : rhMidis.length > 0
                ? rhMidis
                : lhMidis;
        }
      }
    }

    const xs = getXs(targetMidis);
    if (xs.length === 0) return;

    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const pad = 28;
    if (minX < el.scrollLeft + pad || maxX > el.scrollLeft + el.clientWidth - pad) {
      const midX = (minX + maxX) / 2;
      el.scrollTo({ left: Math.max(0, midX - el.clientWidth / 2), behavior: 'smooth' });
    }
  }, [
    waitActive,
    waitExpectedMidis,
    rhMidis,
    lhMidis,
    primaryStaffIndex,
    followHand,
    autoCenter,
    fitAllMode,
    scrollLocked,
    pressedMidis.length,
    keyXMap,
    layout.totalWidth,
  ]);

  const offscreenHints = useMemo(() => {
    if (fitAllMode || layout.totalWidth <= containerWidth) return { left: null, right: null };
    const viewLeft = scrollLeftState + 8;
    const viewRight = scrollLeftState + containerWidth - 8;

    const checkHand = (midis: number[], hand: 'rh' | 'lh') => {
      const xs = midis
        .map((m) => ({ m, x: keyXMap.get(m) }))
        .filter((it): it is { m: number; x: number } => it.x !== undefined);
      if (xs.length === 0) return null;
      const anyLeft = xs.some((it) => it.x < viewLeft);
      const anyRight = xs.some((it) => it.x > viewRight);
      const label = midis.map((m) => midiToScientific(m, keySignature)).join(' ');
      if (anyLeft) return { side: 'left' as const, hand, label, midis };
      if (anyRight) return { side: 'right' as const, hand, label, midis };
      return null;
    };

    const rhHint = checkHand(rhMidis, 'rh');
    const lhHint = checkHand(lhMidis, 'lh');
    return {
      left: lhHint?.side === 'left' ? lhHint : rhHint?.side === 'left' ? rhHint : null,
      right: rhHint?.side === 'right' ? rhHint : lhHint?.side === 'right' ? lhHint : null,
    };
  }, [fitAllMode, scrollLeftState, containerWidth, keyXMap, rhMidis, lhMidis, keySignature]);

  /**
   * Fast coordinate hit-test for multi-finger glissando when touch-scroll is locked.
   * Checks black keys (z-index 2, upper ~60% of keyboard height) before white keys.
   */
  const hitTestKeyAtClientPoint = useCallback(
    (clientX: number, clientY: number): number | null => {
      const el = keysRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x < 0 || x > rect.width || y < -16 || y > rect.height + 24) return null;

      const blackLimitY = rect.height * 0.61;
      if (y <= blackLimitY) {
        for (const k of layout.blackKeys) {
          if (x >= k.left && x <= k.left + k.width) {
            return k.midi;
          }
        }
      }
      for (const k of layout.whiteKeys) {
        if (x >= k.left && x <= k.left + k.width) {
          return k.midi;
        }
      }
      return null;
    },
    [layout],
  );

  const handleKeyPointerDown = (midi: number, e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    // Only call preventDefault & capture when touch scrolling is locked (or for mouse),
    // so normal touch mode retains smooth 1-finger horizontal scroll while still allowing
    // simultaneous multi-finger chord taps.
    if (isTouchLocked || e.pointerType === 'mouse') {
      e.preventDefault();
      try {
        keysRef.current?.setPointerCapture(e.pointerId);
      } catch {
        // ignore if pointer cannot be captured
      }
    }

    const existing = pointerMidiRef.current.get(e.pointerId);
    if (existing !== undefined && existing >= 0) {
      if (existing === midi) return;
      releaseMidi(existing);
    }

    pointerMidiRef.current.set(e.pointerId, midi);
    acquireMidi(midi);
  };

  const handleKeysPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isTouchLocked && e.pointerType !== 'mouse') return;
    const prevMidi = pointerMidiRef.current.get(e.pointerId);
    if (prevMidi === undefined) return;

    const hitMidi = hitTestKeyAtClientPoint(e.clientX, e.clientY);
    const nextMidi = hitMidi ?? -1;
    if (nextMidi === prevMidi) return;

    if (prevMidi >= 0) {
      releaseMidi(prevMidi);
    }
    pointerMidiRef.current.set(e.pointerId, nextMidi);
    if (nextMidi >= 0) {
      acquireMidi(nextMidi);
    }
  };

  const handleToggleSustain = () => {
    const next = !sustainOn;
    setSustainOn(next);
    onSustainChange(next);
  };

  const combinedPressedMidis = useMemo(() => {
    if (externalMidis.length === 0) return pressedMidis;
    if (pressedMidis.length === 0) return externalMidis;
    return Array.from(new Set([...pressedMidis, ...externalMidis])).sort((a, b) => a - b);
  }, [pressedMidis, externalMidis]);

  const combinedPressedSet = useMemo(() => new Set(combinedPressedMidis), [combinedPressedMidis]);

  const getKeyClass = (midi: number, base: string) => {
    const isRh = rhSet.has(midi);
    const isLh = lhSet.has(midi);
    const isRhStrike = isRh && rhStrike.active && rhStrike.midis.has(midi);
    const isLhStrike = isLh && lhStrike.active && lhStrike.midis.has(midi);
    const isPressed = combinedPressedSet.has(midi);

    const parts = [base];

    if (waitActive) {
      const isWrong = waitWrongSet.has(midi);
      const isCorrect = waitCorrectSet.has(midi);
      const isTarget = waitExpectedSet.has(midi);

      if (isWrong) {
        parts.push('is-wait-wrong');
        return parts.join(' ');
      }
      if (isCorrect) {
        parts.push('is-wait-correct');
        return parts.join(' ');
      }
      if (isTarget) {
        const wantRh = waitExpectedRhSet.has(midi);
        const wantLh = waitExpectedLhSet.has(midi);
        const handCls =
          wantRh && wantLh
            ? 'is-wait-both'
            : wantLh || waitFeedback?.effectiveHand === 'lh'
              ? 'is-wait-lh'
              : 'is-wait-rh';
        parts.push('is-wait-target', handCls);
        if (waitFeedback?.phase === 'waiting') parts.push('is-wait-pulse');
        return parts.join(' ');
      }

      // Accompaniment hand stays gently visible on non-target keys
      if (isRh && isLh) parts.push('is-both', 'is-wait-accompaniment');
      else if (isRh) parts.push('is-rh', 'is-wait-accompaniment');
      else if (isLh) parts.push('is-lh', 'is-wait-accompaniment');

      if (isPressed) parts.push('is-pressed');
      return parts.join(' ');
    }

    if (isRh && isLh) parts.push('is-both');
    else if (isRh) parts.push('is-rh');
    else if (isLh) parts.push('is-lh');

    if (isRhStrike || isLhStrike) {
      const parity = isRhStrike ? rhStrike.parity : lhStrike.parity;
      parts.push(`is-strike-${parity}`);
    } else if (isRh || isLh) {
      parts.push('is-held');
    }

    if (isPressed) parts.push('is-pressed');
    return parts.join(' ');
  };

  const pressedLabel = useMemo(() => {
    if (combinedPressedMidis.length === 0) return null;
    const names = combinedPressedMidis.slice(0, 6).map((m) => midiToScientific(m, keySignature));
    return combinedPressedMidis.length > 6
      ? `${names.join(' ')} +${combinedPressedMidis.length - 6}`
      : names.join(' ');
  }, [combinedPressedMidis, keySignature]);

  return (
    <section className="piano-drawer" aria-label="虚拟钢琴键位条">
      <div className="piano-header">
        <div className="piano-legend">
          {activeTrackLabel && (
            <button
              type="button"
              className="kb-track-chip"
              onClick={onCycleActiveTrack}
              title={`当前琴键跟随声部：${activeTrackLabel}（点击切换下一个声部）`}
            >
              {activeTrackLabel}
            </button>
          )}
          {waitActive ? (
            waitFeedback?.effectiveHand === 'both' ? (
              <>
                <span className="legend-item">
                  <i className="hand-dot rh is-pulse" />
                  右
                </span>
                <span className="legend-item">
                  <i className="hand-dot lh is-pulse" />
                  左
                </span>
                <span className="legend-item">
                  <i className="hand-dot wait-ok" />
                  对
                </span>
                <span className="legend-item">
                  <i className="hand-dot wait-err" />
                  错
                </span>
              </>
            ) : (
              <>
                <span className="legend-item">
                  <i
                    className={`hand-dot ${
                      waitFeedback?.effectiveHand === 'lh' ? 'lh' : 'rh'
                    } is-pulse`}
                  />
                  待弹
                </span>
                <span className="legend-item">
                  <i className="hand-dot wait-ok" />
                  弹对
                </span>
                <span className="legend-item">
                  <i className="hand-dot wait-err" />
                  弹错
                </span>
              </>
            )
          ) : (
            <>
              <span className="legend-item">
                <i className={`hand-dot rh ${rhStrike.active ? 'is-pulse' : ''}`} />
                右手
              </span>
              <span className="legend-item">
                <i className={`hand-dot lh ${lhStrike.active ? 'is-pulse' : ''}`} />
                左手
              </span>
            </>
          )}
          {pressedLabel && (
            <span
              className={`pressed-pill ${
                waitActive && combinedPressedMidis.some((m) => waitWrongSet.has(m))
                  ? 'is-wrong'
                  : ''
              }`}
            >
              {pressedLabel}
            </span>
          )}
        </div>
        <div className="piano-header-actions">
          <button
            type="button"
            className={`mini-pill ${sustainOn || externalSustain ? 'is-active is-sustain' : ''}`}
            onClick={handleToggleSustain}
            aria-pressed={sustainOn || externalSustain}
            title={
              externalSustain
                ? '已检测到外接电钢琴延音踏板踩下'
                : sustainOn
                  ? '关闭延音踏板（抬手即收音）'
                  : '开启延音踏板（抬手后继续共鸣）'
            }
          >
            <Waves size={12} />
            <span>延音</span>
          </button>
          {!fitAllMode && (
            <button
              type="button"
              className={`mini-pill ${scrollLocked ? 'is-active' : ''}`}
              onClick={() => setScrollLocked((v) => !v)}
              aria-pressed={scrollLocked}
              title={
                scrollLocked
                  ? '已锁定琴键滚动：支持多指和弦与滑音；再次点击恢复滑动'
                  : '锁定琴键滚动：触屏弹多指和弦或滑音时防止误拖滚动'
              }
            >
              {scrollLocked ? <Lock size={12} /> : <Unlock size={12} />}
              <span>{scrollLocked ? '已锁滚' : '锁滚'}</span>
            </button>
          )}
          <button
            type="button"
            className={`mini-pill ${fitAllMode ? 'is-active' : ''}`}
            onClick={() => setFitAllMode((v) => !v)}
            title={fitAllMode ? '切回大键可点按模式' : '全览模式：按本曲音域铺满整屏，双手同屏可见'}
          >
            {fitAllMode ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
            <span>{fitAllMode ? '全览中' : '全览'}</span>
          </button>
          {!fitAllMode && (
            <button
              type="button"
              className={`mini-pill ${autoCenter ? 'is-active' : ''}`}
              onClick={onToggleAutoCenter}
              title="自动跟随当前手所在音区"
            >
              <Crosshair size={12} />
              <span>跟随</span>
            </button>
          )}
          <button
            type="button"
            className="icon-btn-xs"
            onClick={onClose}
            aria-label="收起虚拟琴键"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="piano-stage-wrap">
        {offscreenHints.left && (
          <button
            type="button"
            className={`piano-edge-hint left is-${offscreenHints.left.hand}`}
            onClick={() => scrollToMidis(offscreenHints.left!.midis)}
            title="点击滑动到该手音区"
          >
            ◀ {offscreenHints.left.hand === 'lh' ? '左' : '右'} {offscreenHints.left.label}
          </button>
        )}
        {offscreenHints.right && (
          <button
            type="button"
            className={`piano-edge-hint right is-${offscreenHints.right.hand}`}
            onClick={() => scrollToMidis(offscreenHints.right!.midis)}
            title="点击滑动到该手音区"
          >
            {offscreenHints.right.hand === 'rh' ? '右' : '左'} {offscreenHints.right.label} ▶
          </button>
        )}

        <div
          ref={scrollRef}
          className={`piano-scroll ${fitAllMode ? 'is-fit-all' : ''} ${isTouchLocked ? 'is-touch-locked' : ''}`}
          onScroll={(e) => setScrollLeftState(e.currentTarget.scrollLeft)}
        >
          <div
            ref={keysRef}
            className={`piano-keys ${isTouchLocked ? 'is-touch-locked' : ''}`}
            style={{ width: `${layout.totalWidth}px` }}
            onPointerMove={handleKeysPointerMove}
            onContextMenu={(e) => e.preventDefault()}
          >
            {layout.whiteKeys.map((k) => {
              const showWaitDot =
                waitActive && waitExpectedSet.has(k.midi) && !waitCorrectSet.has(k.midi);
              return (
                <button
                  key={k.midi}
                  type="button"
                  data-midi={k.midi}
                  className={getKeyClass(k.midi, 'pkey-white')}
                  style={{ left: `${k.left}px`, width: `${k.width}px` }}
                  onPointerDown={(e) => handleKeyPointerDown(k.midi, e)}
                  aria-label={midiToScientific(k.midi, keySignature)}
                >
                  {showWaitDot && <span className="pkey-wait-dot" aria-hidden="true" />}
                  {k.anchorLabel && (
                    <span className={`pkey-anchor ${k.midi === 60 ? 'is-middle-c' : ''}`}>
                      {k.anchorLabel}
                    </span>
                  )}
                </button>
              );
            })}
            {layout.blackKeys.map((k) => {
              const showWaitDot =
                waitActive && waitExpectedSet.has(k.midi) && !waitCorrectSet.has(k.midi);
              return (
                <button
                  key={k.midi}
                  type="button"
                  data-midi={k.midi}
                  className={getKeyClass(k.midi, 'pkey-black')}
                  style={{ left: `${k.left}px`, width: `${k.width}px` }}
                  onPointerDown={(e) => handleKeyPointerDown(k.midi, e)}
                  aria-label={midiToScientific(k.midi, keySignature)}
                >
                  {showWaitDot && <span className="pkey-wait-dot is-black" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
