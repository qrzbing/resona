import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Maximize2, Minimize2, X } from 'lucide-react';
import type { FollowHandMode } from '../types';
import { isBlackKey, midiToScientific } from '../engine/musicTheory';

export interface ActiveHandBeat {
  key: string;
  midis: number[];
  strikeMidis: number[]; // excludes tie destinations
  lifting: boolean;
}

interface PianoKeyboardProps {
  rhBeats: ActiveHandBeat[];
  lhBeats: ActiveHandBeat[];
  primaryStaffIndex: number; // 0 = RH, 1 = LH
  followHand: FollowHandMode;
  scoreMidiRange: { min: number; max: number } | null;
  keySignature: number;
  autoCenter: boolean;
  onToggleAutoCenter: () => void;
  onClose: () => void;
  onPressKey: (midi: number) => void;
}

const DEFAULT_MIN_MIDI = 36; // C2
const DEFAULT_MAX_MIDI = 96; // C7
const WHITE_KEY_W = 28;
const BLACK_KEY_W = 18;
const STRIKE_DURATION_MS = 280;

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
  primaryStaffIndex,
  followHand,
  scoreMidiRange,
  keySignature,
  autoCenter,
  onToggleAutoCenter,
  onClose,
  onPressKey,
}: PianoKeyboardProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [pressedMidi, setPressedMidi] = useState<number | null>(null);
  const [fitAllMode, setFitAllMode] = useState(false);
  const [containerWidth, setContainerWidth] = useState(360);
  const [scrollLeftState, setScrollLeftState] = useState(0);
  const pressTimerRef = useRef<number | null>(null);

  // Per-hand, per-voice strike animation tracking: distinguishes fresh Attack (落下) vs Sustain (按住延续).
  // When Voice 1 re-strikes while Voice 2 keeps holding a whole note, only the newly-entered beatKey's
  // non-tied notes trigger the strike flash; already-active voice keys stay smoothly held.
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
      if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current);
      if (rhStrikeTimerRef.current) window.clearTimeout(rhStrikeTimerRef.current);
      if (lhStrikeTimerRef.current) window.clearTimeout(lhStrikeTimerRef.current);
    };
  }, []);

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

  // All sounding midis per hand (used for viewport centering / edge hints, stable across pre-release lift)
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

  // Visible pressed keys per hand (excludes voices currently in their brief pre-release lift window)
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

  // Smart auto-center: respects followHand AND never centers on empty gap when hands span > screen width
  useEffect(() => {
    if (!autoCenter || fitAllMode) return;
    const el = scrollRef.current;
    if (!el || layout.totalWidth <= el.clientWidth) return;

    const getXs = (list: number[]) =>
      list.map((m) => keyXMap.get(m)).filter((x): x is number => x !== undefined);

    let targetMidis: number[] = [];

    if (followHand === 'rh' && rhMidis.length > 0) {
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
  }, [rhMidis, lhMidis, primaryStaffIndex, followHand, autoCenter, fitAllMode, keyXMap, layout.totalWidth]);

  // Off-screen edge hints when zoomed in and keyboard overflows viewport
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

  const handleKeyDown = (midi: number) => {
    onPressKey(midi);
    setPressedMidi(midi);
    if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current);
    pressTimerRef.current = window.setTimeout(() => setPressedMidi(null), 420);
  };

  const getKeyClass = (midi: number, base: string) => {
    const isRh = rhSet.has(midi);
    const isLh = lhSet.has(midi);
    const isRhStrike = isRh && rhStrike.active && rhStrike.midis.has(midi);
    const isLhStrike = isLh && lhStrike.active && lhStrike.midis.has(midi);
    const isPressed = pressedMidi === midi;

    const parts = [base];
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

  return (
    <section className="piano-drawer" aria-label="虚拟钢琴键位条">
      <div className="piano-header">
        <div className="piano-legend">
          <span className="legend-item">
            <i className={`hand-dot rh ${rhStrike.active ? 'is-pulse' : ''}`} />
            右手
          </span>
          <span className="legend-item">
            <i className={`hand-dot lh ${lhStrike.active ? 'is-pulse' : ''}`} />
            左手
          </span>
          {pressedMidi !== null && (
            <span className="pressed-pill">{midiToScientific(pressedMidi, keySignature)}</span>
          )}
        </div>
        <div className="piano-header-actions">
          <button
            type="button"
            className={`mini-pill ${fitAllMode ? 'is-active' : ''}`}
            onClick={() => setFitAllMode((v) => !v)}
            title={fitAllMode ? '切回大键可点按模式' : '全览模式：按本曲音域铺满整屏，双手同屏可见'}
          >
            {fitAllMode ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
            <span>{fitAllMode ? '全览中' : '双手全览'}</span>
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
          className={`piano-scroll ${fitAllMode ? 'is-fit-all' : ''}`}
          onScroll={(e) => setScrollLeftState(e.currentTarget.scrollLeft)}
        >
          <div className="piano-keys" style={{ width: `${layout.totalWidth}px` }}>
            {layout.whiteKeys.map((k) => (
              <button
                key={k.midi}
                type="button"
                className={getKeyClass(k.midi, 'pkey-white')}
                style={{ left: `${k.left}px`, width: `${k.width}px` }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  handleKeyDown(k.midi);
                }}
                aria-label={midiToScientific(k.midi, keySignature)}
              >
                {k.anchorLabel && (
                  <span className={`pkey-anchor ${k.midi === 60 ? 'is-middle-c' : ''}`}>
                    {k.anchorLabel}
                  </span>
                )}
              </button>
            ))}
            {layout.blackKeys.map((k) => (
              <button
                key={k.midi}
                type="button"
                className={getKeyClass(k.midi, 'pkey-black')}
                style={{ left: `${k.left}px`, width: `${k.width}px` }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  handleKeyDown(k.midi);
                }}
                aria-label={midiToScientific(k.midi, keySignature)}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
