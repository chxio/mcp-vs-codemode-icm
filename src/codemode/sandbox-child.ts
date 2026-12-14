/**
 * Sandbox process for Code Mode. Started by sandbox.ts with Node's permission model
 * (no file writes, no child processes, no worker threads, no native addons) and an empty
 * environment, so model-written code cannot read secrets or touch the machine.
 *
 * The code runs inside a fresh `vm` context whose only capabilities are `api` and `console`.
 * Every `api.*` call is a message to the parent process, which validates it and runs the
 * real handler, the same pattern as Cloudflare's bindings: the sandbox never holds
 * credentials or data access of its own.
 *
 * Protocol (newline-delimited JSON):
 *   parent → child  {type:'run', code, maxCalls}
 *   child  → parent {type:'call', id, method, args}
 *   parent → child  {type:'result', id, ok, value | error}
 *   child  → parent {type:'done', ok, value | error, logs, calls}
 */
import { createInterface } from 'node:readline';
import vm from 'node:vm';

interface RunMsg { type: 'run'; code: string; maxCalls: number; methods: string[] }
interface ResultMsg { type: 'result'; id: number; ok: boolean; value?: unknown; error?: { code: string; message: string } }

// On Windows, libuv always copies a few system variables (PATH, USERNAME, TEMP, …) into a
// child process even when it is given an empty environment. Clear them before any agent
// code runs, so the sandbox sees no environment on every platform.
for (const key of Object.keys(process.env)) delete process.env[key];

const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let nextId = 1;
let calls = 0;
const logs: string[] = [];
const MAX_LOG_CHARS = 8_000;
let logChars = 0;

function send(msg: unknown): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function fmt(v: unknown): string {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function makeApi(methods: string[], maxCalls: number): Record<string, Record<string, (args?: unknown) => Promise<unknown>>> {
  const api: Record<string, Record<string, (args?: unknown) => Promise<unknown>>> = Object.create(null);
  for (const m of methods) {
    const [group, name] = m.split('.') as [string, string];
    api[group] ??= Object.create(null);
    (api[group] as Record<string, (args?: unknown) => Promise<unknown>>)[name] = (args?: unknown) => {
      if (++calls > maxCalls) return Promise.reject(new Error(`API call limit reached (${maxCalls} per execution)`));
      const id = nextId++;
      // Round-trip through JSON so nothing but plain data crosses the boundary.
      const payload = args === undefined ? {} : JSON.parse(JSON.stringify(args));
      send({ type: 'call', id, method: m, args: payload });
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    };
  }
  return api;
}

async function run(msg: RunMsg): Promise<void> {
  const api = makeApi(msg.methods, msg.maxCalls);
  const log = (...xs: unknown[]) => {
    const line = xs.map(fmt).join(' ');
    if (logChars < MAX_LOG_CHARS) logs.push(line.slice(0, MAX_LOG_CHARS - logChars));
    logChars += line.length;
  };
  const context = vm.createContext(
    { api, console: { log, info: log, warn: log, error: log } },
    { codeGeneration: { strings: false, wasm: false }, name: 'codemode' },
  );
  const src = wrap(msg.code);
  try {
    const script = new vm.Script(src, { filename: 'agent-code.js' });
    const fn = script.runInContext(context, { timeout: 2_000 }) as () => Promise<unknown>;
    const value = await fn();
    // Normalise to plain JSON (drops functions, undefined; throws on cycles/BigInt).
    const json = value === undefined ? null : JSON.parse(JSON.stringify(value));
    send({ type: 'done', ok: true, value: json, logs, calls });
  } catch (e) {
    const message = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    send({ type: 'done', ok: false, error: message, logs, calls });
  }
}

/**
 * Accept either an async arrow function (`async () => { ... }`) or a bare function body.
 * Either way the result is an async function returning the value to report.
 */
export function wrap(code: string): string {
  const t = code.trim().replace(/;\s*$/, '');
  if (/^async\s*(\(\s*\)|function\s*\w*\s*\(\s*\))/.test(t)) return `(${t})`;
  return `(async () => {\n${code}\n})`;
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line) as RunMsg | ResultMsg;
  if (msg.type === 'run') {
    void run(msg);
  } else if (msg.type === 'result') {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.value);
    else p.reject(Object.assign(new Error(msg.error?.message ?? 'API error'), { code: msg.error?.code }));
  }
});
