import type { Endpoint } from '../api/types.ts';
import { referencedTypes, signature } from './typegen.ts';

const STOP = new Set(['the', 'a', 'an', 'of', 'for', 'and', 'or', 'to', 'in', 'by', 'with', 'get', 'list', 'api']);

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

/** Simple ranked keyword search over method names, summaries and parameter names. */
export function searchEndpoints(surface: readonly Endpoint[], query: string, limit: number): Endpoint[] {
  const q = tokens(query);
  if (q.length === 0) return surface.filter((e) => e.core).slice(0, limit);
  const scored = surface.map((ep) => {
    const nameT = tokens(ep.name);
    const groupT = tokens(ep.group);
    const bodyT = tokens(`${ep.summary} ${Object.keys(ep.params.properties ?? {}).join(' ')}`);
    let score = 0;
    for (const t of q) {
      if (groupT.some((x) => x === t || x.startsWith(t) || t.startsWith(x))) score += 4;
      if (nameT.includes(t)) score += 3;
      score += bodyT.filter((x) => x === t || (t.length > 3 && x.startsWith(t))).length;
    }
    return { ep, score };
  });
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.ep.name.localeCompare(b.ep.name))
    .slice(0, limit)
    .map((x) => x.ep);
}

/** The text a `search` tool call returns: signatures + the types they reference. */
export function renderSearch(matches: readonly Endpoint[], query: string): string {
  if (matches.length === 0) return `No methods match "${query}". Try broader words, e.g. "payee", "deal", "payout", "quota".`;
  const sigs = matches.map(signature).join('\n\n');
  const types = referencedTypes(matches.map((m) => m.returns)).join('\n');
  return `${sigs}\n\n// Types\n${types}`;
}
