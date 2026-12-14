/**
 * Core endpoints: the FY2027 incentive domain. Both MCP modes call exactly these handlers.
 */
import {
  CLAWBACK_DAYS,
  MANAGER_QUOTA_FACTOR,
  NEW_ARR_CURVE,
  PLAN_IDS,
  QUARTERS,
  QUOTA_SPLIT,
  RENEWAL_CURVE,
  SPIFF,
  WEIGHTS,
  type Quarter,
} from '../plan/config.ts';
import { quarterlyQuota, resultFor } from '../plan/engine.ts';
import { round2 } from '../plan/money.ts';
import { eligibility, quarterBounds } from '../plan/periods.ts';
import type { Deal, Payee, QuarterResult } from '../plan/types.ts';
import { ApiError, type ApiContext, type Endpoint, type JsonSchema, type Page } from './types.ts';

const quarter: JsonSchema = { type: 'string', enum: QUARTERS, description: 'FY2027 quarter.' };
const region: JsonSchema = { type: 'string', enum: ['NA', 'EMEA', 'APAC', 'LATAM'], description: 'Sales region.' };
const payeeId: JsonSchema = { type: 'string', description: 'Payee id, e.g. "P-1101".' };
const page: JsonSchema = { type: 'integer', minimum: 1, default: 1, description: 'Page number, starting at 1.' };
const pageSize = (def: number, max: number): JsonSchema => ({
  type: 'integer',
  minimum: 1,
  maximum: max,
  default: def,
  description: `Items per page (max ${max}).`,
});
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

export function paginate<T>(items: readonly T[], args: Record<string, unknown>): Page<T> {
  const p = Number(args.page ?? 1);
  const size = Number(args.page_size ?? 25);
  const start = (p - 1) * size;
  return { data: items.slice(start, start + size), page: p, page_size: size, total: items.length, has_more: start + size < items.length };
}

function getPayee(ctx: ApiContext, id: unknown): Payee {
  const p = ctx.payees.get(String(id));
  if (!p) throw new ApiError(404, 'not_found', `No payee with id "${String(id)}"`);
  return p;
}

function payeeStatus(p: Payee): 'active' | 'terminated' {
  return p.term_date ? 'terminated' : 'active';
}

function payeeView(p: Payee) {
  return { ...p, status: payeeStatus(p) };
}

function calcView(r: QuarterResult) {
  return {
    payee_id: r.payee_id,
    plan_id: r.plan_id,
    quarter: r.quarter,
    eligibility: round2(r.eligibility * 10_000) / 10_000,
    measures: r.measures.map((m) => ({
      measure: m.measure,
      weight: m.weight,
      ytd_credit: m.ytd_credit,
      ytd_quota: m.ytd_quota,
      attainment_pct: round2(m.attainment * 100),
      ytd_component_ti: m.ytd_component_ti,
      payout_curve_pct: round2(m.curve_pct * 100),
      ytd_earned: m.ytd_earned,
    })),
    quota_measures: { ytd_earned: r.quota_ytd_earned, paid_in_prior_quarters: r.quota_paid_prior, payout: r.quota_payout },
    mbo: r.mbo,
    spiff: r.spiff,
    total_payout: r.total_payout,
    currency: 'USD',
  };
}

export const CORE_ENDPOINTS: Endpoint[] = [
  {
    name: 'payees.list',
    group: 'payees',
    summary: 'List payees (sales reps and managers) on FY2027 incentive plans, with optional filters. Paginated.',
    params: obj({
      role: { type: 'string', enum: ['AE', 'MGR'], description: 'AE = Account Executive, MGR = Sales Manager.' },
      region,
      manager_id: { type: 'string', description: 'Only direct reports of this manager.' },
      status: { type: 'string', enum: ['active', 'terminated'], description: 'Employment status today.' },
      page,
      page_size: pageSize(25, 100),
    }),
    returns: 'Page<Payee>',
    core: true,
    handler: (a, ctx) => {
      const rows = ctx.ds.payees
        .filter((p) => (a.role ? p.role === a.role : true))
        .filter((p) => (a.region ? p.region === a.region : true))
        .filter((p) => (a.manager_id ? p.manager_id === a.manager_id : true))
        .filter((p) => (a.status ? payeeStatus(p) === a.status : true))
        .map(payeeView);
      return paginate(rows, a);
    },
  },
  {
    name: 'payees.get',
    group: 'payees',
    summary: 'Get one payee by id: role, region, manager, hire/termination dates, plan, annual target incentive and quotas.',
    params: obj({ payee_id: payeeId }, ['payee_id']),
    returns: 'Payee',
    core: true,
    handler: (a, ctx) => payeeView(getPayee(ctx, a.payee_id)),
  },
  {
    name: 'payees.search',
    group: 'payees',
    summary: 'Find payees whose name contains the query (case-insensitive). Returns id, name, role, region.',
    params: obj({ query: { type: 'string', description: 'Part of a name, e.g. "Priya".' } }, ['query']),
    returns: 'PayeeSummary[]',
    core: true,
    handler: (a, ctx) => {
      const q = String(a.query).toLowerCase();
      return ctx.ds.payees
        .filter((p) => p.name.toLowerCase().includes(q))
        .map((p) => ({ id: p.id, name: p.name, role: p.role, region: p.region }));
    },
  },
  {
    name: 'teams.get',
    group: 'teams',
    summary: "Get a sales manager's team: the manager and their direct reports.",
    params: obj({ manager_id: { type: 'string', description: 'Manager payee id.' } }, ['manager_id']),
    returns: '{ manager: Payee; direct_reports: PayeeSummary[] }',
    core: true,
    handler: (a, ctx) => {
      const m = getPayee(ctx, a.manager_id);
      if (m.role !== 'MGR') throw new ApiError(400, 'not_a_manager', `${m.id} is not a manager`);
      const directs = ctx.ds.payees
        .filter((p) => p.manager_id === m.id)
        .map((p) => ({ id: p.id, name: p.name, role: p.role, region: p.region, hire_date: p.hire_date, term_date: p.term_date }));
      return { manager: payeeView(m), direct_reports: directs };
    },
  },
  {
    name: 'plans.list',
    group: 'plans',
    summary: 'List FY2027 incentive plans.',
    params: obj({}),
    returns: 'PlanSummary[]',
    core: true,
    handler: () => [
      { plan_id: PLAN_IDS.AE, name: 'FY2027 Account Executive Plan', role: 'AE', measures: ['new_arr', 'renewal_arr', 'mbo'] },
      { plan_id: PLAN_IDS.MGR, name: 'FY2027 Sales Manager Plan', role: 'MGR', measures: ['team_new_arr', 'mbo'] },
    ],
  },
  {
    name: 'plans.get',
    group: 'plans',
    summary: 'Get the full rules of an FY2027 plan: measure weights, quota seasonality, payout curves, clawback and SPIFF rules.',
    params: obj({ plan_id: { type: 'string', enum: [PLAN_IDS.AE, PLAN_IDS.MGR] } }, ['plan_id']),
    returns: 'PlanRules',
    core: true,
    handler: (a) => {
      const isAe = a.plan_id === PLAN_IDS.AE;
      return {
        plan_id: a.plan_id,
        plan_year: 2027,
        currency: 'USD',
        weights: isAe ? WEIGHTS.AE : WEIGHTS.MGR,
        quota_split: QUOTA_SPLIT,
        ti_split: { Q1: 0.25, Q2: 0.25, Q3: 0.25, Q4: 0.25 },
        calculation: 'Cumulative YTD per quota measure; quarterly payout = max(0, YTD earned − paid on quota measures in prior quarters) + MBO + SPIFF.',
        curves: {
          new_arr: { ...NEW_ARR_CURVE, description: '0 below 50%; =attainment to 100%; 1.5x slope 100–130%; 2.0x slope above 130%; capped at 250% of component TI.' },
          ...(isAe ? { renewal_arr: { ...RENEWAL_CURVE, description: '0 below 80%; =attainment above; capped at 120%.' } } : {}),
        },
        crediting: {
          credit_on: 'close_date of closed-won deals; first-year ARR only',
          splits: 'credit = ARR × split pct, rounded to the cent',
          manager_rollup: isAe ? undefined : 'Team New ARR = sum of direct reports\' New ARR credits (incl. clawbacks)',
          clawback: `new deals cancelled ≤ ${CLAWBACK_DAYS} days after close are reversed in the quarter of cancellation`,
        },
        manager_quota_factor: isAe ? undefined : MANAGER_QUOTA_FACTOR,
        proration: 'quota and TI × (active days in quarter ÷ days in quarter)',
        spiff: isAe ? SPIFF : undefined,
      };
    },
  },
  {
    name: 'quotas.get',
    group: 'quotas',
    summary: 'Get a payee\'s FY2027 quotas: annual and per quarter, after seasonality and proration.',
    params: obj({ payee_id: payeeId }, ['payee_id']),
    returns: 'QuotaSchedule',
    core: true,
    handler: (a, ctx) => {
      const p = getPayee(ctx, a.payee_id);
      return {
        payee_id: p.id,
        annual: { new_arr: p.annual_quota_new_arr, renewal_arr: p.annual_quota_renewal_arr },
        quarterly: QUARTERS.map((q) => ({
          quarter: q,
          eligibility: round2(eligibility(p.hire_date, p.term_date, q) * 10_000) / 10_000,
          new_arr: round2(quarterlyQuota(p.annual_quota_new_arr, p, q)),
          renewal_arr: round2(quarterlyQuota(p.annual_quota_renewal_arr, p, q)),
        })),
        measure_for_new_arr: p.role === 'MGR' ? 'team_new_arr' : 'new_arr',
      };
    },
  },
  {
    name: 'deals.list',
    group: 'deals',
    summary: 'List closed deals (bookings) in FY2027, sorted by close date, with optional filters. Paginated, max 50 per page.',
    params: obj({
      quarter: { ...quarter, description: 'Quarter of the close date.' },
      type: { type: 'string', enum: ['new', 'renewal'] },
      status: { type: 'string', enum: ['closed_won', 'cancelled'], description: 'cancelled = won, then cancelled by the customer.' },
      payee_id: { type: 'string', description: 'Only deals where this payee has a split.' },
      region,
      page,
      page_size: pageSize(25, 50),
    }),
    returns: 'Page<Deal>',
    core: true,
    handler: (a, ctx) => {
      const bounds = a.quarter ? quarterBounds(a.quarter as Quarter) : null;
      const rows = ctx.ds.deals.filter(
        (d) =>
          (!bounds || (d.close_date >= bounds.start && d.close_date <= bounds.end)) &&
          (!a.type || d.type === a.type) &&
          (!a.status || d.status === a.status) &&
          (!a.region || d.region === a.region) &&
          (!a.payee_id || d.splits.some((s) => s.payee_id === a.payee_id)),
      );
      return paginate(rows, a);
    },
  },
  {
    name: 'deals.get',
    group: 'deals',
    summary: 'Get one deal by id.',
    params: obj({ deal_id: { type: 'string', description: 'Deal id, e.g. "D-27-00042".' } }, ['deal_id']),
    returns: 'Deal',
    core: true,
    handler: (a, ctx) => {
      const d = ctx.ds.deals.find((x) => x.id === a.deal_id);
      if (!d) throw new ApiError(404, 'not_found', `No deal with id "${String(a.deal_id)}"`);
      return d;
    },
  },
  {
    name: 'deals.search',
    group: 'deals',
    summary: 'Find deals by customer name (case-insensitive substring). Returns up to 50 matches.',
    params: obj({ customer_query: { type: 'string' } }, ['customer_query']),
    returns: 'Deal[]',
    core: true,
    handler: (a, ctx) => {
      const q = String(a.customer_query).toLowerCase();
      return ctx.ds.deals.filter((d) => d.customer.name.toLowerCase().includes(q)).slice(0, 50);
    },
  },
  {
    name: 'credits.list',
    group: 'credits',
    summary:
      'List a payee\'s FY2027 credit lines (bookings, clawbacks, manager rollups) as calculated by the plan. Paginated, max 200 per page.',
    params: obj(
      {
        payee_id: payeeId,
        quarter: { ...quarter, description: 'Quarter the credit lands in (clawbacks land in the quarter of cancellation).' },
        measure: { type: 'string', enum: ['new_arr', 'renewal_arr', 'team_new_arr'] },
        page,
        page_size: pageSize(100, 200),
      },
      ['payee_id'],
    ),
    returns: 'Page<CreditLine>',
    core: true,
    handler: (a, ctx) => {
      getPayee(ctx, a.payee_id);
      const rows = ctx.calc.credits.filter(
        (c) => c.payee_id === a.payee_id && (!a.quarter || c.quarter === a.quarter) && (!a.measure || c.measure === a.measure),
      );
      return paginate(rows, a);
    },
  },
  {
    name: 'mbo.get',
    group: 'mbo',
    summary: "Get a payee's MBO score for a quarter (0 to 1).",
    params: obj({ payee_id: payeeId, quarter }, ['payee_id', 'quarter']),
    returns: 'MboScore',
    core: true,
    handler: (a, ctx) => {
      getPayee(ctx, a.payee_id);
      const s = ctx.ds.mbo_scores.find((m) => m.payee_id === a.payee_id && m.quarter === a.quarter);
      if (!s) throw new ApiError(404, 'not_found', `No MBO score for ${String(a.payee_id)} in ${String(a.quarter)}`);
      return s;
    },
  },
  {
    name: 'calculations.get',
    group: 'calculations',
    summary:
      'Get the plan calculation for a payee and quarter: YTD credit, quota, attainment, earnings per measure, MBO, SPIFF and the quarter\'s total payout.',
    params: obj({ payee_id: payeeId, quarter }, ['payee_id', 'quarter']),
    returns: 'Calculation',
    core: true,
    handler: (a, ctx) => {
      getPayee(ctx, a.payee_id);
      return calcView(resultFor(ctx.calc, String(a.payee_id), a.quarter as Quarter));
    },
  },
  {
    name: 'calculations.status',
    group: 'calculations',
    summary: 'Get the calculation run status for a quarter.',
    params: obj({ quarter }, ['quarter']),
    returns: '{ quarter: Quarter; status: "paid" | "calculated"; payees: number }',
    core: true,
    handler: (a, ctx) => ({ quarter: a.quarter, status: a.quarter === 'Q4' ? 'calculated' : 'paid', payees: ctx.ds.payees.length }),
  },
  {
    name: 'payouts.list',
    group: 'payouts',
    summary: 'List payouts recorded by payroll for a quarter (what was actually paid). Paginated, max 100 per page.',
    params: obj({ quarter, page, page_size: pageSize(50, 100) }, ['quarter']),
    returns: 'Page<LedgerPayout>',
    core: true,
    handler: (a, ctx) => paginate(ctx.ds.payout_ledger.filter((p) => p.quarter === a.quarter), a),
  },
  {
    name: 'payouts.get',
    group: 'payouts',
    summary: 'Get the payout recorded by payroll for one payee and quarter.',
    params: obj({ payee_id: payeeId, quarter }, ['payee_id', 'quarter']),
    returns: 'LedgerPayout',
    core: true,
    handler: (a, ctx) => {
      const r = ctx.ds.payout_ledger.find((p) => p.payee_id === a.payee_id && p.quarter === a.quarter);
      if (!r) throw new ApiError(404, 'not_found', `No recorded payout for ${String(a.payee_id)} in ${String(a.quarter)}`);
      return r;
    },
  },
  {
    name: 'catalog.products',
    group: 'catalog',
    summary: 'List products that can appear on deals.',
    params: obj({}),
    returns: 'string[]',
    core: true,
    handler: () => ['Payments Core', 'Fraud Shield', 'Payouts API', 'Treasury Insights', 'Card Issuing'],
  },
  {
    name: 'catalog.regions',
    group: 'catalog',
    summary: 'List sales regions.',
    params: obj({}),
    returns: 'string[]',
    core: true,
    handler: () => ['NA', 'EMEA', 'APAC', 'LATAM'],
  },
  {
    name: 'catalog.periods',
    group: 'catalog',
    summary: 'List FY2027 quarters with start and end dates.',
    params: obj({}),
    returns: '{ quarter: Quarter; start: string; end: string; days: number }[]',
    core: true,
    handler: () => QUARTERS.map((q) => quarterBounds(q)),
  },
  {
    name: 'spiffs.list',
    group: 'spiffs',
    summary: 'List FY2027 SPIFF programs and their rules.',
    params: obj({}),
    returns: 'SpiffProgram[]',
    core: true,
    handler: () => [
      {
        ...SPIFF,
        name: 'Q2 Fraud Shield SPIFF',
        eligible_roles: ['AE'],
        rules: 'New-business deal closed in Q2 including Fraud Shield with first-year ARR ≥ 20,000. $500 per deal, max 5 per AE. Paid to the largest split (first listed on tie). Not clawed back.',
      },
    ],
  },
];

/** Shared TypeScript declarations that Code Mode `search` returns alongside signatures. */
export const TYPE_DECLARATIONS: Record<string, string> = {
  Quarter: "type Quarter = 'Q1' | 'Q2' | 'Q3' | 'Q4';",
  Page: 'interface Page<T> { data: T[]; page: number; page_size: number; total: number; has_more: boolean }',
  Payee:
    "interface Payee { id: string; name: string; email: string; role: 'AE' | 'MGR'; title: string; region: 'NA' | 'EMEA' | 'APAC' | 'LATAM'; manager_id: string | null; hire_date: string; term_date: string | null; status: 'active' | 'terminated'; plan_id: string; currency: 'USD'; annual_ti: number; annual_quota_new_arr: number; annual_quota_renewal_arr: number; cost_center: string }",
  PayeeSummary: "interface PayeeSummary { id: string; name: string; role: 'AE' | 'MGR'; region: string; hire_date?: string; term_date?: string | null }",
  PlanSummary: 'interface PlanSummary { plan_id: string; name: string; role: string; measures: string[] }',
  PlanRules: 'interface PlanRules { plan_id: string; weights: Record<string, number>; quota_split: Record<Quarter, number>; curves: Record<string, unknown>; crediting: Record<string, string>; spiff?: unknown; [k: string]: unknown }',
  QuotaSchedule:
    'interface QuotaSchedule { payee_id: string; annual: { new_arr: number; renewal_arr: number }; quarterly: { quarter: Quarter; eligibility: number; new_arr: number; renewal_arr: number }[]; measure_for_new_arr: string }',
  Deal:
    "interface Deal { id: string; opportunity_id: string; customer: { id: string; name: string; segment: string; country: string }; type: 'new' | 'renewal'; status: 'closed_won' | 'cancelled'; close_date: string; cancel_date: string | null; arr: number; term_years: number; products: string[]; splits: { payee_id: string; pct: number }[]; region: string; source: string; created_at: string; updated_at: string }",
  CreditLine:
    "interface CreditLine { deal_id: string; payee_id: string; measure: 'new_arr' | 'renewal_arr' | 'team_new_arr'; kind: 'booking' | 'clawback' | 'rollup' | 'rollup_clawback'; amount: number; credit_date: string; quarter: Quarter; source_payee_id?: string }",
  MboScore: 'interface MboScore { payee_id: string; quarter: Quarter; score: number }',
  Calculation:
    'interface Calculation { payee_id: string; plan_id: string; quarter: Quarter; eligibility: number; measures: { measure: string; weight: number; ytd_credit: number; ytd_quota: number; attainment_pct: number; ytd_component_ti: number; payout_curve_pct: number; ytd_earned: number }[]; quota_measures: { ytd_earned: number; paid_in_prior_quarters: number; payout: number }; mbo: { score: number; component_ti: number; payout: number }; spiff: { awards: { deal_id: string; amount: number }[]; payout: number }; total_payout: number; currency: "USD" }',
  LedgerPayout: 'interface LedgerPayout { payee_id: string; quarter: Quarter; amount: number; paid_on: string; batch_id: string }',
  SpiffProgram: 'interface SpiffProgram { id: string; name: string; quarter: Quarter; product: string; minArr: number; amountPerDeal: number; maxDealsPerPayee: number; rules: string }',
};

export type { Deal };
