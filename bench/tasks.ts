/**
 * Benchmark tasks. Each has a prompt (identical for every mode), an answer computed by the
 * reference engine (the oracle), and a grader. Prompts never mention the mode or how to
 * use the tools.
 */
import { QUARTERS } from '../src/plan/config.ts';
import { calculate, resultFor, spiffQualifies, spiffAwards, type CalculationResult } from '../src/plan/engine.ts';
import { round2, sumMoney } from '../src/plan/money.ts';
import type { Dataset, Payee } from '../src/plan/types.ts';

export type Answer = Record<string, unknown>;

export interface Task {
  id: string;
  title: string;
  shape: string;
  prompt: (ds: Dataset) => string;
  oracle: (ds: Dataset, calc: CalculationResult) => Answer;
  grade: (got: Answer, want: Answer) => { correct: boolean; detail: string };
  maxTurns: number;
}

const PREAMBLE =
  'You are connected to the Helix Payments incentive compensation (ICM) API through the MCP server "icm". ' +
  'Helix Payments is a fictional company; its FY2027 plan year is calendar 2027. Use the API to answer; do not guess or estimate. ';

const answerFormat = (keys: string) =>
  `\n\nWhen you are done, reply with only a JSON object in a \`\`\`json code block with exactly these keys: ${keys}.`;

const money = (a: unknown, b: unknown, tol = 1) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;

/** T2 uses a payee chosen deterministically from the data, so prompts stay valid if data is regenerated. */
function chainPayee(ds: Dataset): Payee {
  const aes = ds.payees.filter((p) => p.role === 'AE' && !p.term_date && p.hire_date < '2027-01-01');
  const p = aes[Math.floor(aes.length * 0.6)];
  if (!p) throw new Error('no payee for T2');
  return p;
}

function lookupPayee(ds: Dataset): Payee {
  const p = ds.payees.filter((x) => x.role === 'AE').at(26);
  if (!p) throw new Error('no payee for T1');
  return p;
}

export const TASKS: Task[] = [
  {
    id: 'T0',
    title: 'Context overhead (no tool use)',
    shape: 'baseline',
    maxTurns: 2,
    prompt: () => 'Reply with exactly the word OK and nothing else. Do not call any tools.',
    oracle: () => ({ reply: 'OK' }),
    grade: (got) => ({ correct: /\bOK\b/i.test(String(got.reply)), detail: 'overhead probe' }),
  },
  {
    id: 'T1',
    title: 'Single lookup',
    shape: '1 call',
    maxTurns: 12,
    prompt: (ds) => `${PREAMBLE}Which sales region is payee ${lookupPayee(ds).id} in, and what is the full name of their manager?${answerFormat('"region", "manager_name"')}`,
    oracle: (ds) => {
      const p = lookupPayee(ds);
      const m = ds.payees.find((x) => x.id === p.manager_id);
      return { region: p.region, manager_name: m?.name ?? null };
    },
    grade: (got, want) => {
      const ok = got.region === want.region && String(got.manager_name).trim().toLowerCase() === String(want.manager_name).toLowerCase();
      return { correct: ok, detail: ok ? 'match' : `want ${JSON.stringify(want)}` };
    },
  },
  {
    id: 'T2',
    title: 'Multi-step chain',
    shape: 'name → id → calculation',
    maxTurns: 15,
    prompt: (ds) =>
      `${PREAMBLE}For the account executive named ${chainPayee(ds).name}: what was their total Q2 payout under the plan calculation, ` +
      `and their year-to-date New ARR attainment at the end of Q2 (as a percentage, 1 decimal place)?` +
      answerFormat('"payee_id", "q2_total_payout", "q2_ytd_new_arr_attainment_pct"'),
    oracle: (ds, calc) => {
      const p = chainPayee(ds);
      const r = resultFor(calc, p.id, 'Q2');
      const m = r.measures.find((x) => x.measure === 'new_arr');
      return { payee_id: p.id, q2_total_payout: r.total_payout, q2_ytd_new_arr_attainment_pct: Math.round((m?.attainment ?? 0) * 1000) / 10 };
    },
    grade: (got, want) => {
      const ok =
        got.payee_id === want.payee_id &&
        money(got.q2_total_payout, want.q2_total_payout, 0.01) &&
        money(got.q2_ytd_new_arr_attainment_pct, want.q2_ytd_new_arr_attainment_pct, 0.051);
      return { correct: ok, detail: ok ? 'match' : `want ${JSON.stringify(want)}` };
    },
  },
  {
    id: 'T3',
    title: 'Large aggregation',
    shape: 'all Q3 credits → group by region',
    maxTurns: 60,
    prompt: () =>
      `${PREAMBLE}What was the total credited New ARR in Q3 by region? Count account executives' New ARR credits only ` +
      `(not manager rollups, not renewals), after clawbacks: a clawback reduces credit in the quarter the deal was cancelled. ` +
      `Round each total to the cent.${answerFormat('"NA", "EMEA", "APAC", "LATAM" (numbers, USD)')}`,
    oracle: (ds, calc) => {
      const region = new Map(ds.payees.map((p) => [p.id, p.region] as const));
      const totals: Record<string, number[]> = { NA: [], EMEA: [], APAC: [], LATAM: [] };
      for (const c of calc.credits) {
        if (c.measure === 'new_arr' && c.quarter === 'Q3') totals[region.get(c.payee_id) ?? '']?.push(c.amount);
      }
      return Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, sumMoney(v)]));
    },
    grade: (got, want) => {
      const bad = Object.keys(want).filter((k) => !money(got[k], want[k], 1));
      return { correct: bad.length === 0, detail: bad.length ? `wrong: ${bad.map((k) => `${k} want ${String(want[k])} got ${String(got[k])}`).join('; ')}` : 'match' };
    },
  },
  {
    id: 'T4',
    title: 'Fan-out across payees',
    shape: '40 payees × calculation',
    maxTurns: 60,
    prompt: () =>
      `${PREAMBLE}Which account executives had year-to-date New ARR attainment below 75% at the end of Q2? ` +
      `Exclude anyone who was not on the plan (eligibility 0) in both Q1 and Q2. Sort the ids ascending.` +
      answerFormat('"payee_ids" (array of payee ids)'),
    oracle: (ds, calc) => {
      const ids = ds.payees
        .filter((p) => p.role === 'AE')
        .filter((p) => QUARTERS.slice(0, 2).some((q) => resultFor(calc, p.id, q).eligibility > 0))
        .filter((p) => (resultFor(calc, p.id, 'Q2').measures.find((m) => m.measure === 'new_arr')?.attainment ?? 0) < 0.75)
        .map((p) => p.id)
        .sort();
      return { payee_ids: ids };
    },
    grade: (got, want) => {
      const g = Array.isArray(got.payee_ids) ? [...(got.payee_ids as string[])].sort() : [];
      const w = want.payee_ids as string[];
      const ok = g.length === w.length && g.every((x, i) => x === w[i]);
      return { correct: ok, detail: ok ? 'match' : `want ${w.join(',')} got ${g.join(',')}` };
    },
  },
  {
    id: 'T5',
    title: 'Reconciliation',
    shape: 'ledger vs calculation for every payee',
    maxTurns: 80,
    prompt: () =>
      `${PREAMBLE}Reconcile Q3: compare the payout payroll recorded for each payee with the plan calculation's total Q3 payout. ` +
      `List every payee where they differ by more than $1.00, with difference = recorded − calculated. Sort by payee id.` +
      answerFormat('"discrepancies" (array of {"payee_id", "recorded", "calculated", "difference"})'),
    oracle: (ds, calc) => {
      const out = ds.payout_ledger
        .filter((l) => l.quarter === 'Q3')
        .map((l) => {
          const calculated = resultFor(calc, l.payee_id, 'Q3').total_payout;
          return { payee_id: l.payee_id, recorded: l.amount, calculated, difference: round2(l.amount - calculated) };
        })
        .filter((x) => Math.abs(x.difference) > 1)
        .sort((a, b) => a.payee_id.localeCompare(b.payee_id));
      return { discrepancies: out };
    },
    grade: (got, want) => {
      const g = Array.isArray(got.discrepancies) ? (got.discrepancies as Answer[]) : [];
      const w = want.discrepancies as Answer[];
      const byId = new Map(g.map((x) => [x.payee_id, x] as const));
      const ok = g.length === w.length && w.every((x) => money(byId.get(x.payee_id)?.difference, x.difference, 0.01));
      return { correct: ok, detail: ok ? 'match' : `want ${w.map((x) => `${String(x.payee_id)}:${String(x.difference)}`).join(',')} got ${g.map((x) => `${String(x.payee_id)}:${String(x.difference)}`).join(',')}` };
    },
  },
  {
    id: 'T6',
    title: 'Paginated scan with plan rules',
    shape: 'scan Q2 deals → apply SPIFF rules',
    maxTurns: 60,
    prompt: () =>
      `${PREAMBLE}For the Q2 Fraud Shield SPIFF: how many deals qualified under the SPIFF rules (before the per-AE cap), ` +
      `and what is the total SPIFF paid across all AEs after the cap?` +
      answerFormat('"qualifying_deals" (integer), "total_spiff_paid" (number, USD)'),
    oracle: (ds) => {
      const qualifying = ds.deals.filter(spiffQualifies).length;
      let paid = 0;
      for (const awards of spiffAwards(ds).values()) paid += awards.reduce((s, a) => s + a.amount, 0);
      return { qualifying_deals: qualifying, total_spiff_paid: paid };
    },
    grade: (got, want) => {
      const ok = got.qualifying_deals === want.qualifying_deals && money(got.total_spiff_paid, want.total_spiff_paid, 0.01);
      return { correct: ok, detail: ok ? 'match' : `want ${JSON.stringify(want)}` };
    },
  },
];

export function taskById(id: string): Task {
  const t = TASKS.find((x) => x.id === id);
  if (!t) throw new Error(`Unknown task ${id}; known: ${TASKS.map((x) => x.id).join(', ')}`);
  return t;
}

/** Extract the final JSON object from a model reply (last ```json block, else last {...}). */
export function extractAnswer(text: string): Answer | null {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1] ?? '');
  const candidates = blocks.length ? blocks.reverse() : [text.slice(text.lastIndexOf('{', text.lastIndexOf('}')))];
  for (const c of candidates) {
    try {
      const v = JSON.parse(c.trim()) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Answer;
    } catch {
      /* try next */
    }
  }
  // Fall back: outermost braces.
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1)) as Answer;
    } catch {
      return null;
    }
  }
  return null;
}

export function oracleAnswers(ds: Dataset): Record<string, Answer> {
  const calc = calculate(ds);
  return Object.fromEntries(TASKS.map((t) => [t.id, t.oracle(ds, calc)]));
}
