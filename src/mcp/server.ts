/**
 * Zero-dependency MCP server over stdio (newline-delimited JSON-RPC 2.0).
 *
 *   node src/mcp/server.ts --mode classic  --tools 60   # one MCP tool per API endpoint
 *   node src/mcp/server.ts --mode codemode --tools 60   # two tools: search + execute
 *
 * Both modes serve the same API surface (same endpoints, same handlers, same data).
 * Set BENCH_LOG=/path/file.jsonl to log every tool call with the bytes it returned.
 */
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { loadDataset } from '../data/load.ts';
import { buildSurface, invoke, makeContext, MAX_TOOLS, toolName } from '../api/registry.ts';
import type { Endpoint, JsonSchema } from '../api/types.ts';
import { execute } from '../codemode/sandbox.ts';
import { renderSearch, searchEndpoints } from '../codemode/search.ts';

export type Mode = 'classic' | 'codemode';

export interface McpTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

export interface ToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export const SERVER_INFO = { name: 'helix-icm', version: '0.1.0' };
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

/* ----------------------------------------------------------------------------- tool sets */

export function classicTools(surface: readonly Endpoint[]): McpTool[] {
  return surface.map((ep) => ({ name: toolName(ep), description: ep.summary, inputSchema: ep.params }));
}

export function codemodeTools(surface: readonly Endpoint[]): McpTool[] {
  const groups = [...new Set(surface.map((e) => e.group))];
  return [
    {
      name: 'search',
      description:
        `Search the Helix ICM API (${surface.length} methods) and get TypeScript signatures for use with \`execute\`. ` +
        `Namespaces: ${groups.join(', ')}.`,
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words describing what you need, e.g. "deals by quarter" or "payout recorded".' },
          limit: { type: 'integer', minimum: 1, maximum: 20, default: 8, description: 'Max methods to return.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
    {
      name: 'execute',
      description:
        'Run JavaScript against the Helix ICM API and return the result. `code` is the body of an async function ' +
        '(or an `async () => {...}` expression): call methods as `await api.<namespace>.<method>(args)`, loop, filter ' +
        'and aggregate in code, then `return` a small JSON value. console.log output is returned too. Find methods ' +
        'with `search` first. Limits: 30 s, 1,000 API calls, 24 KB result. No network or file access.',
      inputSchema: {
        type: 'object',
        properties: { code: { type: 'string', description: 'JavaScript source.' } },
        required: ['code'],
        additionalProperties: false,
      },
    },
  ];
}

/* ----------------------------------------------------------------------------- server */

export interface ServerOptions {
  mode: Mode;
  tools: number;
  log?: (entry: Record<string, unknown>) => void;
}

export function createServer(opts: ServerOptions) {
  const surface = buildSurface(opts.tools);
  const byTool = new Map(surface.map((e) => [toolName(e), e] as const));
  const ctx = makeContext(loadDataset());
  const tools = opts.mode === 'classic' ? classicTools(surface) : codemodeTools(surface);
  let calls = 0;

  async function callTool(name: string, args: unknown): Promise<ToolResult> {
    const started = Date.now();
    let result: ToolResult;
    let extra: Record<string, unknown> = {};
    if (opts.mode === 'classic') {
      const ep = byTool.get(name);
      if (!ep) {
        result = errorResult(`Unknown tool: ${name}`);
      } else {
        const out = invoke(ep, args, ctx);
        result = out.ok ? textResult(JSON.stringify(out.value)) : errorResult(JSON.stringify(out.error));
      }
    } else if (name === 'search') {
      const a = (args ?? {}) as { query?: unknown; limit?: unknown };
      const query = typeof a.query === 'string' ? a.query : '';
      const limit = Math.min(20, Math.max(1, Number(a.limit ?? 8) || 8));
      result = textResult(renderSearch(searchEndpoints(surface, query, limit), query));
    } else if (name === 'execute') {
      const code = (args as { code?: unknown } | undefined)?.code;
      if (typeof code !== 'string' || code.trim() === '') {
        result = errorResult('`code` must be a non-empty string');
      } else {
        const r = await execute(code, surface, ctx);
        const logs = r.logs.length ? `\n\n// console\n${r.logs.join('\n')}` : '';
        result = r.ok ? textResult(`${r.output}${logs}`) : errorResult(`${r.output}${logs}`);
        extra = { api_calls: r.apiCalls, truncated: r.truncated };
      }
    } else {
      result = errorResult(`Unknown tool: ${name}`);
    }
    calls++;
    opts.log?.({
      ts: new Date().toISOString(),
      mode: opts.mode,
      tool: name,
      ok: !result.isError,
      args_bytes: Buffer.byteLength(JSON.stringify(args ?? {})),
      result_bytes: Buffer.byteLength(result.content.map((c) => c.text).join('')),
      ms: Date.now() - started,
      ...(result.isError ? { error: result.content.map((c) => c.text).join('').slice(0, 300) } : {}),
      ...extra,
    });
    return result;
  }

  async function handle(msg: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const isNotification = msg.id === undefined || msg.id === null;
    try {
      switch (msg.method) {
        case 'initialize': {
          const requested = (msg.params as { protocolVersion?: string } | undefined)?.protocolVersion;
          const protocolVersion = requested && PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
          return reply(msg, {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions:
              opts.mode === 'classic'
                ? 'Helix Payments ICM API (fictional). Each tool is one API endpoint.'
                : 'Helix Payments ICM API (fictional). Use `search` to discover methods, then `execute` to run code against them.',
          });
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return null;
        case 'ping':
          return reply(msg, {});
        case 'tools/list':
          return reply(msg, { tools });
        case 'tools/call': {
          const p = (msg.params ?? {}) as { name?: string; arguments?: unknown };
          return reply(msg, await callTool(String(p.name ?? ''), p.arguments));
        }
        default:
          return isNotification ? null : { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32601, message: `Method not found: ${msg.method}` } };
      }
    } catch (e) {
      return isNotification ? null : { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } };
    }
  }

  return { tools, surface, handle, callTool, stats: () => ({ calls }) };
}

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: unknown;
}
interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

function reply(msg: JsonRpcRequest, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id: msg.id ?? null, result };
}
function textResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }] };
}
function errorResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/* ----------------------------------------------------------------------------- stdio entry */

function main(): void {
  const { values } = parseArgs({
    options: { mode: { type: 'string', default: 'classic' }, tools: { type: 'string', default: '60' } },
  });
  const mode = values.mode as Mode;
  if (mode !== 'classic' && mode !== 'codemode') throw new Error('--mode must be classic or codemode');
  const tools = Number(values.tools);
  const logPath = process.env.BENCH_LOG;
  const server = createServer({
    mode,
    tools,
    log: logPath ? (e) => appendFileSync(logPath, `${JSON.stringify(e)}\n`) : undefined,
  });
  process.stderr.write(`helix-icm MCP server: mode=${mode}, ${server.surface.length}/${MAX_TOOLS} endpoints, ${server.tools.length} MCP tools\n`);

  const rl = createInterface({ input: process.stdin });
  let queue = Promise.resolve();
  rl.on('line', (line) => {
    if (!line.trim()) return;
    queue = queue.then(async () => {
      let msg: JsonRpcRequest;
      try {
        msg = JSON.parse(line);
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
        return;
      }
      const res = await server.handle(msg);
      if (res) process.stdout.write(`${JSON.stringify(res)}\n`);
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
