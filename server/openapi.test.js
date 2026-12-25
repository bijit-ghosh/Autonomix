// The OpenAPI document is generated from the routes and role checks in server/app.js and the
// descriptions in docs/API.md. These tests keep all three in step, and check the metrics token.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render, routesFromCode, buildSpec } from '../scripts/build-openapi.mjs';
import { createApp } from './app.js';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('docs/openapi.json is current: regenerate it with npm run openapi after changing routes or docs/API.md', () => {
  assert.equal(read('docs/openapi.json'), render());
});

test('every route is in the spec with the role the server enforces', () => {
  const spec = JSON.parse(read('docs/openapi.json'));
  const routes = routesFromCode(read('server/app.js'));
  assert.ok(routes.length >= 90);
  for (const r of routes) {
    const op = spec.paths[`/api${r.path.replace(/:(\w+)/g, '{$1}')}`]?.[r.method.toLowerCase()];
    assert.ok(op, `${r.method} ${r.path} is missing from the spec`);
    assert.equal(op['x-autonomix-role'], r.role);
    assert.equal(op.security.length === 0, r.role === 'public', `${r.method} ${r.path}: security must match its role`);
  }
  assert.equal(spec.info.version, JSON.parse(read('package.json')).version);
  // Owner-only recovery routes refuse API keys, and say so.
  assert.deepEqual(spec.paths['/api/users/{id}/reset-2fa'].post.security, [{ session: [] }]);
});

test('the generator refuses an undocumented route and a role the docs get wrong', () => {
  const md = read('docs/API.md');
  assert.throws(() => buildSpec(`${read('server/app.js')}\n  app.get('/api/secret-thing', need('owner'), handler);`, md, '0'), /no row in docs\/API\.md:\n {2}GET \/api\/secret-thing/);
  const wrong = md.replace('| GET | `/audit/verify` | auditor |', '| GET | `/audit/verify` | viewer |');
  assert.throws(() => buildSpec(read('server/app.js'), wrong, '0'), /GET \/api\/audit\/verify: docs say viewer, the server checks auditor/);
});

test('metrics: an auditor session or the exact token; anything else is refused', async () => {
  const store = createStore(':memory:');
  const runtime = createRuntime({ store });
  const server = createApp({ store, runtime, config: { metricsToken: 'scrape-token-1234567890' } }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/metrics`;
  try {
    assert.equal((await fetch(url)).status, 401);
    for (const wrong of ['scrape-token-123456789', 'scrape-token-12345678901', 'x', '']) assert.equal((await fetch(url, { headers: { authorization: `Bearer ${wrong}` } })).status, 401, wrong);
    const ok = await fetch(url, { headers: { authorization: 'Bearer scrape-token-1234567890' } });
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /autonomix_http_requests_total \d+/);
  } finally { await runtime.idle(); await new Promise(resolve => server.close(resolve)); store.close(); }
});

test('the server reports the same version as package.json', async () => {
  const { VERSION } = await import('./app.js');
  assert.equal(VERSION, JSON.parse(read('package.json')).version);
});
