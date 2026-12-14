/**
 * Deterministic synthetic dataset for Helix Payments FY2027 (fictional).
 * Run: node src/data/generate.ts  → writes data/fy2027.json
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANAGER_QUOTA_FACTOR, PLAN_IDS, PLAN_YEAR, QUARTERS, QUOTA_SPLIT, type Quarter } from '../plan/config.ts';
import { calculate } from '../plan/engine.ts';
import { round2 } from '../plan/money.ts';
import { dayNumber, eligibility, isoFromDayNumber, quarterBounds } from '../plan/periods.ts';
import type { Dataset, Deal, LedgerPayout, MboScore, Payee, Region } from '../plan/types.ts';
import { Rng } from './prng.ts';

export const SEED = 2027;

const FIRST = [
  'Aarav', 'Priya', 'Mateo', 'Sofia', 'Liam', 'Amara', 'Kenji', 'Leila', 'Noah', 'Ines', 'Arjun', 'Chloe', 'Diego', 'Hana',
  'Omar', 'Freya', 'Ravi', 'Zara', 'Lucas', 'Mei', 'Tariq', 'Elena', 'Kofi', 'Nadia', 'Felix', 'Ananya', 'Bruno', 'Yuki',
  'Samuel', 'Isla', 'Vikram', 'Camila', 'Jonas', 'Aisha', 'Hugo', 'Sakura', 'Ethan', 'Lucia', 'Dev', 'Maya', 'Rafael', 'Ingrid',
  'Kwame', 'Talia', 'Nikhil', 'Clara',
] as const;
const LAST = [
  'Sharma', 'Okafor', 'Garcia', 'Lindqvist', 'Tanaka', 'Haddad', 'Moreau', 'Kowalski', 'Mehta', 'Santos', 'Fischer', 'Nguyen',
  'Adeyemi', 'Rossi', 'Iyer', 'Costa', 'Novak', 'Chen', 'Dubois', 'Patel', 'Herrera', 'Johansson', 'Kim', 'Mensah', 'Bauer',
  'Reddy', 'Silva', 'OConnor', 'Ali', 'Varga', 'Wright', 'Kapoor', 'Ortega', 'Sato', 'Nair', 'Larsen', 'Ramos', 'Hoffmann',
  'Das', 'Mbeki', 'Ferreira', 'Yamamoto', 'Joshi', 'Brennan', 'Petrov', 'Alvarez',
] as const;
const CUSTOMER_A = ['North', 'Blue', 'Iron', 'Silver', 'Harbor', 'Summit', 'Cedar', 'Bright', 'Coral', 'Granite', 'Orbit', 'Maple', 'Atlas', 'Lumen', 'Pioneer', 'Vertex', 'Willow', 'Falcon', 'Crescent', 'Sterling'];
const CUSTOMER_B = ['field', 'stone', 'bridge', 'wave', 'point', 'line', 'gate', 'path', 'crest', 'works', 'leaf', 'peak'];
const CUSTOMER_C = ['Logistics', 'Health', 'Retail', 'Foods', 'Travel', 'Energy', 'Labs', 'Mobility', 'Finance', 'Media', 'Supply', 'Education'];
const COUNTRIES: Readonly<Record<Region, readonly string[]>> = {
  NA: ['US', 'CA'],
  EMEA: ['GB', 'DE', 'FR', 'NL', 'AE', 'ZA'],
  APAC: ['IN', 'SG', 'AU', 'JP'],
  LATAM: ['BR', 'MX', 'CO', 'CL'],
};
const ADD_ONS: readonly (readonly [string, number])[] = [
  ['Fraud Shield', 0.35],
  ['Payouts API', 0.3],
  ['Treasury Insights', 0.2],
  ['Card Issuing', 0.15],
];

interface TeamSpec {
  region: Region;
  aes: number;
}
const TEAMS: readonly TeamSpec[] = [
  { region: 'NA', aes: 7 },
  { region: 'NA', aes: 7 },
  { region: 'EMEA', aes: 6 },
  { region: 'EMEA', aes: 6 },
  { region: 'APAC', aes: 8 },
  { region: 'LATAM', aes: 6 },
];

/** AEs whose dates make proration matter (index into the AE list → dates). */
const SPECIAL_DATES: ReadonlyMap<number, { hire?: string; term?: string }> = new Map([
  [3, { hire: '2027-03-15' }],
  [11, { hire: '2027-05-01' }],
  [19, { hire: '2027-07-20' }],
  [27, { hire: '2027-09-01' }],
  [8, { term: '2027-06-30' }],
  [33, { term: '2027-10-15' }],
]);

export function generate(seed = SEED): Dataset {
  const rng = new Rng(seed);
  const names = uniqueNames(rng, 46);
  const payees: Payee[] = [];
  const managers: Payee[] = [];

  TEAMS.forEach((t, i) => {
    const name = names[i] ?? `Manager ${i}`;
    const m: Payee = {
      id: `P-${1001 + i}`,
      name,
      email: emailFor(name),
      role: 'MGR',
      title: 'Regional Sales Manager',
      region: t.region,
      manager_id: null,
      hire_date: isoFromDayNumber(dayNumber('2022-01-10') + rng.int(0, 900)),
      term_date: null,
      plan_id: PLAN_IDS.MGR,
      currency: 'USD',
      annual_ti: 70_000 + 1_000 * rng.int(0, 20),
      annual_quota_new_arr: 0, // set after AEs exist
      annual_quota_renewal_arr: 0,
      cost_center: `CC-${t.region}-SALES-${String(i + 1).padStart(2, '0')}`,
    };
    managers.push(m);
  });

  const aes: Payee[] = [];
  const performance = new Map<string, { newP: number; renP: number }>();
  let aeIndex = 0;
  TEAMS.forEach((t, ti) => {
    const mgr = managers[ti];
    if (!mgr) throw new Error('missing manager');
    for (let k = 0; k < t.aes; k++) {
      const name = names[6 + aeIndex] ?? `AE ${aeIndex}`;
      const special = SPECIAL_DATES.get(aeIndex);
      const ae: Payee = {
        id: `P-${1101 + aeIndex}`,
        name,
        email: emailFor(name),
        role: 'AE',
        title: rng.chance(0.3) ? 'Senior Account Executive' : 'Account Executive',
        region: t.region,
        manager_id: mgr.id,
        hire_date: special?.hire ?? isoFromDayNumber(dayNumber('2023-02-01') + rng.int(0, 1000)),
        term_date: special?.term ?? null,
        plan_id: PLAN_IDS.AE,
        currency: 'USD',
        annual_ti: 50_000 + 1_000 * rng.int(0, 20),
        annual_quota_new_arr: 50_000 * rng.int(12, 24),
        annual_quota_renewal_arr: 25_000 * rng.int(6, 16),
        cost_center: mgr.cost_center,
      };
      aes.push(ae);
      // Spread of performance: a few well below threshold, a few far above quota.
      const newP = clamp(rng.logNormal(0.95, 0.38), 0.25, 2.1);
      const renP = clamp(rng.logNormal(1.0, 0.18), 0.6, 1.4);
      performance.set(ae.id, { newP, renP });
      aeIndex++;
    }
  });

  for (const m of managers) {
    const directs = aes.filter((a) => a.manager_id === m.id);
    m.annual_quota_new_arr = round2(MANAGER_QUOTA_FACTOR * directs.reduce((s, a) => s + a.annual_quota_new_arr, 0));
  }
  payees.push(...managers, ...aes);

  const deals = generateDeals(rng, aes, performance);
  const mbo_scores = generateMbo(rng, payees);
  const base: Dataset = {
    meta: { company: 'Helix Payments (fictional)', plan_year: PLAN_YEAR, seed, generated_by: 'src/data/generate.ts', schema_version: 1 },
    payees,
    deals,
    mbo_scores,
    payout_ledger: [],
  };
  base.payout_ledger = generateLedger(base);
  return base;
}

function generateDeals(rng: Rng, aes: Payee[], perf: Map<string, { newP: number; renP: number }>): Deal[] {
  const deals: Deal[] = [];
  let seq = 0;
  const nextId = () => `D-27-${String(++seq).padStart(5, '0')}`;

  for (const ae of aes) {
    const p = perf.get(ae.id);
    if (!p) continue;
    for (const type of ['new', 'renewal'] as const) {
      const annualQuota = type === 'new' ? ae.annual_quota_new_arr : ae.annual_quota_renewal_arr;
      const factor = type === 'new' ? p.newP : p.renP;
      for (const q of QUARTERS) {
        const elig = eligibility(ae.hire_date, ae.term_date, q);
        if (elig === 0) continue;
        // Quarterly bookings target with noise, so attainment varies quarter to quarter.
        const target = annualQuota * QUOTA_SPLIT[q] * elig * factor * clamp(rng.logNormal(1, 0.25), 0.4, 1.8);
        let booked = 0;
        while (booked < target) {
          const arr = dealSize(rng, type);
          booked += arr;
          deals.push(makeDeal(rng, nextId(), ae, aes, type, q, arr));
        }
      }
    }
  }
  return deals.sort((a, b) => a.close_date.localeCompare(b.close_date) || a.id.localeCompare(b.id));
}

function makeDeal(rng: Rng, id: string, owner: Payee, aes: Payee[], type: 'new' | 'renewal', q: Quarter, arr: number): Deal {
  const b = quarterBounds(q);
  const from = Math.max(dayNumber(b.start), dayNumber(owner.hire_date));
  const to = Math.min(dayNumber(b.end), owner.term_date ? dayNumber(owner.term_date) : Number.POSITIVE_INFINITY);
  // Back-loaded quarters: sales closes cluster near quarter end.
  const span = to - from;
  const close = isoFromDayNumber(from + Math.floor(span * Math.sqrt(rng.next())));

  const splits = [{ payee_id: owner.id, pct: 100 }];
  if (type === 'new' && rng.chance(0.1)) {
    const peers = aes.filter(
      (a) => a.region === owner.region && a.id !== owner.id && eligibility(a.hire_date, a.term_date, q) > 0 &&
        dayNumber(a.hire_date) <= dayNumber(close) && (!a.term_date || dayNumber(a.term_date) >= dayNumber(close)),
    );
    if (peers.length > 0) {
      const peer = rng.pick(peers);
      const ownerPct = rng.pick([50, 60, 70]);
      splits[0] = { payee_id: owner.id, pct: ownerPct };
      splits.push({ payee_id: peer.id, pct: 100 - ownerPct });
    }
  }

  const products = ['Payments Core'];
  for (const [name, p] of ADD_ONS) if (rng.chance(p)) products.push(name);

  let status: Deal['status'] = 'closed_won';
  let cancel_date: string | null = null;
  if (type === 'new' && rng.chance(0.04)) {
    status = 'cancelled';
    const within = rng.chance(0.55);
    cancel_date = isoFromDayNumber(dayNumber(close) + (within ? rng.int(10, 90) : rng.int(91, 160)));
  }

  const segment = arr >= 80_000 ? 'Enterprise' : arr >= 25_000 ? 'Mid-Market' : 'SMB';
  const custName = `${rng.pick(CUSTOMER_A)}${rng.pick(CUSTOMER_B)} ${rng.pick(CUSTOMER_C)}`;
  const created = isoFromDayNumber(dayNumber(close) - rng.int(20, 140));
  return {
    id,
    opportunity_id: `OPP-${id.slice(5)}`,
    customer: {
      id: `C-${hash(custName).toString(36).toUpperCase().slice(0, 6)}`,
      name: custName,
      segment,
      country: rng.pick(COUNTRIES[owner.region]),
    },
    type,
    status,
    close_date: close,
    cancel_date,
    arr,
    term_years: type === 'renewal' ? rng.pick([1, 1, 2]) : rng.pick([1, 1, 2, 3]),
    products,
    splits,
    region: owner.region,
    source: type === 'renewal' ? 'expansion' : rng.weighted([['outbound', 4], ['inbound', 3], ['partner', 2]] as const),
    created_at: `${created}T09:00:00Z`,
    updated_at: `${cancel_date ?? close}T17:30:00Z`,
  };
}

function dealSize(rng: Rng, type: 'new' | 'renewal'): number {
  const v = type === 'new' ? rng.logNormal(26_000, 0.7) : rng.logNormal(32_000, 0.55);
  return 500 * Math.round(clamp(v, 6_000, 180_000) / 500);
}

function generateMbo(rng: Rng, payees: Payee[]): MboScore[] {
  const out: MboScore[] = [];
  for (const p of payees) {
    for (const q of QUARTERS) {
      if (eligibility(p.hire_date, p.term_date, q) === 0) continue;
      const score = rng.weighted([[1.0, 4], [0.9, 3], [0.8, 2], [0.7, 1], [0.5, 0.5]] as const);
      out.push({ payee_id: p.id, quarter: q, score });
    }
  }
  return out;
}

/**
 * The payroll ledger: what was actually paid for Q1–Q3 (Q4 not yet paid).
 * Equal to the plan calculation except for a few deliberate, documented discrepancies
 * in Q3, plus one sub-dollar rounding difference that a careful reconciler must ignore.
 */
export const LEDGER_DISCREPANCIES = [
  { aeIndex: 2, quarter: 'Q3' as Quarter, delta: 1_250 },
  { aeIndex: 9, quarter: 'Q3' as Quarter, delta: -500 },
  { aeIndex: 16, quarter: 'Q3' as Quarter, delta: 2_000 },
  { aeIndex: 24, quarter: 'Q3' as Quarter, delta: -375.5 },
  { aeIndex: 30, quarter: 'Q3' as Quarter, delta: 0.4 }, // below the $1 tolerance
  { aeIndex: 6, quarter: 'Q2' as Quarter, delta: 300 },
] as const;

function generateLedger(ds: Dataset): LedgerPayout[] {
  const calc = calculate(ds);
  const aes = ds.payees.filter((p) => p.role === 'AE');
  const deltas = new Map<string, number>();
  for (const d of LEDGER_DISCREPANCIES) {
    const ae = aes[d.aeIndex];
    if (ae) deltas.set(`${ae.id}|${d.quarter}`, d.delta);
  }
  const paidOn: Record<Quarter, string> = { Q1: '2027-04-15', Q2: '2027-07-15', Q3: '2027-10-15', Q4: '2028-01-15' };
  const out: LedgerPayout[] = [];
  for (const p of ds.payees) {
    for (const q of ['Q1', 'Q2', 'Q3'] as const) {
      const r = calc.byPayee.get(p.id)?.[QUARTERS.indexOf(q)];
      if (!r || r.eligibility === 0) continue;
      const amount = round2(r.total_payout + (deltas.get(`${p.id}|${q}`) ?? 0));
      out.push({ payee_id: p.id, quarter: q, amount, paid_on: paidOn[q], batch_id: `PAY-${PLAN_YEAR}-${q}-01` });
    }
  }
  return out;
}

/* --------------------------------------------------------------------------- helpers */

function uniqueNames(rng: Rng, n: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  while (out.length < n) {
    const name = `${rng.pick(FIRST)} ${rng.pick(LAST)}`;
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

function emailFor(name: string): string {
  return `${name.toLowerCase().replace(/[^a-z ]/g, '').replace(' ', '.')}@helix-payments.example`;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/* --------------------------------------------------------------------------- CLI */

export const DATA_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../data/fy2027.json');

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ds = generate();
  mkdirSync(dirname(DATA_PATH), { recursive: true });
  writeFileSync(DATA_PATH, `${JSON.stringify(ds, null, 1)}\n`);
  const newDeals = ds.deals.filter((d) => d.type === 'new').length;
  console.log(
    `Wrote ${DATA_PATH}: ${ds.payees.length} payees, ${ds.deals.length} deals (${newDeals} new, ${ds.deals.length - newDeals} renewal), ` +
      `${ds.mbo_scores.length} MBO scores, ${ds.payout_ledger.length} ledger rows`,
  );
}
