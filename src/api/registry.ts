import { calculate } from '../plan/engine.ts';
import { indexPayees } from '../plan/engine.ts';
import type { Dataset } from '../plan/types.ts';
import { CORE_ENDPOINTS, TYPE_DECLARATIONS } from './core.ts';
import { PADDING_ENDPOINTS, PADDING_TYPES } from './padding.ts';
import { ApiError, type ApiContext, type Endpoint } from './types.ts';
import { validateArgs } from './validate.ts';

export const MAX_TOOLS = CORE_ENDPOINTS.length + PADDING_ENDPOINTS.length;
export const MIN_TOOLS = CORE_ENDPOINTS.length;

/**
 * The API surface for a given size: all core endpoints, then padding endpoints in tier order
 * until `toolCount` is reached. The same surface backs both MCP modes.
 */
export function buildSurface(toolCount: number): Endpoint[] {
  if (!Number.isInteger(toolCount) || toolCount < MIN_TOOLS || toolCount > MAX_TOOLS) {
    throw new RangeError(`toolCount must be an integer from ${MIN_TOOLS} to ${MAX_TOOLS}, got ${toolCount}`);
  }
  return [...CORE_ENDPOINTS, ...PADDING_ENDPOINTS.slice(0, toolCount - CORE_ENDPOINTS.length)];
}

export const ALL_TYPES: Record<string, string> = { ...TYPE_DECLARATIONS, ...PADDING_TYPES };

export function makeContext(ds: Dataset): ApiContext {
  return { ds, calc: calculate(ds), payees: indexPayees(ds) };
}

export type CallOutcome = { ok: true; value: unknown } | { ok: false; error: { status: number; code: string; message: string } };

/** Validate arguments and run a handler. Never throws: errors come back as values. */
export function invoke(ep: Endpoint, args: unknown, ctx: ApiContext): CallOutcome {
  try {
    const clean = validateArgs(ep.params, args);
    return { ok: true, value: ep.handler(clean, ctx) };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: { status: e.status, code: e.code, message: e.message } };
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, error: { status: 500, code: 'internal', message } };
  }
}

export function toolName(ep: Endpoint): string {
  return ep.name.replace(/\./g, '_');
}
