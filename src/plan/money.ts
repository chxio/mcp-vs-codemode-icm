/**
 * Round half away from zero to the cent. The epsilon absorbs binary floating-point
 * error such as 1.005 being stored as 1.00499999…, so the plan's "half-up" rule holds.
 */
export function round2(x: number): number {
  if (!Number.isFinite(x)) throw new RangeError(`round2: not a finite number: ${x}`);
  const sign = x < 0 ? -1 : 1;
  const r = (sign * Math.round(Math.abs(x) * 100 + 1e-7)) / 100;
  return r === 0 ? 0 : r; // normalise -0
}

export function sum(xs: readonly number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

/** Sum of cent amounts without floating-point drift (works in integer cents). */
export function sumMoney(xs: readonly number[]): number {
  let cents = 0;
  for (const x of xs) cents += Math.round(x * 100);
  return cents / 100;
}
