import type { Dataset, Deal, Payee } from '../src/plan/types.ts';

export function payee(over: Partial<Payee> & Pick<Payee, 'id'>): Payee {
  return {
    name: over.id,
    email: `${over.id}@example.test`,
    role: 'AE',
    title: 'Account Executive',
    region: 'NA',
    manager_id: null,
    hire_date: '2025-01-01',
    term_date: null,
    plan_id: 'PLAN-AE-FY27',
    currency: 'USD',
    annual_ti: 60_000,
    annual_quota_new_arr: 1_000_000,
    annual_quota_renewal_arr: 200_000,
    cost_center: 'CC-TEST',
    ...over,
  };
}

let n = 0;
export function deal(over: Partial<Deal> & Pick<Deal, 'close_date' | 'arr' | 'splits'>): Deal {
  n++;
  return {
    id: over.id ?? `D-T-${n}`,
    opportunity_id: `OPP-T-${n}`,
    customer: { id: 'C-T', name: 'Test Co', segment: 'SMB', country: 'US' },
    type: 'new',
    status: 'closed_won',
    cancel_date: null,
    term_years: 1,
    products: ['Payments Core'],
    region: 'NA',
    source: 'inbound',
    created_at: '2027-01-01T00:00:00Z',
    updated_at: '2027-01-01T00:00:00Z',
    ...over,
  };
}

export function dataset(parts: Partial<Dataset>): Dataset {
  return {
    meta: { company: 'Test', plan_year: 2027, seed: 0, generated_by: 'test', schema_version: 1 },
    payees: [],
    deals: [],
    mbo_scores: [],
    payout_ledger: [],
    ...parts,
  };
}
