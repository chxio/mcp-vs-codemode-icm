/**
 * Helix Payments FY2027 Sales Incentive Plan: every constant the plan document states.
 * The plan document is the specification; this file is its single source of truth in code.
 */

export const PLAN_YEAR = 2027;

export const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'] as const;
export type Quarter = (typeof QUARTERS)[number];

/** Share of annual quota assigned to each quarter (seasonality). Sums to 1. */
export const QUOTA_SPLIT: Readonly<Record<Quarter, number>> = { Q1: 0.2, Q2: 0.25, Q3: 0.25, Q4: 0.3 };

/** Target incentive is spread evenly across quarters. */
export const TI_QUARTER_SHARE = 0.25;

export type Role = 'AE' | 'MGR';
export type Measure = 'new_arr' | 'renewal_arr' | 'team_new_arr';

export const WEIGHTS = {
  AE: { new_arr: 0.7, renewal_arr: 0.2, mbo: 0.1 },
  MGR: { team_new_arr: 0.8, mbo: 0.2 },
} as const;

export const PLAN_IDS: Readonly<Record<Role, string>> = { AE: 'PLAN-AE-FY27', MGR: 'PLAN-MGR-FY27' };

/** Manager team quota = 90% of the sum of direct reports' annual New ARR quotas. */
export const MANAGER_QUOTA_FACTOR = 0.9;

/** New-business deals cancelled this many days or fewer after close are clawed back. */
export const CLAWBACK_DAYS = 90;

export const SPIFF = {
  id: 'SPIFF-Q2-FRAUD-SHIELD',
  quarter: 'Q2' as Quarter,
  product: 'Fraud Shield',
  minArr: 20_000,
  amountPerDeal: 500,
  maxDealsPerPayee: 5,
} as const;

/** New ARR curve (AE New ARR and MGR Team New ARR). */
export const NEW_ARR_CURVE = {
  threshold: 0.5,
  accelStart: 1.0,
  accelRate: 1.5,
  superStart: 1.3,
  superRate: 2.0,
  cap: 2.5,
} as const;

/** Renewal curve. */
export const RENEWAL_CURVE = { threshold: 0.8, cap: 1.2 } as const;

export const MBO_CAP = 1.0;
