/**
 * Offline, deterministic measurement: how many bytes of tool definitions each mode puts in
 * front of the model before any work, at each API size. No model calls, no usage spent.
 *
 *   npm run overhead   → results/overhead-offline.md and .json
 *
 * Token figures here are an estimate (bytes ÷ 4). The real counts come from `npm run sweep`,
 * which reads Claude Code's own usage numbers.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildSurface, MAX_TOOLS } from '../src/api/registry.ts';
import { classicTools, codemodeTools } from '../src/mcp/server.ts';

const SIZES = [20, 60, 100, 200, 300, 500].filter((n) => n <= MAX_TOOLS);
const RESULTS = resolve(import.meta.dirname, '..', 'results');

export function measure() {
  return SIZES.map((n) => {
    const surface = buildSurface(n);
    const classic = Buffer.byteLength(JSON.stringify({ tools: classicTools(surface) }));
    const codemode = Buffer.byteLength(JSON.stringify({ tools: codemodeTools(surface) }));
    return { endpoints: n, classic_bytes: classic, codemode_bytes: codemode, classic_tokens_est: Math.round(classic / 4), codemode_tokens_est: Math.round(codemode / 4), ratio: +(classic / codemode).toFixed(1) };
  });
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  const rows = measure();
  mkdirSync(RESULTS, { recursive: true });
  writeFileSync(join(RESULTS, 'overhead-offline.json'), `${JSON.stringify(rows, null, 2)}\n`);
  const md = [
    '# Tool-definition overhead (offline, deterministic)',
    '',
    'Bytes of `tools/list` each mode sends to the model. Token columns are estimates (bytes ÷ 4); `npm run sweep` measures real tokens.',
    '',
    '| API endpoints | Classic MCP bytes | Code Mode bytes | Classic ≈ tokens | Code Mode ≈ tokens | Classic ÷ Code Mode |',
    '| ---: | ---: | ---: | ---: | ---: | ---: |',
    ...rows.map((r) => `| ${r.endpoints} | ${r.classic_bytes.toLocaleString('en-US')} | ${r.codemode_bytes.toLocaleString('en-US')} | ${r.classic_tokens_est.toLocaleString('en-US')} | ${r.codemode_tokens_est.toLocaleString('en-US')} | ${r.ratio}× |`),
    '',
  ].join('\n');
  writeFileSync(join(RESULTS, 'overhead-offline.md'), md);
  console.log(md);
}
