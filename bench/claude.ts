/**
 * Runs one Claude Code headless session (`claude -p`) against the benchmark MCP server and
 * returns its usage numbers. Works with a Claude Pro/Max subscription login; no API key needed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export type Arm = 'classic' | 'classic-toolsearch' | 'codemode';
export const ARMS: readonly Arm[] = ['classic', 'classic-toolsearch', 'codemode'];

const REPO = resolve(import.meta.dirname, '..');
const SERVER = join(REPO, 'src', 'mcp', 'server.ts');
const IS_WIN = process.platform === 'win32';

/** Built-in Claude Code tools we switch off so only the MCP server can do the work. */
const BUILTINS = ['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'NotebookEdit', 'TodoWrite'];

export interface CliCapabilities {
  version: string;
  strictMcpConfig: boolean;
  tools: boolean;
  settingSources: boolean;
  disallowedTools: boolean;
}

let caps: CliCapabilities | undefined;

/**
 * The native installer puts claude.exe on PATH, which Node can start without a shell.
 * An npm-installed claude.cmd on Windows needs a shell. Detect once.
 */
let useShell: boolean | undefined;
function needsShell(bin: string): boolean {
  if (useShell !== undefined) return useShell;
  if (!IS_WIN) return (useShell = false);
  const direct = spawnSync(bin, ['--version'], { encoding: 'utf8' });
  useShell = !!direct.error;
  return useShell;
}

/** Read `claude --help` once and note which flags this CLI version supports. */
export function cliCapabilities(bin = process.env.CLAUDE_BIN ?? 'claude'): CliCapabilities {
  if (caps) return caps;
  const shell = needsShell(bin);
  const run = (args: string[]) => spawnSync(bin, args, { encoding: 'utf8', shell });
  const v = run(['--version']);
  if (v.error || v.status !== 0) {
    throw new Error(`Could not run "${bin} --version". Install Claude Code and sign in first (see README). ${v.error?.message ?? v.stderr}`);
  }
  const help = run(['--help']).stdout ?? '';
  caps = {
    version: (v.stdout ?? '').trim(),
    strictMcpConfig: help.includes('--strict-mcp-config'),
    tools: /\n\s+--tools\b/.test(help),
    settingSources: help.includes('--setting-sources'),
    disallowedTools: help.includes('--disallowedTools') || help.includes('--disallowed-tools'),
  };
  return caps;
}

export interface RunInput {
  arm: Arm;
  toolCount: number;
  prompt: string;
  model: string;
  maxTurns: number;
  timeoutMs: number;
  /** Keep the server's per-call log (tool, ok, error, bytes) at this path. */
  keepLogAs?: string;
}

export interface RunOutput {
  ok: boolean;
  error?: string;
  result_text: string;
  num_turns: number | null;
  duration_ms: number | null;
  duration_api_ms: number | null;
  /** API-equivalent cost reported by Claude Code (notional on a subscription). */
  cost_usd: number | null;
  input_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  output_tokens: number;
  /** input + cache creation + cache read: every input token the model processed. */
  total_input_tokens: number;
  server_calls: number;
  server_result_bytes: number;
  server_api_calls: number;
  raw: unknown;
}

export async function runClaude(input: RunInput): Promise<RunOutput> {
  const c = cliCapabilities();
  const work = mkdtempSync(join(tmpdir(), 'mcpbench-'));
  const logPath = join(work, 'server-log.jsonl');
  const mode = input.arm === 'codemode' ? 'codemode' : 'classic';
  const mcpConfig = {
    mcpServers: {
      icm: {
        type: 'stdio',
        command: process.execPath,
        args: [SERVER, '--mode', mode, '--tools', String(input.toolCount)],
        env: { BENCH_LOG: logPath },
      },
    },
  };
  const cfgPath = join(work, 'mcp.json');
  writeFileSync(cfgPath, JSON.stringify(mcpConfig, null, 2));

  const args = ['-p', '--output-format', 'json', '--model', input.model, '--max-turns', String(input.maxTurns), '--mcp-config', cfgPath, '--allowedTools', 'mcp__icm'];
  if (c.strictMcpConfig) args.push('--strict-mcp-config');
  if (c.disallowedTools) args.push('--disallowedTools', ...BUILTINS);
  // Anything else you want on every run (e.g. "--setting-sources project"), space-separated.
  if (process.env.BENCH_EXTRA_ARGS) args.push(...process.env.BENCH_EXTRA_ARGS.split(/\s+/).filter(Boolean));

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // classic = every tool definition in context (plain MCP). classic-toolsearch = Claude Code's own
    // deferred tool loading, a client-side mitigation. codemode needs neither.
    ENABLE_TOOL_SEARCH: input.arm === 'classic-toolsearch' ? 'true' : 'false',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
  };

  const started = Date.now();
  const res = await new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>((done) => {
    const bin = process.env.CLAUDE_BIN ?? 'claude';
    const shell = needsShell(bin);
    const child = spawn(bin, shell ? args.map((a) => (a === '' || /\s/.test(a) ? `"${a}"` : a)) : args, {
      cwd: work,
      env,
      shell,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, input.timeoutMs);
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr, timedOut });
    });
    child.stdin.end(input.prompt);
  });

  const server = readServerLog(logPath);
  if (input.keepLogAs && existsSync(logPath)) {
    mkdirSync(dirname(input.keepLogAs), { recursive: true });
    copyFileSync(logPath, input.keepLogAs);
  }
  rmSync(work, { recursive: true, force: true });

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(res.stdout.trim().split('\n').filter(Boolean).at(-1) ?? 'null') as Record<string, unknown>;
  } catch {
    parsed = null;
  }
  const usage = (parsed?.usage ?? {}) as Record<string, number | undefined>;
  const n = (x: unknown) => (typeof x === 'number' ? x : 0);
  const out: RunOutput = {
    ok: !!parsed && parsed.is_error !== true && !res.timedOut,
    result_text: typeof parsed?.result === 'string' ? parsed.result : '',
    num_turns: typeof parsed?.num_turns === 'number' ? parsed.num_turns : null,
    duration_ms: typeof parsed?.duration_ms === 'number' ? parsed.duration_ms : Date.now() - started,
    duration_api_ms: typeof parsed?.duration_api_ms === 'number' ? parsed.duration_api_ms : null,
    cost_usd: typeof parsed?.total_cost_usd === 'number' ? parsed.total_cost_usd : null,
    input_tokens: n(usage.input_tokens),
    cache_creation_input_tokens: n(usage.cache_creation_input_tokens),
    cache_read_input_tokens: n(usage.cache_read_input_tokens),
    output_tokens: n(usage.output_tokens),
    total_input_tokens: n(usage.input_tokens) + n(usage.cache_creation_input_tokens) + n(usage.cache_read_input_tokens),
    ...server,
    raw: parsed ?? { stdout: res.stdout.slice(0, 2000), stderr: res.stderr.slice(0, 2000), code: res.code },
  };
  if (!out.ok) {
    out.error = res.timedOut ? `timed out after ${input.timeoutMs} ms` : parsed ? String(parsed.subtype ?? 'error') : `no JSON output (exit ${res.code}): ${res.stderr.slice(0, 300)}`;
  }
  return out;
}

function readServerLog(path: string): { server_calls: number; server_result_bytes: number; server_api_calls: number } {
  if (!existsSync(path)) return { server_calls: 0, server_result_bytes: 0, server_api_calls: 0 };
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { tool?: string; result_bytes?: number; api_calls?: number });
  return {
    server_calls: lines.length,
    server_result_bytes: lines.reduce((s, l) => s + (l.result_bytes ?? 0), 0),
    // classic: one API call per tool call; codemode: API calls made inside execute()
    server_api_calls: lines.reduce((s, l) => s + (typeof l.api_calls === 'number' ? l.api_calls : l.tool === 'search' ? 0 : 1), 0),
  };
}
