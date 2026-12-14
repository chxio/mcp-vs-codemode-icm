import { ALL_TYPES } from '../api/registry.ts';
import type { Endpoint, JsonSchema } from '../api/types.ts';

/** TypeScript type for a JSON Schema value. */
export function tsType(s: JsonSchema): string {
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(' | ');
  switch (s.type) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'array':
      return `${s.items ? tsType(s.items) : 'unknown'}[]`;
    case 'object': {
      const props = s.properties ?? {};
      const req = new Set(s.required ?? []);
      const keys = Object.keys(props);
      if (keys.length === 0) return s.properties ? '{}' : 'Record<string, unknown>';
      return `{ ${keys
        .map((k) => {
          const p = props[k] as JsonSchema;
          const doc = p.description ? ` /** ${p.description}${p.default !== undefined ? ` Default ${JSON.stringify(p.default)}.` : ''} */` : '';
          return `${doc} ${k}${req.has(k) ? '' : '?'}: ${tsType(p)}`.trim();
        })
        .join('; ')} }`;
    }
  }
}

/** `api.deals.list(args: {...}): Promise<Page<Deal>>` with a doc comment. */
export function signature(ep: Endpoint): string {
  const [group, method] = ep.name.split('.');
  const hasParams = Object.keys(ep.params.properties ?? {}).length > 0;
  const allOptional = (ep.params.required ?? []).length === 0;
  const arg = hasParams ? `args${allOptional ? '?' : ''}: ${tsType(ep.params)}` : '';
  return `/** ${ep.summary} */\napi.${group}.${method}(${arg}): Promise<${ep.returns}>`;
}

/** Declarations of every named type referenced (transitively) by the given return types. */
export function referencedTypes(returnTypes: readonly string[]): string[] {
  const seen = new Set<string>();
  const queue = [...returnTypes];
  while (queue.length > 0) {
    const t = queue.shift() ?? '';
    for (const m of t.matchAll(/\b([A-Z][A-Za-z]+)\b/g)) {
      const name = m[1] ?? '';
      if (seen.has(name) || !(name in ALL_TYPES)) continue;
      seen.add(name);
      queue.push(ALL_TYPES[name] ?? '');
    }
  }
  return [...seen].sort().map((n) => ALL_TYPES[n] ?? '');
}
