// Builds docs/openapi.json from the two sources of truth: the routes and role checks in server/app.js,
// and the human descriptions in docs/API.md. Fails if a route has no description, so code and docs cannot drift.
// Usage: node scripts/build-openapi.mjs          writes docs/openapi.json
//        node scripts/build-openapi.mjs --check  exits 1 if docs/openapi.json is out of date
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];
const ROLES = ['viewer', 'auditor', 'operator', 'owner'];

/** Every route registered in server/app.js, with the minimum role its handler checks. */
export function routesFromCode(code) {
  const out = [];
  for (const m of code.matchAll(/app\.(get|post|patch|put|delete)\('\/api(\/[^']*)'(.*)/g)) {
    const role = m[3].match(/need\('(\w+)'\)|act\('(\w+)'/);
    // A handler may check the role itself in its first lines (for example /metrics also takes a token).
    const inline = role ? null : code.slice(m.index, m.index + 600).split('\n').slice(0, 4).join('\n').match(/hasRole\(req\.principal\.role, '(\w+)'\)/);
    out.push({ method: m[1].toUpperCase(), path: m[2], role: role ? (role[1] || role[2]) : inline ? inline[1] : 'public', interactive: /\binteractive\b/.test(m[3]) });
  }
  return out;
}

const shape = path => path.replace(/\?.*$/, '').replace(/:\w+/g, ':_');

/** Rows of the tables in docs/API.md: method(s), path(s), the role column if any, the purpose and the section. */
export function rowsFromDocs(md) {
  const rows = new Map();
  let section = 'General', version = null;
  for (const line of md.split('\n')) {
    const v = line.match(/^# HTTP API \(v([\d.]+)\)/); if (v) version = v[1];
    const h = line.match(/^## (.+)/); if (h) { section = h[1].trim(); continue; }
    const cells = line.split('|').map(c => c.trim());
    if (cells.length < 5) continue;
    const methods = cells[1].split('/').map(x => x.trim()).filter(x => METHODS.includes(x));
    if (!methods.length) continue;
    const hasRole = cells.length >= 6;
    const role = hasRole ? cells[3] : null, purpose = (hasRole ? cells[4] : cells[3]).replace(/`/g, '');
    let base = null;
    for (const p of [...cells[2].matchAll(/`([^`]+)`/g)].map(x => x[1])) {
      if (!p.startsWith('/')) continue;
      const path = base === null ? p : `${base.replace(/\?.*$/, '').replace(/\/[^/]+$/, '')}${p}`;
      if (base === null) base = p;
      for (const method of methods) rows.set(`${method} ${shape(path)}`, { role, purpose, section });
    }
  }
  return { rows, version };
}

export function buildSpec(code, md, pkgVersion) {
  const { rows } = rowsFromDocs(md);
  const missing = [], wrongRole = [], operations = {};
  for (const r of routesFromCode(code)) {
    const doc = rows.get(`${r.method} ${shape(r.path)}`);
    if (!doc) { missing.push(`${r.method} /api${r.path}`); continue; }
    const documented = doc.role?.match(/^(viewer|auditor|operator|owner)\b/)?.[1];
    if (documented && documented !== r.role) wrongRole.push(`${r.method} /api${r.path}: docs say ${documented}, the server checks ${r.role}`);
    const params = [...r.path.matchAll(/:(\w+)/g)].map(m => m[1]);
    const oaPath = `/api${r.path.replace(/:(\w+)/g, '{$1}')}`;
    const op = {
      tags: [doc.section],
      summary: doc.purpose.length > 120 ? `${doc.purpose.slice(0, 117)}…` : doc.purpose,
      description: [/[.!?)]$/.test(doc.purpose) ? doc.purpose : `${doc.purpose}.`, doc.role ? `Access: ${doc.role}.` : null, r.interactive ? 'Signed-in people only; API keys are refused.' : null].filter(Boolean).join(' '),
      operationId: `${r.method.toLowerCase()}${r.path.replace(/[:.-]/g, '/').split('/').filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join('')}`,
      'x-autonomix-role': r.role,
      security: ROLES.includes(r.role) ? (r.interactive ? [{ session: [] }] : [{ session: [] }, { apiKey: [] }]) : [],
      ...(params.length ? { parameters: params.map(name => ({ name, in: 'path', required: true, schema: { type: 'string' } })) } : {}),
      ...(['POST', 'PATCH', 'PUT'].includes(r.method) ? { requestBody: { required: false, content: { 'application/json': { schema: { type: 'object' } } } } } : {}),
      responses: {
        [r.method === 'POST' && /^\/(agents|proposals|contracts|jobs|retainers|users|api-keys|checkpoints)$/.test(r.path) ? '201' : '200']: { description: 'Success. The body shape is described in docs/API.md.' },
        ...(ROLES.includes(r.role) ? { 401: { $ref: '#/components/responses/Error' }, 403: { $ref: '#/components/responses/Error' } } : {}),
        default: { $ref: '#/components/responses/Error' },
      },
    };
    (operations[oaPath] ||= {})[r.method.toLowerCase()] = op;
  }
  if (wrongRole.length) throw new Error(`docs/API.md names the wrong role for:\n  ${wrongRole.join('\n  ')}`);
  if (missing.length) throw new Error(`Routes in server/app.js with no row in docs/API.md:\n  ${missing.join('\n  ')}`);
  const paths = Object.fromEntries(Object.keys(operations).sort().map(p => [p, operations[p]]));
  return {
    openapi: '3.1.0',
    info: { title: 'Autonomix HTTP API', version: pkgVersion, license: { name: 'MIT', identifier: 'MIT' },
      description: 'Generated from server/app.js (routes and roles) and docs/API.md (descriptions) by scripts/build-openapi.mjs. Money is integer USD cents. `x-autonomix-role` is the minimum role the server checks; roles rank viewer < auditor < operator < owner. Request and response shapes are described in docs/API.md.' },
    servers: [{ url: '/' }],
    components: {
      securitySchemes: {
        session: { type: 'apiKey', in: 'cookie', name: 'ax_session', description: 'Browser session (HttpOnly, SameSite=Strict).' },
        apiKey: { type: 'http', scheme: 'bearer', description: 'API key `axk_…`; viewer, auditor or operator only.' },
      },
      schemas: { Error: { type: 'object', required: ['error'], properties: { error: { type: 'string' }, requestId: { type: 'string' }, details: { type: 'object' } } } },
      responses: { Error: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
    },
    paths,
  };
}

export function render() {
  const read = f => readFileSync(join(root, f), 'utf8');
  return `${JSON.stringify(buildSpec(read('server/app.js'), read('docs/API.md'), JSON.parse(read('package.json')).version), null, 2)}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = join(root, 'docs/openapi.json');
  const text = render();
  if (process.argv.includes('--check')) {
    let current = '';
    try { current = readFileSync(out, 'utf8'); } catch { /* missing */ }
    if (current !== text) { process.stderr.write('docs/openapi.json is out of date. Run: npm run openapi\n'); process.exit(1); }
    process.stdout.write('docs/openapi.json is up to date.\n');
  } else { writeFileSync(out, text); process.stdout.write(`Wrote docs/openapi.json (${Object.keys(JSON.parse(text).paths).length} paths).\n`); }
}
