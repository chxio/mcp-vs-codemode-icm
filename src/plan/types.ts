import type { Measure, Quarter, Role } from './config.ts';

export type Region = 'NA' | 'EMEA' | 'APAC' | 'LATAM';

export interface Payee {
  id: string;
  name: string;
  email: string;
  role: Role;
  title: string;
  region: Region;
  manager_id: string | null;
  hire_date: string;
  term_date: string | null;
  plan_id: string;
  currency: 'USD';
  annual_ti: number;
  /** AE: own New ARR quota. MGR: Team New ARR quota (90% of directs' sum). */
  annual_quota_new_arr: number;
  /** AE only; 0 for managers. */
  annual_quota_renewal_arr: number;
  cost_center: string;
}

export interface Split {
  payee_id: string;
  pct: number;
}

export interface Deal {
  id: string;
  opportunity_id: string;
  customer: { id: string; name: string; segment: 'SMB' | 'Mid-Market' | 'Enterprise'; country: string };
  type: 'new' | 'renewal';
  status: 'closed_won' | 'cancelled';
  close_date: string;
  cancel_date: string | null;
  /** First-year annual recurring revenue in USD. */
  arr: number;
  term_years: number;
  products: string[];
  splits: Split[];
  region: Region;
  source: 'outbound' | 'inbound' | 'partner' | 'expansion';
  created_at: string;
  updated_at: string;
}

export interface MboScore {
  payee_id: string;
  quarter: Quarter;
  score: number;
}

export interface LedgerPayout {
  payee_id: string;
  quarter: Quarter;
  amount: number;
  paid_on: string;
  batch_id: string;
}

export interface Dataset {
  meta: { company: string; plan_year: number; seed: number; generated_by: string; schema_version: number };
  payees: Payee[];
  deals: Deal[];
  mbo_scores: MboScore[];
  /** What the (fictional) payroll system recorded as paid. Not always equal to the plan calculation. */
  payout_ledger: LedgerPayout[];
}

export interface CreditLine {
  deal_id: string;
  payee_id: string;
  measure: Measure;
  kind: 'booking' | 'clawback' | 'rollup' | 'rollup_clawback';
  amount: number;
  credit_date: string;
  quarter: Quarter;
  /** For manager rollup lines: the AE whose credit rolled up. */
  source_payee_id?: string;
}

export interface MeasureResult {
  measure: Measure;
  weight: number;
  ytd_credit: number;
  ytd_quota: number;
  attainment: number;
  ytd_component_ti: number;
  curve_pct: number;
  ytd_earned: number;
}

export interface SpiffAward {
  deal_id: string;
  amount: number;
}

export interface QuarterResult {
  payee_id: string;
  plan_id: string;
  quarter: Quarter;
  eligibility: number;
  measures: MeasureResult[];
  quota_ytd_earned: number;
  quota_paid_prior: number;
  quota_payout: number;
  mbo: { score: number; component_ti: number; payout: number };
  spiff: { awards: SpiffAward[]; payout: number };
  total_payout: number;
}
