/**
 * Explain what happened inside each Code Mode run, from Claude Code's own session transcripts.
 *
 *   node bench/inspect-transcripts.ts            # all Code Mode benchmark sessions
 *   node bench/inspect-transcripts.ts --task T6  # only sessions whose prompt matches task T6
 *
 * Claude Code saves every session (headless `claude -p` runs too) as JSONL under
 * ~/.claude/projects/<encoded working directory>/. The benchmark runs each session in a
 * temporary folder named mcpbench-*, so those sessions are easy to find. For every
 * `execute` call the transcript holds the program the model wrote and the result it got back,
 * including whether it was an error.
 *
 * Writes results/transcripts-codemode.json and prints a per-session timeline.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadDataset } from '../src/data/load.ts';
import { TASKS } from './tasks.ts';

interface Step {
  tool: string;
  ok: boolean;
  input_summary: string;
  result_summary: string;
}

interface Session {
  file: string;
  started: string | null;
  task: string | null;
  assistant_messages: number;
  steps: Step[];
  executes: number;
  execute_errors: number;
  verdict: string;
}

type Json = Record<string, unknown>;

const RESULTS = resolve(import.meta.dirname, '..', 'results');

function projectDirs(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((d) => d.toLowerCase().includes('mcpbench'))
    .map((d) => join(root, d))
    .filter((d) => statSync(d).isDirectory());
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'object' && c && 'text' in c ? String((c as Json).text) : '')).join('\n');
  return '';
}

function oneLine(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/** Which benchmark task a prompt belongs to, by matching each task's own prompt text. */
function taskOf(prompt: string, prompts: Map<string, string>): string | null {
  for (const [id, p] of prompts) {
    const probe = p.slice(-160, -60);
    if (probe && prompt.includes(probe)) return id;
  }
  return null;
}

function parseSession(file: string, prompts: Map<string, string>): Session | null {
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const msgs: Json[] = [];
  for (const l of lines) {
    try {
      msgs.push(JSON.parse(l) as Json);
    } catch {
      /* skip partial lines */
    }
  }
  const uses = new Map<string, { name: string; input: Json }>();
  const steps: Step[] = [];
  let firstPrompt = '';
  let started: string | null = null;
  let assistant = 0;

  for (const m of msgs) {
    const message = (m.message ?? {}) as Json;
    const content = message.content;
    if (!started && typeof m.timestamp === 'string') started = m.timestamp;
    if (m.type === 'user' && !firstPrompt) firstPrompt = textOf(content);
    if (m.type === 'assistant') assistant++;
    if (!Array.isArray(content)) continue;
    for (const c of content as Json[]) {
      if (c.type === 'tool_use') uses.set(String(c.id), { name: String(c.name), input: (c.input ?? {}) as Json });
      if (c.type === 'tool_result') {
        const use = uses.get(String(c.tool_use_id));
        if (!use) continue;
        const name = use.name.replace(/^mcp__icm__/, '');
        const result = textOf(c.content);
        const ok = c.is_error !== true;
        const inputSummary = name === 'execute' ? oneLine(String(use.input.code ?? ''), 220) : oneLine(JSON.stringify(use.input), 160);
        steps.push({ tool: name, ok, input_summary: inputSummary, result_summary: oneLine(result, 220) });
      }
    }
  }
  if (!steps.some((s) => s.tool === 'execute' || s.tool === 'search')) return null; // not a Code Mode session

  const executes = steps.filter((s) => s.tool === 'execute');
  const errors = executes.filter((s) => !s.ok);
  const verdict =
    executes.length <= 1
      ? 'one program, no retries'
      : errors.length > 0
        ? `${errors.length} of ${executes.length} executions failed; the model fixed its code and re-ran`
        : `${executes.length} executions, none failed: the model chose to run more programs (exploring, splitting the work or checking its result)`;
  return {
    file,
    started,
    task: taskOf(firstPrompt, prompts),
    assistant_messages: assistant,
    steps,
    executes: executes.length,
    execute_errors: errors.length,
    verdict,
  };
}

function main(): void {
  const { values } = parseArgs({ options: { task: { type: 'string' }, root: { type: 'string' } } });
  const root = values.root ?? join(homedir(), '.claude', 'projects');
  const ds = loadDataset();
  const prompts = new Map(TASKS.filter((t) => t.id !== 'T0').map((t) => [t.id, t.prompt(ds)] as const));

  const dirs = projectDirs(root);
  if (dirs.length === 0) {
    console.error(`No benchmark sessions found under ${root} (folders containing "mcpbench"). Claude Code may have cleaned them up (it keeps sessions about 30 days by default).`);
    process.exit(1);
  }
  const sessions: Session[] = [];
  for (const d of dirs) {
    for (const f of readdirSync(d).filter((x) => x.endsWith('.jsonl'))) {
      const s = parseSession(join(d, f), prompts);
      if (s && (!values.task || s.task === values.task)) sessions.push(s);
    }
  }
  sessions.sort((a, b) => String(a.started).localeCompare(String(b.started)));

  for (const s of sessions) {
    console.log(`\n${s.task ?? '??'}  ${s.started ?? ''}  ${s.executes} execute call(s), ${s.execute_errors} failed  →  ${s.verdict}`);
    s.steps.forEach((st, i) => console.log(`  ${i + 1}. ${st.tool.padEnd(8)} ${st.ok ? 'ok   ' : 'ERROR'} ${st.tool === 'execute' && !st.ok ? st.result_summary : ''}`));
  }
  const byTask = new Map<string, Session[]>();
  for (const s of sessions) byTask.set(s.task ?? '??', [...(byTask.get(s.task ?? '??') ?? []), s]);
  console.log('\nSummary (Code Mode sessions):');
  for (const [t, ss] of [...byTask].sort()) {
    const errs = ss.reduce((n, s) => n + s.execute_errors, 0);
    const execs = ss.reduce((n, s) => n + s.executes, 0);
    console.log(`  ${t}: ${ss.length} session(s), ${execs} executions, ${errs} failed`);
  }
  mkdirSync(RESULTS, { recursive: true });
  const out = join(RESULTS, 'transcripts-codemode.json');
  writeFileSync(out, `${JSON.stringify(sessions.map(({ file, ...rest }) => ({ ...rest, file: file.split(/[\\/]/).slice(-2).join('/') })), null, 2)}\n`);
  console.log(`\nWrote ${out}`);
}

main();
