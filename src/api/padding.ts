/**
 * The rest of an enterprise ICM API surface: admin, audit, workflow, integrations, FY2028
 * planning and so on. Real ICM platforms expose hundreds of endpoints; a classic MCP server
 * that mirrors such an API pays for every one of them in context.
 *
 * These endpoints are real and callable (deterministic reads, read-only rejections for writes),
 * but none of them can answer the benchmark tasks, which only need FY2027 core data.
 */
import { ApiError, type Endpoint, type JsonSchema } from './types.ts';

interface Family {
  group: string;
  noun: string;
  plural: string;
  about: string;
  fields: Record<string, JsonSchema>;
}

const s = (description: string): JsonSchema => ({ type: 'string', description });
const n = (description: string): JsonSchema => ({ type: 'number', description });
const b = (description: string): JsonSchema => ({ type: 'boolean', description });

const FAMILIES: Family[] = [
  { group: 'audit', noun: 'audit event', plural: 'audit events', about: 'immutable record of user and system actions', fields: { actor: s('User or service id'), action: s('Action name'), object_type: s('Type of object changed'), occurred_at: s('ISO timestamp') } },
  { group: 'users', noun: 'user', plural: 'users', about: 'platform login accounts', fields: { email: s('Login email'), display_name: s('Full name'), locale: s('BCP-47 locale'), active: b('Can sign in') } },
  { group: 'roles', noun: 'role', plural: 'roles', about: 'permission bundles assigned to users', fields: { name: s('Role name'), permissions: s('Comma-separated permission keys'), built_in: b('System role') } },
  { group: 'workflows', noun: 'workflow', plural: 'workflows', about: 'approval workflows for plan documents and adjustments', fields: { name: s('Workflow name'), trigger: s('Event that starts it'), steps: n('Number of approval steps') } },
  { group: 'approvals', noun: 'approval request', plural: 'approval requests', about: 'pending and completed approval tasks', fields: { workflow_id: s('Workflow id'), assignee: s('Approver user id'), state: s('pending | approved | rejected') } },
  { group: 'disputes', noun: 'dispute', plural: 'disputes', about: 'payee inquiries about credits or statements', fields: { payee_id: s('Payee raising the dispute'), subject: s('Short subject'), state: s('open | resolved') } },
  { group: 'documents', noun: 'plan document', plural: 'plan documents', about: 'signed plan documents and acknowledgements', fields: { payee_id: s('Payee id'), template_id: s('Template id'), signed_at: s('ISO timestamp') } },
  { group: 'templates', noun: 'statement template', plural: 'statement templates', about: 'layouts for payee commission statements', fields: { name: s('Template name'), format: s('pdf | html'), locale: s('BCP-47 locale') } },
  { group: 'imports', noun: 'data import', plural: 'data imports', about: 'batch loads from CRM, HRIS and ERP feeds', fields: { source: s('Source system'), file_name: s('Uploaded file'), rows: n('Row count') } },
  { group: 'exports', noun: 'data export', plural: 'data exports', about: 'scheduled extracts to payroll and finance', fields: { target: s('Target system'), format: s('csv | parquet'), schedule: s('Cron expression') } },
  { group: 'webhooks', noun: 'webhook', plural: 'webhooks', about: 'outbound event subscriptions', fields: { url: s('HTTPS endpoint'), events: s('Comma-separated event names'), enabled: b('Delivering') } },
  { group: 'integrations', noun: 'integration', plural: 'integrations', about: 'connections to Salesforce, Workday, NetSuite and others', fields: { provider: s('Provider name'), status: s('connected | error'), last_sync: s('ISO timestamp') } },
  { group: 'apikeys', noun: 'API key', plural: 'API keys', about: 'service credentials (secrets are never returned)', fields: { label: s('Key label'), scopes: s('Comma-separated scopes'), expires_at: s('ISO date') } },
  { group: 'jobs', noun: 'background job', plural: 'background jobs', about: 'long-running platform jobs', fields: { kind: s('Job kind'), state: s('queued | running | done | failed'), progress: n('0–100') } },
  { group: 'schedules', noun: 'schedule', plural: 'schedules', about: 'recurring job schedules', fields: { job_kind: s('Job kind'), cron: s('Cron expression'), timezone: s('IANA zone') } },
  { group: 'notifications', noun: 'notification', plural: 'notifications', about: 'in-app and email notifications to payees', fields: { recipient: s('User id'), channel: s('email | in_app'), template: s('Template key') } },
  { group: 'territories', noun: 'territory', plural: 'territories', about: 'FY2028 territory design (planning only)', fields: { name: s('Territory name'), region: s('Region'), accounts: n('Account count') } },
  { group: 'forecasts', noun: 'forecast', plural: 'forecasts', about: 'FY2028 bookings forecasts (planning only)', fields: { scenario: s('Scenario name'), total: n('Forecast USD'), owner: s('Owner user id') } },
  { group: 'scenarios', noun: 'quota scenario', plural: 'quota scenarios', about: 'FY2028 quota-setting scenarios (planning only)', fields: { name: s('Scenario name'), growth_pct: n('Planned growth'), locked: b('Locked for edits') } },
  { group: 'currencies', noun: 'exchange rate', plural: 'exchange rates', about: 'FX rates for multi-currency statements', fields: { from: s('ISO currency'), to: s('ISO currency'), rate: n('Rate') } },
  { group: 'calendars', noun: 'holiday calendar', plural: 'holiday calendars', about: 'payroll holiday calendars by country', fields: { country: s('ISO country'), year: n('Year'), days: n('Holiday count') } },
  { group: 'costcenters', noun: 'cost center', plural: 'cost centers', about: 'finance cost centers for accrual posting', fields: { code: s('Cost center code'), owner: s('Owner'), gl_account: s('GL account') } },
  { group: 'orgunits', noun: 'org unit', plural: 'org units', about: 'HR organisation units', fields: { name: s('Unit name'), parent_id: s('Parent unit'), head: s('Unit head user id') } },
  { group: 'customfields', noun: 'custom field', plural: 'custom fields', about: 'tenant-defined attributes on objects', fields: { object_type: s('Object type'), key: s('Field key'), data_type: s('string | number | date') } },
  { group: 'tags', noun: 'tag', plural: 'tags', about: 'labels attached to objects', fields: { label: s('Tag label'), color: s('Hex colour'), usage: n('Times used') } },
  { group: 'comments', noun: 'comment', plural: 'comments', about: 'discussion threads on objects', fields: { object_id: s('Object id'), author: s('User id'), body: s('Text') } },
  { group: 'attachments', noun: 'attachment', plural: 'attachments', about: 'files attached to objects', fields: { object_id: s('Object id'), file_name: s('File name'), bytes: n('Size') } },
  { group: 'accruals', noun: 'accrual run', plural: 'accrual runs', about: 'finance accrual postings (ASC 606 commission capitalisation)', fields: { period: s('Fiscal period'), amount: n('USD'), posted: b('Posted to GL') } },
  { group: 'sandbox', noun: 'sandbox', plural: 'sandboxes', about: 'test environments copied from production', fields: { name: s('Sandbox name'), source_snapshot: s('Snapshot id'), expires_at: s('ISO date') } },
  { group: 'features', noun: 'feature flag', plural: 'feature flags', about: 'tenant feature toggles', fields: { key: s('Flag key'), enabled: b('On'), rollout_pct: n('0–100') } },
  { group: 'reports', noun: 'saved report definition', plural: 'saved report definitions', about: 'layouts of saved dashboards (definitions only, no FY2027 figures)', fields: { title: s('Report title'), owner: s('Owner user id'), shared: b('Shared with tenant') } },
  { group: 'surveys', noun: 'enablement survey', plural: 'enablement surveys', about: 'plan-understanding surveys sent to payees', fields: { title: s('Survey title'), sent: n('Recipients'), responses: n('Responses') } },
];

interface Verb {
  key: string;
  summary: (f: Family) => string;
  params: (f: Family) => Record<string, JsonSchema>;
  required: (f: Family) => string[];
  returns: (f: Family) => string;
  write: boolean;
}

const idParam = (f: Family): Record<string, JsonSchema> => ({ id: s(`${cap(f.noun)} id`) });
const pageParams: Record<string, JsonSchema> = {
  page: { type: 'integer', minimum: 1, default: 1, description: 'Page number' },
  page_size: { type: 'integer', minimum: 1, maximum: 100, default: 25, description: 'Items per page' },
};

/** Verbs in tier order: the first tiers are the ones most APIs expose for every resource. */
const VERBS: Verb[] = [
  { key: 'list', summary: (f) => `List ${f.plural} (${f.about}). Paginated.`, params: () => ({ ...pageParams, q: s('Free-text filter') }), required: () => [], returns: (f) => `Page<${typeName(f)}>`, write: false },
  { key: 'get', summary: (f) => `Get one ${f.noun} by id.`, params: idParam, required: () => ['id'], returns: typeName, write: false },
  { key: 'create', summary: (f) => `Create a ${f.noun}.`, params: (f) => ({ ...f.fields }), required: (f) => [Object.keys(f.fields)[0] ?? 'name'], returns: typeName, write: true },
  { key: 'update', summary: (f) => `Update fields of a ${f.noun}.`, params: (f) => ({ ...idParam(f), ...f.fields }), required: () => ['id'], returns: typeName, write: true },
  { key: 'delete', summary: (f) => `Delete a ${f.noun}.`, params: idParam, required: () => ['id'], returns: () => '{ deleted: boolean }', write: true },
  { key: 'search', summary: (f) => `Search ${f.plural} by field values.`, params: (f) => ({ ...f.fields, ...pageParams }), required: () => [], returns: (f) => `Page<${typeName(f)}>`, write: false },
  { key: 'count', summary: (f) => `Count ${f.plural} matching a filter.`, params: () => ({ q: s('Free-text filter') }), required: () => [], returns: () => '{ count: number }', write: false },
  { key: 'export', summary: (f) => `Start an export of ${f.plural} to CSV.`, params: () => ({ q: s('Free-text filter'), format: { type: 'string', enum: ['csv', 'xlsx'], description: 'File format' } }), required: () => [], returns: () => '{ job_id: string }', write: false },
  { key: 'history', summary: (f) => `Get the change history of a ${f.noun}.`, params: (f) => ({ ...idParam(f), ...pageParams }), required: () => ['id'], returns: () => 'Page<{ at: string; actor: string; change: string }>', write: false },
  { key: 'archive', summary: (f) => `Archive a ${f.noun}.`, params: idParam, required: () => ['id'], returns: typeName, write: true },
  { key: 'restore', summary: (f) => `Restore an archived ${f.noun}.`, params: idParam, required: () => ['id'], returns: typeName, write: true },
  { key: 'clone', summary: (f) => `Clone a ${f.noun}.`, params: (f) => ({ ...idParam(f), name: s('Name for the copy') }), required: () => ['id'], returns: typeName, write: true },
  { key: 'bulk_update', summary: (f) => `Update many ${f.plural} at once.`, params: () => ({ ids: { type: 'array', items: s('Id'), description: 'Ids to update' }, patch: { type: 'object', description: 'Fields to set' } }), required: () => ['ids', 'patch'], returns: () => '{ updated: number }', write: true },
  { key: 'validate', summary: (f) => `Validate a ${f.noun} payload without saving.`, params: (f) => ({ ...f.fields }), required: () => [], returns: () => '{ valid: boolean; errors: string[] }', write: false },
  { key: 'permissions', summary: (f) => `Get who can view or edit a ${f.noun}.`, params: idParam, required: () => ['id'], returns: () => '{ viewers: string[]; editors: string[] }', write: false },
  { key: 'watch', summary: (f) => `Subscribe the caller to changes on a ${f.noun}.`, params: idParam, required: () => ['id'], returns: () => '{ watching: boolean }', write: true },
];

function typeName(f: Family): string {
  return f.noun.split(/\s+/).map(cap).join('').replace(/[^A-Za-z]/g, '');
}

function cap(x: string): string {
  return x.charAt(0).toUpperCase() + x.slice(1);
}

function sampleRecord(f: Family, i: number): Record<string, unknown> {
  const rec: Record<string, unknown> = { id: `${f.group.toUpperCase().slice(0, 4)}-${String(i).padStart(4, '0')}` };
  for (const [k, sch] of Object.entries(f.fields)) {
    rec[k] = sch.type === 'number' ? (i * 37) % 100 : sch.type === 'boolean' ? i % 2 === 0 : `${k}-${i}`;
  }
  return rec;
}

function makeEndpoint(f: Family, v: Verb): Endpoint {
  const name = `${f.group}.${v.key}`;
  return {
    name,
    group: f.group,
    summary: v.summary(f),
    params: { type: 'object', properties: v.params(f), required: v.required(f), additionalProperties: false },
    returns: v.returns(f),
    core: false,
    handler: (args) => {
      if (v.write) throw new ApiError(403, 'read_only_environment', `${name} is disabled: this benchmark tenant is read-only.`);
      if (v.key === 'get' || v.key === 'permissions') return v.key === 'get' ? sampleRecord(f, 1) : { viewers: ['admin'], editors: ['admin'] };
      if (v.key === 'count') return { count: 3 };
      if (v.key === 'export') return { job_id: `JOB-${f.group.toUpperCase()}-EXPORT-1` };
      if (v.key === 'validate') return { valid: true, errors: [] };
      if (v.key === 'history') return { data: [{ at: '2027-01-05T10:00:00Z', actor: 'admin', change: 'created' }], page: 1, page_size: 25, total: 1, has_more: false };
      const data = [1, 2, 3].map((i) => sampleRecord(f, i));
      void args;
      return { data, page: 1, page_size: 25, total: data.length, has_more: false };
    },
  };
}

/** All padding endpoints in tier order (list+get of every family first, then create, …). */
export const PADDING_ENDPOINTS: Endpoint[] = VERBS.flatMap((v) => FAMILIES.map((f) => makeEndpoint(f, v)));

export const PADDING_TYPES: Record<string, string> = Object.fromEntries(
  FAMILIES.map((f) => [
    typeName(f),
    `interface ${typeName(f)} { id: string; ${Object.entries(f.fields)
      .map(([k, sch]) => `${k}: ${sch.type === 'number' ? 'number' : sch.type === 'boolean' ? 'boolean' : 'string'}`)
      .join('; ')} }`,
  ]),
);
