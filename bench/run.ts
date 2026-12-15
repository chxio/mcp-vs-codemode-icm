/**
 * Benchmark runner.
 *
 *   npm run pilot                      # every task once per arm (cheap first pass)
 *   npm run bench                      # 3 repeats (default)
 *   node bench/run.ts --tasks T3,T5 --arms classic,codemode --repeats 5
 *   npm run sweep                      # T0 at 20/60/200/500 tools: context overhead vs API size
 *
 * Appends one JSON line per run to results/runs.jsonl. Re-running adds more samples;
 * `npm run report` summarises everything in the file.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadDataset } from '../src/data/load.ts';
import { calculate } from '../src/plan/engine.ts';
import { ARMS, cliCapabilities, runClaude, type Arm } from './claude.ts';
import { extractAnswer, TASKS, taskById } from './tasks.ts';

const RESULTS = resolve(import.meta.dirname, '..', 'results');

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      tasks: { type: 'string', default: 'T0,T1,T2,T3,T4,T5,T6' },
      arms: { type: 'string', default: 'classic,codemode' },
      tools: { type: 'string', default: '60' },
      repeats: { type: 'string', default: '3' },
      model: { type: 'string', default: 'sonnet' },
      timeout: { type: 'string', default: '600' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const tasks = (values.tasks ?? '').split(',').map((s) => taskById(s.trim()));
  const arms = (values.arms ?? '').split(',').map((s) => s.trim()) as Arm[];
  for (const a of arms) if (!ARMS.includes(a)) throw new Error(`Unknown arm ${a}; known: ${ARMS.join(', ')}`);
  const toolCounts = (values.tools ?? '60').split(',').map(Number);
  const repeats = Number(values.repeats);
  const ds = loadDataset();
  const calc = calculate(ds);

  const plan = [];
  for (let r = 1; r <= repeats; r++) for (const t of tasks) for (const tc of toolCounts) for (const arm of arms) plan.push({ r, t, tc, arm });
  console.log(`${plan.length} runs: tasks ${tasks.map((t) => t.id).join(',')} × arms ${arms.join(',')} × tools ${toolCounts.join(',')} × ${repeats} repeat(s), model ${values.model}`);
  if (values['dry-run']) {
    for (const p of plan) console.log(`  ${p.t.id} ${p.arm} tools=${p.tc} #${p.r}`);
    return;
  }
  const caps = cliCapabilities();
  console.log(`Claude Code ${caps.version}  flags: ${JSON.stringify({ ...caps, version: undefined })}`);
  mkdirSync(RESULTS, { recursive: true });
  const outFile = join(RESULTS, 'runs.jsonl');
  const batch = new Date().toISOString();

  let i = 0;
  for (const p of plan) {
    i++;
    const want = p.t.oracle(ds, calc);
    const runId = `${batch.replace(/[:.]/g, '-')}_${p.t.id}_${p.arm}_${p.tc}_${p.r}`;
    const out = await runClaude({ arm: p.arm, toolCount: p.tc, prompt: p.t.prompt(ds), model: values.model ?? 'sonnet', maxTurns: p.t.maxTurns, timeoutMs: Number(values.timeout) * 1000, keepLogAs: join(RESULTS, 'server-logs', `${runId}.jsonl`) });
    if (/hit your .{0,20}limit|usage limit|rate limit/i.test(out.result_text) && out.total_input_tokens === 0) {
      console.log(`\n[${i}/${plan.length}] Stopped: Claude usage limit reached ("${out.result_text.slice(0, 80)}").`);
      console.log(`Nothing was recorded for this run. ${i - 1} runs finished; re-run the same command after the limit resets.`);
      process.exitCode = 2;
      return;
    }
    const got = p.t.id === 'T0' ? { reply: out.result_text.trim() } : extractAnswer(out.result_text);
    const grade = out.ok ? (got ? p.t.grade(got, want) : { correct: false, detail: 'no JSON answer in reply' }) : { correct: false, detail: out.error ?? 'run failed' };
    const row = {
      batch,
      run_id: runId,
      ts: new Date().toISOString(),
      task: p.t.id,
      arm: p.arm,
      tools: p.tc,
      repeat: p.r,
      model: values.model,
      claude_version: caps.version,
      correct: grade.correct,
      grade_detail: grade.detail,
      answer: got,
      expected: want,
      ok: out.ok,
      error: out.error,
      num_turns: out.num_turns,
      duration_ms: out.duration_ms,
      cost_usd: out.cost_usd,
      input_tokens: out.input_tokens,
      cache_creation_input_tokens: out.cache_creation_input_tokens,
      cache_read_input_tokens: out.cache_read_input_tokens,
      output_tokens: out.output_tokens,
      total_input_tokens: out.total_input_tokens,
      server_calls: out.server_calls,
      server_api_calls: out.server_api_calls,
      server_result_bytes: out.server_result_bytes,
    };
    appendFileSync(outFile, `${JSON.stringify(row)}\n`);
    const tok = (out.total_input_tokens + out.output_tokens).toLocaleString('en-US');
    console.log(
      `[${i}/${plan.length}] ${p.t.id} ${p.arm.padEnd(18)} tools=${String(p.tc).padEnd(3)} ${grade.correct ? 'PASS' : 'FAIL'}  ` +
        `${tok} tokens  ${out.num_turns ?? '?'} turns  ${out.server_calls} tool calls  ${((out.duration_ms ?? 0) / 1000).toFixed(1)} s` +
        (grade.correct ? '' : `  (${grade.detail})`),
    );
  }
  console.log(`\nAppended ${plan.length} rows to ${outFile}. Next: npm run report`);
}

if (TASKS.length) await main();
