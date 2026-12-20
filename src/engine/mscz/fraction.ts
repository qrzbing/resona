import type { Rational } from './types';

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

export const ZERO: Rational = Object.freeze({ num: 0, den: 1 });

export function frac(num: number, den = 1): Rational {
  if (!Number.isInteger(num) || !Number.isInteger(den)) {
    throw new RangeError(`分数分子与分母必须为整数: ${num}/${den}`);
  }
  if (den === 0) {
    throw new RangeError('分数分母不能为 0');
  }
  if (num === 0) return { num: 0, den: 1 };
  if (den < 0) {
    num = -num;
    den = -den;
  }
  const g = gcd(num, den);
  return { num: num / g, den: den / g };
}

const INT_RE = /^[+-]?\d+$/;
const FRAC_RE = /^([+-]?\d+)\s*\/\s*([+-]?\d+)$/;

export function parseFraction(str: string | undefined): Rational | null {
  if (!str) return null;
  const s = str.trim();
  if (!s) return null;

  if (INT_RE.test(s)) {
    return frac(Number.parseInt(s, 10), 1);
  }
  const m = FRAC_RE.exec(s);
  if (!m) return null;

  const num = Number.parseInt(m[1], 10);
  const den = Number.parseInt(m[2], 10);
  if (den === 0) return null;
  return frac(num, den);
}

export function addFrac(a: Rational, b: Rational): Rational {
  const g = gcd(a.den, b.den);
  return frac(a.num * (b.den / g) + b.num * (a.den / g), (a.den / g) * b.den);
}

export function subFrac(a: Rational, b: Rational): Rational {
  const g = gcd(a.den, b.den);
  return frac(a.num * (b.den / g) - b.num * (a.den / g), (a.den / g) * b.den);
}

export function mulFrac(a: Rational, b: Rational): Rational {
  const g1 = gcd(a.num, b.den);
  const g2 = gcd(b.num, a.den);
  return frac((a.num / g1) * (b.num / g2), (a.den / g2) * (b.den / g1));
}

export function divFrac(a: Rational, b: Rational): Rational {
  if (b.num === 0) {
    throw new RangeError('分数除法除数不能为 0');
  }
  return mulFrac(a, { num: b.den, den: b.num });
}

export function cmpFrac(a: Rational, b: Rational): number {
  const diff = subFrac(a, b).num;
  return diff < 0 ? -1 : diff > 0 ? 1 : 0;
}

export function eqFrac(a: Rational, b: Rational): boolean {
  return cmpFrac(a, b) === 0;
}

export function toNumber(r: Rational): number {
  return r.num / r.den;
}

const DURATION_TYPE_TO_FRAC: Record<string, Rational> = {
  long: frac(4, 1),
  breve: frac(2, 1),
  whole: frac(1, 1),
  half: frac(1, 2),
  quarter: frac(1, 4),
  eighth: frac(1, 8),
  '16th': frac(1, 16),
  '32nd': frac(1, 32),
  '64th': frac(1, 64),
  '128th': frac(1, 128),
};

const DURATION_TYPE_TO_DENOM: Record<string, number> = {
  long: 1,
  breve: 1,
  whole: 1,
  half: 2,
  quarter: 4,
  eighth: 8,
  '16th': 16,
  '32nd': 32,
  '64th': 64,
  '128th': 64,
};

export function durationTypeToDenom(durationType: string): number | null {
  const key = durationType.trim().toLowerCase();
  return DURATION_TYPE_TO_DENOM[key] ?? null;
}

export function durationTypeToFrac(
  durationType: string,
  dots = 0,
): Rational | null {
  const key = durationType.trim().toLowerCase();
  const base = DURATION_TYPE_TO_FRAC[key];
  if (!base) return null;

  const d = Math.max(0, Math.min(4, Math.trunc(dots)));
  if (d === 0) return base;
  return mulFrac(base, frac((1 << (d + 1)) - 1, 1 << d));
}

export interface DecomposedDuration {
  durationDenom: number;
  dots: number;
  duration: Rational;
}

// Ordered descending; prefers clean single-dotted / plain alphaTex durations
// (e.g. 3/4 -> half+dot, 5/4 -> whole + quarter, 7/8 -> half+dot + eighth, 12/8 -> whole+dot).
const DECOMPOSE_CANDIDATES: readonly DecomposedDuration[] = [
  { durationDenom: 1, dots: 1, duration: frac(3, 2) },
  { durationDenom: 1, dots: 0, duration: frac(1, 1) },
  { durationDenom: 2, dots: 1, duration: frac(3, 4) },
  { durationDenom: 2, dots: 0, duration: frac(1, 2) },
  { durationDenom: 4, dots: 1, duration: frac(3, 8) },
  { durationDenom: 4, dots: 0, duration: frac(1, 4) },
  { durationDenom: 8, dots: 1, duration: frac(3, 16) },
  { durationDenom: 8, dots: 0, duration: frac(1, 8) },
  { durationDenom: 16, dots: 1, duration: frac(3, 32) },
  { durationDenom: 16, dots: 0, duration: frac(1, 16) },
  { durationDenom: 32, dots: 1, duration: frac(3, 64) },
  { durationDenom: 32, dots: 0, duration: frac(1, 32) },
  { durationDenom: 64, dots: 0, duration: frac(1, 64) },
];

const MIN_DURATION = frac(1, 64);
const MAX_DECOMPOSE_PARTS = 256;

export function decomposeDuration(target: Rational): DecomposedDuration[] {
  let remaining = frac(target.num, target.den);
  const parts: DecomposedDuration[] = [];

  while (
    cmpFrac(remaining, MIN_DURATION) >= 0 &&
    parts.length < MAX_DECOMPOSE_PARTS
  ) {
    let picked: DecomposedDuration | undefined;
    for (const candidate of DECOMPOSE_CANDIDATES) {
      if (cmpFrac(candidate.duration, remaining) <= 0) {
        picked = candidate;
        break;
      }
    }
    if (!picked) break;
    parts.push({
      durationDenom: picked.durationDenom,
      dots: picked.dots,
      duration: { num: picked.duration.num, den: picked.duration.den },
    });
    remaining = subFrac(remaining, picked.duration);
  }

  return parts;
}
