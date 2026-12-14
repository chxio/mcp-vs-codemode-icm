import { ApiError, type JsonSchema } from './types.ts';

/**
 * Validate and normalise arguments against an object schema: applies defaults,
 * rejects unknown keys, wrong types, enum misses and out-of-range numbers.
 */
export function validateArgs(schema: JsonSchema, input: unknown): Record<string, unknown> {
  if (input === undefined || input === null) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) throw bad('arguments must be an object');
  const args = input as Record<string, unknown>;
  const props = schema.properties ?? {};
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(args)) {
    if (!(key in props)) throw bad(`unknown argument "${key}"; allowed: ${Object.keys(props).join(', ') || '(none)'}`);
  }
  for (const req of schema.required ?? []) {
    if (args[req] === undefined || args[req] === null) throw bad(`missing required argument "${req}"`);
  }
  for (const [key, s] of Object.entries(props)) {
    const v = args[key];
    if (v === undefined || v === null) {
      if (s.default !== undefined) out[key] = s.default;
      continue;
    }
    out[key] = checkValue(key, s, v);
  }
  return out;
}

function checkValue(key: string, s: JsonSchema, v: unknown): unknown {
  switch (s.type) {
    case 'string':
      if (typeof v !== 'string') throw bad(`"${key}" must be a string`);
      break;
    case 'integer':
    case 'number': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || Number.isNaN(n)) throw bad(`"${key}" must be a number`);
      if (s.type === 'integer' && !Number.isInteger(n)) throw bad(`"${key}" must be an integer`);
      if (s.minimum !== undefined && n < s.minimum) throw bad(`"${key}" must be ≥ ${s.minimum}`);
      if (s.maximum !== undefined && n > s.maximum) throw bad(`"${key}" must be ≤ ${s.maximum}`);
      v = n;
      break;
    }
    case 'boolean':
      if (typeof v !== 'boolean') throw bad(`"${key}" must be a boolean`);
      break;
    case 'array':
      if (!Array.isArray(v)) throw bad(`"${key}" must be an array`);
      break;
    case 'object':
      if (typeof v !== 'object' || Array.isArray(v)) throw bad(`"${key}" must be an object`);
      break;
  }
  if (s.enum && !s.enum.includes(v as string | number)) throw bad(`"${key}" must be one of: ${s.enum.join(', ')}`);
  return v;
}

function bad(message: string): ApiError {
  return new ApiError(400, 'invalid_argument', message);
}
