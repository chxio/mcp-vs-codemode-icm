import { NEW_ARR_CURVE as N, RENEWAL_CURVE as R } from './config.ts';

/**
 * New ARR payout curve: earnings as a fraction of component TI for attainment `a`.
 *   a < 50%          → 0
 *   50% ≤ a ≤ 100%   → a
 *   100% < a ≤ 130%  → 1.00 + 1.5 × (a − 1.00)
 *   a > 130%         → 1.45 + 2.0 × (a − 1.30)
 *   capped at 250% (reached at a = 182.5%)
 */
export function newArrCurve(a: number): number {
  if (!Number.isFinite(a) || a < N.threshold) return 0;
  let e: number;
  if (a <= N.accelStart) e = a;
  else if (a <= N.superStart) e = 1 + N.accelRate * (a - N.accelStart);
  else e = 1 + N.accelRate * (N.superStart - N.accelStart) + N.superRate * (a - N.superStart);
  return Math.min(e, N.cap);
}

/** Renewal curve: 0 below 80%, linear 1:1 from 80%, capped at 120%. */
export function renewalCurve(a: number): number {
  if (!Number.isFinite(a) || a < R.threshold) return 0;
  return Math.min(a, R.cap);
}
