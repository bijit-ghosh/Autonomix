import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app.js';
import { createStore } from './store.js';

async function fixture(fn) {
  const store = createStore(':memory:');
  const server = createApp({ store }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body = {}, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try { await fn({ base, post }); } finally { await new Promise(resolve => server.close(resolve)); store.close(); }
}

test('API mutations persist, validate input, and preserve balances on rejection', () => fixture(async ({base, post}) => {
  const initial = await (await fetch(base + '/api/state')).json();
  const bad = await post('/api/agents', {name:'Bad', strategy:'Test', budget:1.5,dailyLimit:1});
  assert.equal(bad.status,400);
  assert.deepEqual(await (await fetch(base+'/api/state')).json(),initial);
  const created = await post('/api/agents',{name:'Tester',strategy:'Test',budget:10000,dailyLimit:2000});
  assert.equal(created.status,200);
  const state = await created.json();
  assert.equal(state.summary.totalBalance,initial.summary.totalBalance);
  const agent=state.agents.at(-1);
  assert.equal((await post(`/api/agents/${agent.id}/pause`)).status,200);
  const ran=await (await post('/api/simulate')).json();
  assert.equal(ran.agents.at(-1).spentToday,0);
  assert.equal((await post(`/api/agents/${agent.id}/resume`)).status,200);
  assert.equal((await post('/api/proposals/proposal-atlas/approve')).status,200);
  assert.equal((await post('/api/proposals/proposal-atlas/approve')).status,409);
}));

test('API refuses cross-origin writes and unknown resources', () => fixture(async ({base,post}) => {
  assert.equal((await post('/api/simulate',{}, {origin:'https://untrusted.example'})).status,403);
  assert.equal((await post('/api/simulate',{}, {origin:'null'})).status,403);
  assert.equal((await post('/api/simulate',{}, {origin:base})).status,200);
  assert.equal((await post('/api/agents/missing/pause')).status,404);
  assert.equal((await fetch(base+'/api/missing')).status,404);
  const badJson=await fetch(base+'/api/agents',{method:'POST',headers:{'content-type':'application/json'},body:'{'});
  assert.equal(badJson.status,400);
  const oversized=await post('/api/agents',{name:'x'.repeat(17000)});
  assert.equal(oversized.status,413);
}));

test('responses carry security headers and API responses are never cached', () => fixture(async ({base}) => {
  const res = await fetch(base + '/api/state');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
}));

test('freeze and unfreeze endpoints stop and restore simulation', () => fixture(async ({base, post}) => {
  assert.equal((await post('/api/freeze')).status, 200);
  assert.equal((await post('/api/simulate')).status, 409);
  assert.equal((await post('/api/freeze')).status, 409);
  const state = await (await post('/api/unfreeze')).json();
  assert.equal(state.summary.frozen, false);
  assert.equal((await post('/api/simulate')).status, 200);
}));
