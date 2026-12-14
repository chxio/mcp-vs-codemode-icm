/**
 * Reference calculation engine for the Helix Payments FY2027 Sales Incentive Plan.
 * Pure functions over a Dataset; no I/O. The benchmark's ground truth comes from here.
 */
import {
  CLAWBACK_DAYS,
  MBO_CAP,
  PLAN_IDS,
  PLAN_YEAR,
  QUARTERS,
  QUOTA_SPLIT,
  SPIFF,
  TI_QUARTER_SHARE,
  WEIGHTS,
  type Measure,
  type Quarter,
} from './config.ts';
import { newArrCurve, renewalCurve } from './curves.ts';
import { round2, sumMoney } from './money.ts';
import { daysBetween, eligibility, quarterOf } from './periods.ts';
import type {
  CreditLine,
  Dataset,
  Deal,
  MeasureResult,
  Payee,
  QuarterResult,
  SpiffAward,
} from './types.ts';

/* ----------------------------------------------------------------------------- crediting */

/** True when a cancelled new-business deal is reversed under the 90-day clawback rule. */
export function isClawedBack(deal: Deal): boolean {
  return (
    deal.type === 'new' &&
    deal.status === 'cancelled' &&
    deal.cancel_date !== null &&
    daysBetween(deal.close_date, deal.cancel_date) <= CLAWBACK_DAYS
  );
}

/** AE credit lines (bookings and clawbacks) for one deal. */
export function dealCredits(deal: Deal): CreditLine[] {
  const closeQ = quarterOf(deal.close_date, PLAN_YEAR);
  if (closeQ === null) return [];
  const measure: Measure = deal.type === 'new' ? 'new_arr' : 'renewal_arr';
  const lines: CreditLine[] = [];
  for (const s of deal.splits) {
    const amount = round2((deal.arr * s.pct) / 100);
    lines.push({ deal_id: deal.id, payee_id: s.payee_id, measure, kind: 'booking', amount, credit_date: deal.close_date, quarter: closeQ });
  }
  if (isClawedBack(deal) && deal.cancel_date) {
    const cancelQ = quarterOf(deal.cancel_date, PLAN_YEAR);
    if (cancelQ !== null) {
      for (const s of deal.splits) {
        const amount = -round2((deal.arr * s.pct) / 100);
        lines.push({ deal_id: deal.id, payee_id: s.payee_id, measure, kind: 'clawback', amount, credit_date: deal.cancel_date, quarter: cancelQ });
      }
    }
  }
  return lines;
}

/**
 * All credit lines in the plan year: AE lines plus manager rollup lines
 * (each AE New ARR line, booking or clawback, rolls up to the AE's manager).
 */
export function allCredits(ds: Dataset): CreditLine[] {
  const byId = indexPayees(ds);
  const lines: CreditLine[] = [];
  for (const deal of ds.deals) {
    for (const line of dealCredits(deal)) {
      lines.push(line);
      if (line.measure !== 'new_arr') continue;
      const ae = byId.get(line.payee_id);
      if (!ae?.manager_id) continue;
      lines.push({
        deal_id: line.deal_id,
        payee_id: ae.manager_id,
        measure: 'team_new_arr',
        kind: line.kind === 'booking' ? 'rollup' : 'rollup_clawback',
        amount: line.amount,
        credit_date: line.credit_date,
        quarter: line.quarter,
        source_payee_id: ae.id,
      });
    }
  }
  return lines;
}

/* ----------------------------------------------------------------------------- quotas & TI */

export function quarterlyQuota(annual: number, payee: Payee, q: Quarter): number {
  return annual * QUOTA_SPLIT[q] * eligibility(payee.hire_date, payee.term_date, q);
}

export function quarterlyComponentTi(payee: Payee, weight: number, q: Quarter): number {
  return payee.annual_ti * weight * TI_QUARTER_SHARE * eligibility(payee.hire_date, payee.term_date, q);
}

interface MeasureDef {
  measure: Measure;
  weight: number;
  annualQuota: (p: Payee) => number;
  curve: (a: number) => number;
}

function measuresFor(p: Payee): MeasureDef[] {
  if (p.role === 'AE') {
    return [
      { measure: 'new_arr', weight: WEIGHTS.AE.new_arr, annualQuota: (x) => x.annual_quota_new_arr, curve: newArrCurve },
      { measure: 'renewal_arr', weight: WEIGHTS.AE.renewal_arr, annualQuota: (x) => x.annual_quota_renewal_arr, curve: renewalCurve },
    ];
  }
  return [{ measure: 'team_new_arr', weight: WEIGHTS.MGR.team_new_arr, annualQuota: (x) => x.annual_quota_new_arr, curve: newArrCurve }];
}

function mboWeight(p: Payee): number {
  return p.role === 'AE' ? WEIGHTS.AE.mbo : WEIGHTS.MGR.mbo;
}

/* ----------------------------------------------------------------------------- SPIFF */

export function spiffQualifies(deal: Deal): boolean {
  return (
    deal.type === 'new' &&
    (deal.status === 'closed_won' || deal.status === 'cancelled') &&
    quarterOf(deal.close_date, PLAN_YEAR) === SPIFF.quarter &&
    deal.products.includes(SPIFF.product) &&
    deal.arr >= SPIFF.minArr
  );
}

/** Payee with the largest split; ties go to the first listed. */
export function primaryPayee(deal: Deal): string {
  let best = deal.splits[0];
  if (!best) throw new Error(`Deal ${deal.id} has no splits`);
  for (const s of deal.splits) if (s.pct > best.pct) best = s;
  return best.payee_id;
}

/** SPIFF awards per AE: qualifying deals in close-date order (then id), at most 5 each. */
export function spiffAwards(ds: Dataset): Map<string, SpiffAward[]> {
  const out = new Map<string, SpiffAward[]>();
  const qualifying = ds.deals
    .filter(spiffQualifies)
    .sort((a, b) => a.close_date.localeCompare(b.close_date) || a.id.localeCompare(b.id));
  const roles = indexPayees(ds);
  for (const deal of qualifying) {
    const pid = primaryPayee(deal);
    if (roles.get(pid)?.role !== 'AE') continue;
    const list = out.get(pid) ?? [];
    if (list.length < SPIFF.maxDealsPerPayee) list.push({ deal_id: deal.id, amount: SPIFF.amountPerDeal });
    out.set(pid, list);
  }
  return out;
}

/* ----------------------------------------------------------------------------- calculation */

export interface CalculationResult {
  credits: CreditLine[];
  /** payee_id → results for Q1..Q4 in order */
  byPayee: Map<string, QuarterResult[]>;
}

export function calculate(ds: Dataset): CalculationResult {
  const credits = allCredits(ds);
  const creditTotals = new Map<string, number>(); // key: payee|measure|quarter → sum
  for (const c of credits) {
    const k = `${c.payee_id}|${c.measure}|${c.quarter}`;
    creditTotals.set(k, (creditTotals.get(k) ?? 0) + Math.round(c.amount * 100));
  }
  const creditIn = (pid: string, m: Measure, q: Quarter) => (creditTotals.get(`${pid}|${m}|${q}`) ?? 0) / 100;

  const mboByKey = new Map(ds.mbo_scores.map((s) => [`${s.payee_id}|${s.quarter}`, s.score] as const));
  const spiffs = spiffAwards(ds);
  const byPayee = new Map<string, QuarterResult[]>();

  for (const p of ds.payees) {
    const defs = measuresFor(p);
    const results: QuarterResult[] = [];
    let quotaPaidToDate = 0;
    const ytd = new Map<Measure, { credit: number; quota: number; ti: number }>();

    for (const q of QUARTERS) {
      const elig = eligibility(p.hire_date, p.term_date, q);
      const measures: MeasureResult[] = [];
      for (const d of defs) {
        const prev = ytd.get(d.measure) ?? { credit: 0, quota: 0, ti: 0 };
        const cur = {
          credit: sumMoney([prev.credit, creditIn(p.id, d.measure, q)]),
          quota: prev.quota + quarterlyQuota(d.annualQuota(p), p, q),
          ti: prev.ti + quarterlyComponentTi(p, d.weight, q),
        };
        ytd.set(d.measure, cur);
        const attainment = cur.quota > 0 ? cur.credit / cur.quota : 0;
        const curvePct = d.curve(attainment);
        measures.push({
          measure: d.measure,
          weight: d.weight,
          ytd_credit: cur.credit,
          ytd_quota: round2(cur.quota),
          attainment,
          ytd_component_ti: round2(cur.ti),
          curve_pct: curvePct,
          ytd_earned: round2(curvePct * cur.ti),
        });
      }
      const quotaYtdEarned = sumMoney(measures.map((m) => m.ytd_earned));
      const quotaPayout = round2(Math.max(0, quotaYtdEarned - quotaPaidToDate));
      const paidPrior = quotaPaidToDate;
      quotaPaidToDate = sumMoney([quotaPaidToDate, quotaPayout]);

      const mboTi = quarterlyComponentTi(p, mboWeight(p), q);
      const rawScore = elig > 0 ? (mboByKey.get(`${p.id}|${q}`) ?? 0) : 0;
      const score = Math.min(Math.max(rawScore, 0), MBO_CAP);
      const mboPayout = round2(score * mboTi);

      const awards = q === SPIFF.quarter ? (spiffs.get(p.id) ?? []) : [];
      const spiffPayout = sumMoney(awards.map((a) => a.amount));

      results.push({
        payee_id: p.id,
        plan_id: PLAN_IDS[p.role],
        quarter: q,
        eligibility: elig,
        measures,
        quota_ytd_earned: quotaYtdEarned,
        quota_paid_prior: paidPrior,
        quota_payout: quotaPayout,
        mbo: { score, component_ti: round2(mboTi), payout: mboPayout },
        spiff: { awards, payout: spiffPayout },
        total_payout: sumMoney([quotaPayout, mboPayout, spiffPayout]),
      });
    }
    byPayee.set(p.id, results);
  }
  return { credits, byPayee };
}

export function resultFor(calc: CalculationResult, payeeId: string, q: Quarter): QuarterResult {
  const r = calc.byPayee.get(payeeId)?.[QUARTERS.indexOf(q)];
  if (!r) throw new Error(`No result for ${payeeId} ${q}`);
  return r;
}

/* ----------------------------------------------------------------------------- helpers */

const payeeIndexCache = new WeakMap<Dataset, Map<string, Payee>>();
export function indexPayees(ds: Dataset): Map<string, Payee> {
  let m = payeeIndexCache.get(ds);
  if (!m) {
    m = new Map(ds.payees.map((p) => [p.id, p] as const));
    payeeIndexCache.set(ds, m);
  }
  return m;
}
