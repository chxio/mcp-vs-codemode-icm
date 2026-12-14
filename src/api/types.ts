import type { CalculationResult } from '../plan/engine.ts';
import type { Dataset, Payee } from '../plan/types.ts';

/** A small JSON Schema subset: enough for MCP inputSchema and our own validation. */
export interface JsonSchema {
  type: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';
  description?: string;
  enum?: readonly (string | number)[];
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  items?: JsonSchema;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  additionalProperties?: boolean;
}

export interface ApiContext {
  ds: Dataset;
  calc: CalculationResult;
  payees: Map<string, Payee>;
}

export interface Endpoint {
  /** Dotted method name, e.g. `deals.list`. MCP tool name is `deals_list`. */
  name: string;
  group: string;
  summary: string;
  params: JsonSchema;
  /** TypeScript return type expression for Code Mode, e.g. `Page<Deal>`. */
  returns: string;
  /** Core endpoints carry the FY2027 domain; padding endpoints model the rest of an enterprise ICM API. */
  core: boolean;
  handler: (args: Record<string, unknown>, ctx: ApiContext) => unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface Page<T> {
  data: T[];
  page: number;
  page_size: number;
  total: number;
  has_more: boolean;
}
