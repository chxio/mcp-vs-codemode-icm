/**
 * Summarise results/runs.jsonl into results/summary.md, results/summary.json and SVG charts.
 *   npm run report
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TASKS } from './tasks.ts';

const RESULTS = resolve(import.meta.dirname, '..', 'results');

export interface Row {
  task: string;
  arm: string;
  tools: number;
  correct: boolean;
  ok: boolean;
  num_turns: number | null;
  duration_ms: number | null;
  cost_usd: number | null;
  total_input_tokens: number;
  output_tokens: number;
  server_calls: number;
  server_api_calls: number;
  server_result_bytes: number;
}

export function median(xs: number[]): number {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (s.length === 0) return Number.NaN;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

export interface Cell {
  task: string;
  arm: string;
  tools: number;
  n: number;
  success_rate: number;
  tokens: number;
  input_tokens: number;
  output_tokens: number;
  turns: number;
  seconds: number;
  cost_usd: number;
  tool_calls: number;
  api_calls: number;
  result_kb: number;
}

export function summarise(rows: Row[]): Cell[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const k = `${r.task}|${r.arm}|${r.tools}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.entries()]
    .map(([k, rs]) => {
      const [task = '', arm = '', tools = '0'] = k.split('|');
      return {
        task,
        arm,
        tools: Number(tools),
        n: rs.length,
        success_rate: rs.filter((r) => r.correct).length / rs.length,
        tokens: median(rs.map((r) => r.total_input_tokens + r.output_tokens)),
        input_tokens: median(rs.map((r) => r.total_input_tokens)),
        output_tokens: median(rs.map((r) => r.output_tokens)),
        turns: median(rs.map((r) => r.num_turns ?? Number.NaN)),
        seconds: median(rs.map((r) => (r.duration_ms ?? Number.NaN) / 1000)),
        cost_usd: median(rs.map((r) => r.cost_usd ?? Number.NaN)),
        tool_calls: median(rs.map((r) => r.server_calls)),
        api_calls: median(rs.map((r) => r.server_api_calls)),
        result_kb: median(rs.map((r) => r.server_result_bytes / 1024)),
      };
    })
    .sort((a, b) => a.task.localeCompare(b.task) || a.tools - b.tools || a.arm.localeCompare(b.arm));
}

const fmt = (x: number, d = 0) => (Number.isFinite(x) ? x.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : '–');

/* ----------------------------------------------------------------------------- SVG charts */

const COLORS: Record<string, string> = { classic: '#9aa0a6', 'classic-toolsearch': '#c8a45a', codemode: '#2563eb' };

function barChart(cells: Cell[], tools: number): string {
  const tasks = TASKS.filter((t) => t.id !== 'T0').map((t) => t.id).filter((id) => cells.some((c) => c.task === id && c.tools === tools));
  const arms = [...new Set(cells.filter((c) => c.tools === tools && c.task !== 'T0').map((c) => c.arm))].sort();
  if (!tasks.length || !arms.length) return '';
  const W = 760, H = 380, left = 70, bottom = 320, y0 = 70;
  const max = Math.max(...cells.filter((c) => c.tools === tools && c.task !== 'T0').map((c) => c.cost_usd), 0.001);
  const band = (W - left - 20) / tasks.length;
  const bw = Math.min(28, (band - 16) / arms.length);
  const y = (v: number) => bottom - (v / max) * (bottom - y0);
  const bars = tasks.flatMap((t, i) =>
    arms.map((a, j) => {
      const c = cells.find((x) => x.task === t && x.arm === a && x.tools === tools);
      if (!c) return '';
      const x = left + i * band + 8 + j * bw;
      return `<rect x="${x.toFixed(1)}" y="${y(c.cost_usd).toFixed(1)}" width="${(bw - 3).toFixed(1)}" height="${(bottom - y(c.cost_usd)).toFixed(1)}" fill="${COLORS[a] ?? '#666'}"><title>${t} ${a}: $${fmt(c.cost_usd, 3)}</title></rect><text x="${(x + (bw - 3) / 2).toFixed(1)}" y="${(y(c.cost_usd) - 6).toFixed(1)}" text-anchor="middle" font-size="11" fill="#333">${fmt(c.cost_usd, 2)}</text>`;
    }),
  );
  const labels = tasks.map((t, i) => `<text x="${(left + i * band + band / 2).toFixed(1)}" y="${bottom + 20}" text-anchor="middle" font-size="12" fill="#333">${t}</text>`);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => `<text x="${left - 8}" y="${(y(max * f) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#666">$${fmt(max * f, 2)}</text><line x1="${left}" x2="${W - 20}" y1="${y(max * f).toFixed(1)}" y2="${y(max * f).toFixed(1)}" stroke="#eee"/>`);
  const legend = arms.map((a, j) => `<rect x="${left + j * 170}" y="44" width="12" height="12" fill="${COLORS[a] ?? '#666'}"/><text x="${left + j * 170 + 18}" y="54" font-size="12" fill="#333">${a}</text>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="system-ui, sans-serif"><rect width="${W}" height="${H}" fill="#fff"/><text x="${left}" y="26" font-size="16" font-weight="600" fill="#111">Median cost per task, USD (${tools} API endpoints)</text>${legend.join('')}${ticks.join('')}${bars.join('')}${labels.join('')}</svg>\n`;
}

function sweepChart(cells: Cell[]): string {
  const pts = cells.filter((c) => c.task === 'T0');
  const sizes = [...new Set(pts.map((c) => c.tools))].sort((a, b) => a - b);
  if (sizes.length < 2) return '';
  const arms = [...new Set(pts.map((c) => c.arm))].sort();
  const W = 760, H = 380, left = 80, right = 40, bottom = 320, y0 = 70;
  const max = Math.max(...pts.map((c) => c.input_tokens), 1);
  const minS = sizes[0] as number, maxS = sizes.at(-1) as number;
  const x = (s: number) => left + ((s - minS) / (maxS - minS)) * (W - left - right);
  const y = (v: number) => bottom - (v / max) * (bottom - y0);
  const lines = arms.map((a) => {
    const ps = sizes.map((s) => pts.find((c) => c.arm === a && c.tools === s)).filter((c): c is Cell => !!c);
    const d = ps.map((c, i) => `${i ? 'L' : 'M'}${x(c.tools).toFixed(1)} ${y(c.input_tokens).toFixed(1)}`).join('');
    const dots = ps.map((c) => `<circle cx="${x(c.tools).toFixed(1)}" cy="${y(c.input_tokens).toFixed(1)}" r="4" fill="${COLORS[a] ?? '#666'}"><title>${a} @ ${c.tools}: ${fmt(c.input_tokens)}</title></circle>`).join('');
    const last = ps.at(-1);
    const lab = last ? `<text x="${(x(last.tools) - 6).toFixed(1)}" y="${(y(last.input_tokens) + (a === 'classic-toolsearch' ? 22 : -10)).toFixed(1)}" text-anchor="end" font-size="12" fill="${COLORS[a] ?? '#666'}">${a} ${fmt(last.input_tokens / 1000, 1)}k</text>` : '';
    return `<path d="${d}" fill="none" stroke="${COLORS[a] ?? '#666'}" stroke-width="2.5"/>${dots}${lab}`;
  });
  const xt = sizes.map((s) => `<text x="${x(s).toFixed(1)}" y="${bottom + 20}" text-anchor="middle" font-size="12" fill="#333">${s}</text>`);
  const yt = [0, 0.5, 1].map((f) => `<text x="${left - 8}" y="${(y(max * f) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#666">${fmt((max * f) / 1000)}k</text><line x1="${left}" x2="${W - right}" y1="${y(max * f).toFixed(1)}" y2="${y(max * f).toFixed(1)}" stroke="#eee"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="system-ui, sans-serif"><rect width="${W}" height="${H}" fill="#fff"/><text x="${left}" y="26" font-size="16" font-weight="600" fill="#111">Input tokens before any work, by API size</text><text x="${left}" y="46" font-size="12" fill="#666">"Reply OK" probe (T0); median input tokens; x = endpoints in the API</text>${yt.join('')}${lines.join('')}${xt.join('')}</svg>\n`;
}

/* ----------------------------------------------------------------------------- main */

function main(): void {
  const file = process.env.RUNS_FILE ?? join(RESULTS, 'runs.jsonl');
  if (!existsSync(file)) {
    console.error('No results/runs.jsonl yet. Run `npm run pilot` first.');
    process.exit(1);
  }
  const all = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row);
  // Runs that never reached the model (usage limit, CLI failure) carry no measurements: leave them out.
  const rows = all.filter((r) => r.ok || r.total_input_tokens > 0);
  if (rows.length < all.length) console.error(`Skipped ${all.length - rows.length} runs that never reached the model (e.g. usage limit).`);
  const cells = summarise(rows);
  mkdirSync(join(RESULTS, 'charts'), { recursive: true });

  const lines: string[] = ['# Results', '', `${rows.length} runs. Medians per task × arm × API size. Tokens = all input tokens processed (incl. cache) + output tokens.`, ''];
  lines.push('| Task | Arm | Endpoints | n | Correct | Tokens | Turns | Tool calls | API calls | Result KB | Seconds | API-equiv. $ |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const c of cells) {
    lines.push(`| ${c.task} | ${c.arm} | ${c.tools} | ${c.n} | ${fmt(c.success_rate * 100)}% | ${fmt(c.tokens)} | ${fmt(c.turns, 1)} | ${fmt(c.tool_calls, 1)} | ${fmt(c.api_calls, 1)} | ${fmt(c.result_kb, 1)} | ${fmt(c.seconds, 1)} | ${fmt(c.cost_usd, 3)} |`);
  }

  // Three-way comparison at each API size: cost is the fairest single number (cache reads are cheap,
  // cache writes and output are not), so it leads; tokens, turns, data and time follow.
  const armOrder = ['classic', 'classic-toolsearch', 'codemode'];
  for (const tools of [...new Set(cells.map((c) => c.tools))].sort((a, b) => a - b)) {
    const at = cells.filter((c) => c.tools === tools && c.task !== 'T0');
    const arms = armOrder.filter((a) => at.some((c) => c.arm === a));
    if (arms.length < 2) continue;
    lines.push('', `## Head to head at ${tools} endpoints (medians)`, '');
    lines.push(`| Task | ${arms.map((a) => `${a} $`).join(' | ')} | Code Mode vs cheapest other | ${arms.map((a) => `${a} turns`).join(' | ')} | ${arms.map((a) => `${a} KB to model`).join(' | ')} | ${arms.map((a) => `${a} s`).join(' | ')} | Correct |`);
    lines.push(`| --- | ${arms.map(() => '---:').join(' | ')} | ---: | ${arms.map(() => '---:').join(' | ')} | ${arms.map(() => '---:').join(' | ')} | ${arms.map(() => '---:').join(' | ')} | --- |`);
    for (const task of [...new Set(at.map((c) => c.task))].sort()) {
      const row = arms.map((a) => at.find((c) => c.task === task && c.arm === a));
      const cm = at.find((c) => c.task === task && c.arm === 'codemode');
      const others = row.filter((c): c is Cell => !!c && c.arm !== 'codemode');
      const best = others.length ? Math.min(...others.map((c) => c.cost_usd)) : Number.NaN;
      const vs = cm && Number.isFinite(best) ? (cm.cost_usd <= best ? `${fmt(best / cm.cost_usd, 1)}× cheaper` : `${fmt(cm.cost_usd / best, 1)}× dearer`) : '–';
      lines.push(
        `| ${task} | ${row.map((c) => fmt(c?.cost_usd ?? Number.NaN, 3)).join(' | ')} | ${vs} | ${row.map((c) => fmt(c?.turns ?? Number.NaN, 0)).join(' | ')} | ${row.map((c) => fmt(c?.result_kb ?? Number.NaN, 0)).join(' | ')} | ${row.map((c) => fmt(c?.seconds ?? Number.NaN, 0)).join(' | ')} | ${row.map((c) => (c ? `${fmt(c.success_rate * 100)}%` : '–')).join(' / ')} |`,
      );
    }
  }
  lines.push('', 'Charts: `results/charts/`.', '');
  writeFileSync(join(RESULTS, 'summary.md'), lines.join('\n'));
  writeFileSync(join(RESULTS, 'summary.json'), `${JSON.stringify(cells, null, 2)}\n`);

  for (const tools of [...new Set(cells.map((c) => c.tools))]) {
    const svg = barChart(cells, tools);
    if (svg) writeFileSync(join(RESULTS, 'charts', `cost-by-task-${tools}.svg`), svg);
  }
  const sweep = sweepChart(cells);
  if (sweep) writeFileSync(join(RESULTS, 'charts', 'overhead-sweep.svg'), sweep);
  console.log(lines.join('\n'));
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) main();
