import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import * as schemas from '../src/lib/validations/schemas';

const root = process.cwd();
const api = path.join(root, 'src/app/api');
const catalog = readFileSync('scripts/api-reference-catalog.txt', 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/)
  .filter(Boolean).map(line => {
    const [endpoint, purpose, input, output, access] = line.split('|');
    if (!endpoint || !purpose || !input || !output || access === undefined) throw new Error('Invalid catalog row: ' + line);
    return { endpoint, purpose, input, output, access };
  });
function routes(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? routes(file) : entry.name === 'route.ts' ? [file] : [];
  });
}
const discovered = new Map<string, string>();
for (const file of routes(api)) {
  const route = path.relative(api, path.dirname(file)).split(path.sep).join('/');
  if (!/^(customer|kitchen|staff|admin|orders|tables|table-sessions|restaurants|receipts|payments|split-participants|notifications|r)(\/|$)/.test(route)) continue;
  const source = readFileSync(file, 'utf8');
  const matches = [...source.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE)\b/g)];
  matches.forEach((match, index) => {
    const body = source.slice(match.index, matches[index + 1]?.index ?? source.length);
    discovered.set(match[1] + ' ' + route, body);
  });
}
const seen = new Set<string>();
for (const row of catalog) {
  if (seen.has(row.endpoint) || !discovered.has(row.endpoint)) throw new Error('Duplicate or unknown endpoint: ' + row.endpoint);
  seen.add(row.endpoint);
}
for (const key of discovered.keys()) if (!seen.has(key)) throw new Error('Undocumented endpoint: ' + key);

function accessLabel(source: string, override: string) {
  if (override && override !== 'auto') return override;
  const roles = source.match(/requireRestaurantAccess\(\s*\[([^\]]+)\]/)?.[1].match(/'(OWNER|MANAGER|KITCHEN|WAITER)'/g)
    ?.map(s => s.replaceAll("'", '')).join(', ');
  const permissions = [...new Set([...source.matchAll(/PERMISSIONS\.([A-Z_]+)/g)].map(m => m[1]))];
  return [roles ? 'Staff: ' + roles : 'Staff context', ...permissions].join(' · ');
}
function schemaName(input: string) {
  return input.replace(/^partial /, '').match(/^([a-zA-Z]+)(?: optional)?$/)?.[1];
}
type JsonShape = { type?: string | string[]; enum?: unknown[]; const?: unknown; format?: string; minimum?: number; maximum?: number;
  exclusiveMinimum?: number; additionalProperties?: JsonShape | boolean; minLength?: number; maxLength?: number; minItems?: number; maxItems?: number;
  items?: JsonShape; properties?: Record<string, JsonShape>; required?: string[]; anyOf?: JsonShape[]; default?: unknown };
function shape(s: JsonShape): string {
  return shapeValue(s) + (s.default !== undefined ? ' = ' + JSON.stringify(s.default) : '');
}
function shapeValue(s: JsonShape): string {
  if (s.enum) return s.enum.map(String).join(' / ');
  if (s.const !== undefined) return String(s.const);
  if (s.anyOf) return s.anyOf.map(shape).join(' or ');
  if (s.type === 'array') return 'array of ' + shape(s.items ?? {}) + bounds(s.minItems, s.maxItems, 'items');
  if (s.type === 'object' && !s.properties && typeof s.additionalProperties === 'object') return 'record of ' + shape(s.additionalProperties);
  if (s.type === 'object' || s.properties) return '{ ' + Object.entries(s.properties ?? {}).map(([key, val]) =>
    key + (s.required?.includes(key) ? '' : '?') + ': ' + shape(val)).join('; ') + ' }';
  return (s.format ?? (Array.isArray(s.type) ? s.type.join(' or ') : s.type) ?? 'value') +
    (s.exclusiveMinimum !== undefined ? ' (> ' + s.exclusiveMinimum + ')' : bounds(s.minimum ?? s.minLength, s.maximum ?? s.maxLength, ''));
}
function bounds(min?: number, max?: number, unit = '') {
  return min === undefined && max === undefined ? '' : ' [' + (min ?? '…') + '–' + (max ?? '…') + (unit ? ' ' + unit : '') + ']';
}
const lines = [
  '# API reference', '',
  'This reference covers the customer, kitchen, floor, admin and shared operational routes in `src/app/api`. Paths use brackets for dynamic segments. Requests and responses are JSON unless a download or multipart upload is noted.', '',
  '## Conventions', '',
  'Staff routes use the active restaurant membership. The server selects the restaurant from the current session; a client-supplied restaurant ID does not select the staff tenant. Dining operations use the joined table context. Public menu browsing can use a restaurant slug. Resource IDs in paths identify the requested resource within the applicable context.', '',
  'Access labels describe the route-level role and permission checks. Business rules may also restrict individual operations. Staff can use the account or PIN session supported by their portal. Customer operations may use an account or a joined dining session as indicated.', '',
  'Successful responses usually use HTTP 200, with 201 for creation where shown. Errors generally return `{ "error": "message" }`. Common statuses include 400 for invalid input, 401 for missing or expired context, 403 for denied access, 404 for missing resources, 409 for state conflicts, 429 for rate limits and 503 for unavailable dependencies. Individual routes may return other statuses.', '',
  '## Endpoints', '',
];
for (const section of ['customer', 'kitchen', 'staff', 'admin', 'shared', 'payments']) {
  lines.push('### ' + section[0].toUpperCase() + section.slice(1), '', '| Method and path | Purpose | Request | Success response | Access |', '|---|---|---|---|---|');
  for (const row of catalog) {
    const [method, route] = row.endpoint.split(' ');
    const prefix = route.split('/')[0];
    const group = ['customer', 'kitchen', 'staff', 'admin'].includes(prefix) ? prefix : prefix === 'payments' ? 'payments' : 'shared';
    if (group !== section) continue;
    const access = accessLabel(discovered.get(row.endpoint)!, row.access);
    lines.push('| `' + method + ' /api/' + route + '` | ' + row.purpose + ' | ' + row.input + ' | ' + row.output + ' | ' + access + ' |');
  }
  lines.push('');
}
lines.push('## Request schemas', '',
  'Named request schemas below correspond to exports in [schemas.ts](../src/lib/validations/schemas.ts). A question mark means optional. Update endpoints use partial schemas where indicated. Amounts named `Paise` are integer minor units.', '');
const names = new Set(catalog.map(row => schemaName(row.input)).filter((n): n is string => Boolean(n)));
for (const name of [...names].sort()) {
  const schema = (schemas as Record<string, unknown>)[name + 'Schema'];
  if (!schema) continue;
  const json = z.toJSONSchema(schema as z.ZodType, { unrepresentable: 'any', io: 'input' }) as JsonShape;
  lines.push('- **' + name + '** — `' + shape(json).replaceAll('`', '') + '`');
}
lines.push('', readFileSync('scripts/api-reference-examples.md', 'utf8').replace(/^\uFEFF/, '').trim(), '');
lines.push('', '## Payment and webhook notes', '',
  'The checkout routes return application payment results. The webhook accepts the provider event body with the `x-razorpay-signature` header and optionally `x-razorpay-event-id`. Deliver events through the provider integration. The synthetic fragment below illustrates event structure only and is not a signed event.', '',
  '```json', '{ "event": "payment.captured", "payload": { "payment": { "entity": { "id": "example-payment", "order_id": "example-order", "status": "captured" } } } }', '```', '',
  '## Maintaining this reference', '',
  'When changing a route or its validation, update `scripts/api-reference-catalog.txt` and the relevant schema reference, then run `npm run docs:api`. Run `npm run docs:api:check` in review to detect missing routes or stale generated documentation. Review response descriptions and conditional access manually when business rules change.', '');
const output = lines.join('\n');
const target = 'docs/API.md';
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n') !== output) {
    throw new Error('API reference is stale. Run npm run docs:api.');
  }
} else writeFileSync(target, output);

