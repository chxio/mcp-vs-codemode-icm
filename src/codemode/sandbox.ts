import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { invoke } from '../api/registry.ts';
import type { ApiContext, Endpoint } from '../api/types.ts';

const CHILD = resolve(dirname(fileURLToPath(import.meta.url)), 'sandbox-child.ts');

export interface ExecuteOptions {
  timeoutMs?: number;
  maxCalls?: number;
  maxResultChars?: number;
}

export interface ExecuteResult {
  ok: boolean;
  /** JSON text of the returned value (possibly truncated), or the error message. */
  output: string;
  logs: string[];
  apiCalls: number;
  truncated: boolean;
  durationMs: number;
}

/**
 * Run model-written JavaScript in an isolated child process. API calls are proxied back
 * here and executed against the same handlers the classic MCP tools use.
 */
export function execute(code: string, surface: readonly Endpoint[], ctx: ApiContext, opts: ExecuteOptions = {}): Promise<ExecuteResult> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxCalls = opts.maxCalls ?? 1_000;
  const maxChars = opts.maxResultChars ?? 24_000;
  const byName = new Map(surface.map((e) => [e.name, e] as const));
  const started = Date.now();

  const child = spawn(
    process.execPath,
    ['--permission', `--allow-fs-read=${dirname(CHILD)}`, '--max-old-space-size=128', '--disable-warning=ExperimentalWarning', CHILD],
    { stdio: ['pipe', 'pipe', 'pipe'], env: {} },
  );

  return new Promise((resolveResult) => {
    let settled = false;
    let stderr = '';
    const finish = (r: Omit<ExecuteResult, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      resolveResult({ ...r, durationMs: Date.now() - started });
    };
    const timer = setTimeout(
      () => finish({ ok: false, output: `Execution timed out after ${timeoutMs} ms`, logs: [], apiCalls: 0, truncated: false }),
      timeoutMs,
    );

    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('exit', (codeNum) => {
      if (!settled) finish({ ok: false, output: `Sandbox exited (${codeNum}). ${stderr.slice(0, 500)}`, logs: [], apiCalls: 0, truncated: false });
    });

    const rl = createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      let msg: { type: string; id?: number; method?: string; args?: unknown; ok?: boolean; value?: unknown; error?: string; logs?: string[]; calls?: number };
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.type === 'call') {
        const ep = byName.get(msg.method ?? '');
        const out = ep
          ? invoke(ep, msg.args, ctx)
          : { ok: false as const, error: { status: 404, code: 'unknown_method', message: `No method ${msg.method}` } };
        const reply = out.ok ? { type: 'result', id: msg.id, ok: true, value: out.value } : { type: 'result', id: msg.id, ok: false, error: out.error };
        child.stdin.write(`${JSON.stringify(reply)}\n`);
      } else if (msg.type === 'done') {
        const text = msg.ok ? JSON.stringify(msg.value) : String(msg.error);
        const truncated = text.length > maxChars;
        finish({
          ok: Boolean(msg.ok),
          output: truncated ? `${text.slice(0, maxChars)}… [truncated: ${text.length} chars; return a smaller result]` : text,
          logs: msg.logs ?? [],
          apiCalls: msg.calls ?? 0,
          truncated,
        });
      }
    });

    child.stdin.write(`${JSON.stringify({ type: 'run', code, maxCalls, methods: [...byName.keys()] })}\n`);
  });
}
