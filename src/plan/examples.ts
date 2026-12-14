/**
 * Worked examples for the plan document, computed by the engine from the committed dataset.
 *   npm run examples   → prints markdown tables (copied into docs/incentive-plan.md)
 */
import { loadDataset } from '../data/load.ts';
import { QUARTERS } from './config.ts';
import { calculate, isClawedBack } from './engine.ts';
import { quarterOf } from './periods.ts';
import type { Deal } from './types.ts';

const crossQuarter = (d: Deal) => isClawedBack(d) && d.cancel_date !== null && quarterOf(d.close_date) !== quarterOf(d.cancel_date) && quarterOf(d.cancel_date) !== null && d.arr >= 30_000;
import type { Payee } from './types.ts';

const ds = loadDataset();
const calc = calculate(ds);
const usd = (x: number) => `$${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function table(p: Payee): string {
  const rows = calc.byPayee.get(p.id) ?? [];
  const head = '| Quarter | Eligibility | YTD credit | YTD quota | Attainment | Curve | YTD earned | Paid before | Quota payout | MBO | SPIFF | Total payout |';
  const sep = '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |';
  const body = rows.map((r) => {
    const m = r.measures[0];
    if (!m) return '';
    return `| ${r.quarter} | ${pct(r.eligibility)} | ${usd(m.ytd_credit)} | ${usd(m.ytd_quota)} | ${pct(m.attainment)} | ${pct(m.curve_pct)} | ${usd(r.quota_ytd_earned)} | ${usd(r.quota_paid_prior)} | ${usd(r.quota_payout)} | ${usd(r.mbo.payout)} | ${usd(r.spiff.payout)} | ${usd(r.total_payout)} |`;
  });
  return [head, sep, ...body].join('\n');
}

function pick(): { label: string; p: Payee; note: string }[] {
  const aes = ds.payees.filter((p) => p.role === 'AE');
  const steady = aes.find((p) => p.id === 'P-1101') ?? aes[0];
  const hire = aes.find((p) => p.hire_date === '2027-03-15');
  const clawed = aes.find((p) => ds.deals.some((d) => crossQuarter(d) && d.splits.some((s) => s.payee_id === p.id)));
  const mgr = ds.payees.find((p) => p.role === 'MGR');
  const out = [];
  if (steady) out.push({ label: 'High performer with accelerators and SPIFF', p: steady, note: 'New ARR is the first measure shown; Renewal ARR earnings are included in YTD earned.' });
  if (hire) out.push({ label: 'Mid-quarter hire (proration)', p: hire, note: `Hired ${hire.hire_date}: Q1 quota and TI are scaled by the eligibility fraction.` });
  if (clawed) {
    const d = ds.deals.find((x) => crossQuarter(x) && x.splits.some((s) => s.payee_id === clawed.id));
    out.push({ label: 'Clawback', p: clawed, note: d ? `Deal ${d.id} (${usd(d.arr)}) closed ${d.close_date} and was cancelled ${d.cancel_date}; the reversal lands in the quarter of cancellation.` : '' });
  }
  if (mgr) out.push({ label: 'Sales manager (team rollup)', p: mgr, note: `Team New ARR quota = 90% of directs' quotas = ${usd(mgr.annual_quota_new_arr)}.` });
  return out;
}

const parts = pick().map(({ label, p, note }) => `### ${label}: ${p.name} (${p.id}, ${p.role}, ${p.region})\n\nAnnual TI ${usd(p.annual_ti)}, New ARR quota ${usd(p.annual_quota_new_arr)}${p.role === 'AE' ? `, Renewal quota ${usd(p.annual_quota_renewal_arr)}` : ''}. ${note}\n\n${table(p)}\n`);
console.log(parts.join('\n'));
void QUARTERS;
