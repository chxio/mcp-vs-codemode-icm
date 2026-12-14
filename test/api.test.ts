import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSurface, invoke, makeContext, MAX_TOOLS, MIN_TOOLS } from '../src/api/registry.ts';
import { generate } from '../src/data/generate.ts';
import { loadDataset } from '../src/data/load.ts';
import { searchEndpoints } from '../src/codemode/search.ts';
import { execute } from '../src/codemode/sandbox.ts';
import { createServer } from '../src/mcp/server.ts';
import { oracleAnswers, TASKS, extractAnswer } from '../bench/tasks.ts';

const ds = loadDataset();
const ctx = makeContext(ds);
const surface = buildSurface(60);
const want = oracleAnswers(ds);

describe('dataset', () => {
  it('is reproducible from the seed and matches the committed file', () => {
    assert.deepEqual(generate(), ds);
  });

  it('has valid splits and references', () => {
    const ids = new Set(ds.payees.map((p) => p.id));
    for (const d of ds.deals) {
      assert.equal(d.splits.reduce((s, x) => s + x.pct, 0), 100, d.id);
      for (const s of d.splits) assert.ok(ids.has(s.payee_id), `${d.id} → ${s.payee_id}`);
    }
  });
});

describe('API surface', () => {
  it('always includes every core endpoint and scales to the requested size', () => {
    assert.equal(buildSurface(MIN_TOOLS).length, MIN_TOOLS);
    assert.equal(buildSurface(500).length, 500);
    assert.ok(MAX_TOOLS >= 500);
    assert.throws(() => buildSurface(MIN_TOOLS - 1));
    assert.equal(new Set(buildSurface(MAX_TOOLS).map((e) => e.name)).size, MAX_TOOLS);
  });

  it('validates arguments and returns errors as values', () => {
    const ep = surface.find((e) => e.name === 'deals.list');
    assert.ok(ep);
    const bad = invoke(ep, { quarter: 'Q5' }, ctx);
    assert.equal(bad.ok, false);
    const unknown = invoke(ep, { nope: 1 }, ctx);
    assert.equal(unknown.ok, false);
    const big = invoke(ep, { page_size: 500 }, ctx);
    assert.equal(big.ok, false);
    const good = invoke(ep, { quarter: 'Q2', page_size: 50 }, ctx);
    assert.ok(good.ok && (good.value as { data: unknown[] }).data.length === 50);
  });

  it('search finds the right methods', () => {
    assert.ok(searchEndpoints(surface, 'recorded payouts', 5).some((e) => e.name === 'payouts.list'));
    assert.ok(searchEndpoints(surface, 'payee by name', 5).some((e) => e.name === 'payees.search'));
    assert.ok(searchEndpoints(surface, 'attainment calculation', 5).some((e) => e.name === 'calculations.get'));
  });
});

describe('MCP server', () => {
  it('speaks the MCP handshake and lists tools per mode', async () => {
    for (const [mode, expected] of [['classic', 60], ['codemode', 2]] as const) {
      const s = createServer({ mode, tools: 60 });
      const init = (await s.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })) as { result: { protocolVersion: string } };
      assert.equal(init.result.protocolVersion, '2025-06-18');
      assert.equal(await s.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
      const list = (await s.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as { result: { tools: unknown[] } };
      assert.equal(list.result.tools.length, expected);
      const missing = (await s.handle({ jsonrpc: '2.0', id: 3, method: 'nope' })) as { error: { code: number } };
      assert.equal(missing.error.code, -32601);
    }
  });
});

/**
 * Proof that every task is answerable through the API alone, in both modes: hand-written
 * Code Mode programs and classic tool-call sequences must reproduce the oracle exactly.
 */
describe('tasks are solvable through the API (Code Mode)', () => {
  const run = async (code: string) => {
    const r = await execute(code, surface, ctx, { timeoutMs: 20_000 });
    assert.ok(r.ok, r.output);
    return JSON.parse(r.output) as Record<string, unknown>;
  };

  const PAGES = `async function all(fn, args, size = 50) { const out = []; for (let page = 1; ; page++) { const r = await fn({ ...args, page, page_size: size }); out.push(...r.data); if (!r.has_more) return out; } }`;

  it('T1', async () => {
    const id = /payee (P-\d+)/.exec(TASKS[1]?.prompt(ds) ?? '')?.[1];
    const got = await run(`const p = await api.payees.get({ payee_id: '${id}' }); const m = await api.payees.get({ payee_id: p.manager_id }); return { region: p.region, manager_name: m.name };`);
    assert.deepEqual(got, want.T1);
  });

  it('T2', async () => {
    const name = /named (.+?):/.exec(TASKS[2]?.prompt(ds) ?? '')?.[1];
    const got = await run(`const [p] = await api.payees.search({ query: ${JSON.stringify(name)} }); const c = await api.calculations.get({ payee_id: p.id, quarter: 'Q2' }); const m = c.measures.find(x => x.measure === 'new_arr'); return { payee_id: p.id, q2_total_payout: c.total_payout, q2_ytd_new_arr_attainment_pct: Math.round(m.attainment_pct * 10) / 10 };`);
    assert.deepEqual(got, want.T2);
  });

  it('T3', async () => {
    const got = await run(`${PAGES} const aes = await all(api.payees.list, { role: 'AE' }, 100); const t = { NA: 0, EMEA: 0, APAC: 0, LATAM: 0 };
      for (const p of aes) { const lines = await all(api.credits.list, { payee_id: p.id, quarter: 'Q3', measure: 'new_arr' }, 200); for (const l of lines) t[p.region] += Math.round(l.amount * 100); }
      return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v / 100]));`);
    assert.deepEqual(got, want.T3);
  });

  it('T4', async () => {
    const got = await run(`${PAGES} const aes = await all(api.payees.list, { role: 'AE' }, 100); const ids = [];
      for (const p of aes) { const q1 = await api.calculations.get({ payee_id: p.id, quarter: 'Q1' }); const q2 = await api.calculations.get({ payee_id: p.id, quarter: 'Q2' });
        if (q1.eligibility === 0 && q2.eligibility === 0) continue; if (q2.measures.find(m => m.measure === 'new_arr').attainment_pct < 75) ids.push(p.id); }
      return { payee_ids: ids.sort() };`);
    assert.deepEqual(got, want.T4);
  });

  it('T5', async () => {
    const got = await run(`${PAGES} const ledger = await all(api.payouts.list, { quarter: 'Q3' }, 100); const out = [];
      for (const l of ledger) { const c = await api.calculations.get({ payee_id: l.payee_id, quarter: 'Q3' }); const d = Math.round((l.amount - c.total_payout) * 100) / 100;
        if (Math.abs(d) > 1) out.push({ payee_id: l.payee_id, recorded: l.amount, calculated: c.total_payout, difference: d }); }
      return { discrepancies: out.sort((a, b) => a.payee_id.localeCompare(b.payee_id)) };`);
    assert.deepEqual(got, want.T5);
  });

  it('T6', async () => {
    const got = await run(`${PAGES} const deals = await all(api.deals.list, { quarter: 'Q2', type: 'new' });
      const q = deals.filter(d => d.products.includes('Fraud Shield') && d.arr >= 20000).sort((a, b) => a.close_date.localeCompare(b.close_date) || a.id.localeCompare(b.id));
      const per = {}; let paid = 0; for (const d of q) { const top = d.splits.reduce((b, s) => s.pct > b.pct ? s : b, d.splits[0]).payee_id; per[top] = (per[top] || 0) + 1; if (per[top] <= 5) paid += 500; }
      return { qualifying_deals: q.length, total_spiff_paid: paid };`);
    assert.deepEqual(got, want.T6);
  });
});

describe('tasks are solvable through the API (classic tool calls)', () => {
  it('T5 via individual tool calls matches the oracle', async () => {
    const s = createServer({ mode: 'classic', tools: 60 });
    const call = async (name: string, args: unknown) => JSON.parse((await s.callTool(name, args)).content[0]?.text ?? 'null');
    const ledger = [] as { payee_id: string; amount: number }[];
    for (let page = 1; ; page++) {
      const r = await call('payouts_list', { quarter: 'Q3', page, page_size: 100 });
      ledger.push(...r.data);
      if (!r.has_more) break;
    }
    const out = [];
    for (const l of ledger) {
      const c = await call('calculations_get', { payee_id: l.payee_id, quarter: 'Q3' });
      const d = Math.round((l.amount - c.total_payout) * 100) / 100;
      if (Math.abs(d) > 1) out.push({ payee_id: l.payee_id, recorded: l.amount, calculated: c.total_payout, difference: d });
    }
    assert.deepEqual({ discrepancies: out }, want.T5);
  });
});

describe('graders', () => {
  it('extract the final JSON block and grade with tolerances', () => {
    const t3 = TASKS.find((t) => t.id === 'T3');
    assert.ok(t3);
    const reply = 'Working…\n```json\n{"NA": 1}\n```\nFinal:\n```json\n' + JSON.stringify(want.T3) + '\n```';
    const got = extractAnswer(reply);
    assert.ok(got);
    assert.equal(t3.grade(got, want.T3 ?? {}).correct, true);
    assert.equal(t3.grade({ ...got, NA: Number(got.NA) + 5 }, want.T3 ?? {}).correct, false);
    assert.deepEqual(extractAnswer('Answer: {"a": 1}'), { a: 1 });
  });
});

describe('Code Mode sandbox', () => {
  it('blocks file writes, child processes and environment access', async () => {
    process.env.BENCH_TEST_SECRET = 'must-not-leak';
    const r = await execute(
      `const P = api.payees.get.constructor('return process')(); const res = {};
       try { P.getBuiltinModule('fs').writeFileSync('pwned.txt', 'x'); res.fs = 'WROTE'; } catch (e) { res.fs = 'blocked'; }
       try { P.getBuiltinModule('child_process').execSync('echo hi'); res.cp = 'RAN'; } catch (e) { res.cp = 'blocked'; }
       res.env = Object.keys(P.env).length; return res;`,
      surface,
      ctx,
      { timeoutMs: 10_000 },
    );
    delete process.env.BENCH_TEST_SECRET;
    assert.ok(r.ok, r.output);
    assert.deepEqual(JSON.parse(r.output), { fs: 'blocked', cp: 'blocked', env: 0 });
  });

  it('enforces the timeout and the API call limit, and reports errors', async () => {
    const loop = await execute('while (true) {}', surface, ctx, { timeoutMs: 1_500 });
    assert.equal(loop.ok, false);
    assert.match(loop.output, /timed out/);
    const many = await execute('for (let i = 0; i < 20; i++) await api.catalog.regions(); return 1;', surface, ctx, { maxCalls: 5 });
    assert.equal(many.ok, false);
    assert.match(many.output, /call limit/);
    const notFound = await execute(`return await api.payees.get({ payee_id: 'P-0000' });`, surface, ctx);
    assert.equal(notFound.ok, false);
    assert.match(notFound.output, /No payee/);
  });

  it('truncates oversized results with a hint', async () => {
    const r = await execute(`const r = await api.deals.list({ page_size: 50 }); return r.data;`, surface, ctx, { maxResultChars: 1_000 });
    assert.ok(r.truncated);
    assert.match(r.output, /truncated/);
  });
});
