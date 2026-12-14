import { PLAN_YEAR, QUARTERS, type Quarter } from './config.ts';

const DAY_MS = 86_400_000;

/** Parse a YYYY-MM-DD date as a UTC day number. Rejects anything else. */
export function dayNumber(iso: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new RangeError(`Not an ISO date: ${iso}`);
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(t)) throw new RangeError(`Invalid date: ${iso}`);
  return Math.round(t / DAY_MS);
}

export function isoFromDayNumber(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return dayNumber(toIso) - dayNumber(fromIso);
}

export interface QuarterBounds {
  quarter: Quarter;
  start: string;
  end: string;
  days: number;
}

const QUARTER_MONTHS: Readonly<Record<Quarter, readonly [string, string]>> = {
  Q1: ['01-01', '03-31'],
  Q2: ['04-01', '06-30'],
  Q3: ['07-01', '09-30'],
  Q4: ['10-01', '12-31'],
};

export function quarterBounds(q: Quarter, year = PLAN_YEAR): QuarterBounds {
  const [s, e] = QUARTER_MONTHS[q];
  const start = `${year}-${s}`;
  const end = `${year}-${e}`;
  return { quarter: q, start, end, days: daysBetween(start, end) + 1 };
}

/** Quarter of a date inside the plan year, or null when the date is outside it. */
export function quarterOf(iso: string, year = PLAN_YEAR): Quarter | null {
  if (!iso.startsWith(`${year}-`)) return null;
  const month = Number(iso.slice(5, 7));
  return QUARTERS[Math.floor((month - 1) / 3)] ?? null;
}

export function quartersThrough(q: Quarter): Quarter[] {
  return QUARTERS.slice(0, QUARTERS.indexOf(q) + 1);
}

/**
 * Eligibility fraction for a quarter: active days / days in quarter.
 * Hire and termination dates both count as active days.
 */
export function eligibility(hireDate: string, termDate: string | null, q: Quarter, year = PLAN_YEAR): number {
  const b = quarterBounds(q, year);
  const from = Math.max(dayNumber(b.start), dayNumber(hireDate));
  const to = Math.min(dayNumber(b.end), termDate ? dayNumber(termDate) : Number.POSITIVE_INFINITY);
  const active = to - from + 1;
  return active <= 0 ? 0 : active / b.days;
}
