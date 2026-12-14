/**
 * Run before spending usage on the benchmark.
 *   1. Node version and the MCP server in both modes (no model calls).
 *   2. Claude Code installed, signed in, and which flags it supports.
 *   3. Four tiny model calls (T0) proving the arms really differ: classic at 20 and 500
 *      endpoints, classic with Claude Code's tool search, and Code Mode at 500. If classic-500
 *      is not far larger than classic-20, Claude Code is deferring tools on its own and the
 *      classic arm would be measuring the wrong thing.
 *
 *   npm run preflight            # all checks (4 short model calls)
 *   npm run preflight -- --offline
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { cliCapabilities, runClaude, type Arm } from './claude.ts';
import { taskById } from './tasks.ts';

const SERVER = resolve(import.meta.dirname, '..', 'src', 'mcp', 'server.ts');
const ok = (m: string) => console.log(`  ✔ ${m}`);
const warn = (m: string) => console.log(`  ⚠ ${m}`);
const fail = (m: string): never => {
  console.log(`  ✖ ${m}`);
  process.exit(1);
};

async function serverTools(mode: string, tools: number): Promise<number> {
  const p = spawn(process.execPath, [SERVER, '--mode', mode, '--tools', String(tools)], { stdio: ['pipe', 'pipe', 'ignore'] });
  const rl = createInterface({ input: p.stdout });
  const send = (id: number, method: string, params: unknown = {}) => p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  return new Promise((done, reject) => {
    const t = setTimeout(() => reject(new Error('server did not answer in 10 s')), 10_000);
    rl.on('line', (l) => {
      const m = JSON.parse(l) as { id: number; result?: { tools?: unknown[] } };
      if (m.id === 1) send(2, 'tools/list');
      if (m.id === 2) {
        clearTimeout(t);
        p.kill();
        done(m.result?.tools?.length ?? 0);
      }
    });
    send(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'preflight', version: '0' } });
  });
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { offline: { type: 'boolean', default: false }, model: { type: 'string', default: 'sonnet' } } });

  console.log('1. Local checks');
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 18)) fail(`Node ${process.versions.node}: need 22.18+ (TypeScript runs natively from there)`);
  ok(`Node ${process.versions.node}`);
  const c500 = await serverTools('classic', 500);
  const cm500 = await serverTools('codemode', 500);
  if (c500 !== 500 || cm500 !== 2) fail(`server tool counts wrong: classic=${c500}, codemode=${cm500}`);
  ok(`MCP server: classic exposes ${c500} tools, codemode exposes ${cm500}`);
  if (values.offline) return;

  console.log('2. Claude Code');
  let caps;
  try {
    caps = cliCapabilities();
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
  ok(`claude ${caps?.version}`);
  if (!caps?.strictMcpConfig) warn('--strict-mcp-config not found: your other MCP servers may load into every run (same for all arms, but adds noise)');
  if (!caps?.disallowedTools) warn('--disallowedTools not found: built-in tools stay available');

  console.log('3. Arms really differ (4 short model calls)');
  const t0 = taskById('T0');
  const probes: [Arm, number][] = [['classic', 20], ['classic', 500], ['classic-toolsearch', 500], ['codemode', 500]];
  const got: Record<string, number> = {};
  for (const [arm, tools] of probes) {
    const r = await runClaude({ arm, toolCount: tools, prompt: t0.prompt({} as never), model: values.model ?? 'sonnet', maxTurns: 2, timeoutMs: 180_000 });
    if (!r.ok) fail(`${arm}@${tools}: ${r.error}. Is Claude Code signed in? Run \`claude\` once.`);
    got[`${arm}@${tools}`] = r.total_input_tokens;
    ok(`${arm.padEnd(18)} ${String(tools).padStart(3)} endpoints → ${r.total_input_tokens.toLocaleString('en-US')} input tokens`);
  }
  const classicGrowth = (got['classic@500'] ?? 0) - (got['classic@20'] ?? 0);
  if (classicGrowth < 20_000) {
    warn(
      `classic grew only ${classicGrowth.toLocaleString('en-US')} tokens from 20 → 500 endpoints (offline estimate ≈ 37,000). ` +
        'Claude Code is probably deferring MCP tools itself. Check `claude --help` / docs for the current tool-search setting and set it off for the classic arm (bench/claude.ts, ENABLE_TOOL_SEARCH).',
    );
  } else {
    ok(`classic grows by ${classicGrowth.toLocaleString('en-US')} tokens from 20 → 500 endpoints: every definition is in context, as plain MCP should be`);
  }
  const cm = got['codemode@500'] ?? 0;
  ok(`codemode@500 uses ${((got['classic@500'] ?? 0) / Math.max(cm, 1)).toFixed(1)}× fewer input tokens than classic@500 before doing any work`);
  console.log('\nReady. Next: npm run pilot');
}

await main();
