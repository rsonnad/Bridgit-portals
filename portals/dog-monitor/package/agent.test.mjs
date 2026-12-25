// The managing agent's client against a stand-in for the device and cloud APIs (request and reply shapes from the
// client's AppletModule.kt and the backend's pages.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DogMonitor, ApiError } from './agent/dog-monitor.mjs';

const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url), 'utf8'));
const REVIEW = { status: 'unavailable', reason: 'test' };

function world({ config = {}, rows = 3, cameras = [{ id: 'lan:1', name: 'Tapo Cam Dog' }], lanStatus = 200, pageRevision = null } = {}) {
  const calls = [], id = 'ai0123456789abcd', full = { ...pkg.defaults, ...config };
  const all = Array.from({ length: rows }, (_, i) => ({ id: `row${i}`, at: i, by: { type: 'flow' }, kind: 'bowl', outcome: 'done' }));
  const episodes = Array.from({ length: 130 }, (_, i) => ['resting', i * 1000, i * 1000 + 500, 2]);
  const fetchImpl = async (url, init) => {
    const u = new URL(url), body = init.body ? JSON.parse(init.body) : null, path = u.pathname;
    calls.push({ method: init.method, host: u.host, path, body, headers: init.headers });
    const reply = (b, status = 200) => new Response(JSON.stringify(b), { status });
    const entry = { id, package_id: 'dog-monitor', version: pkg.version, status: 'active', lifecycle: { state: 'running' }, config: full, budget: { day_usd: 1 } };
    if (path === '/v1/applets/installed') return reply({ installed: [{ id: 'other', package_id: 'flora' }, entry], pending: [] });
    if (path === '/v1/lan-cameras') return lanStatus === 200 ? reply({ cameras }) : reply({ error: 'capability_disabled' }, lanStatus);
    if (path.endsWith('/development')) return reply({ instance_id: id, revision: 7, package: pkg, config: full });
    if (path.endsWith('/data')) return reply({ watch_tallies: [{ id: 'main', available: true, counts: { episodes: 130 } }], tables: [{ id: 'checks', count: rows }] });
    if (path.endsWith('/tables/checks/rows')) {
      const from = u.searchParams.get('since') ? all.findIndex(r => r.id === u.searchParams.get('since')) + 1 : 0, items = all.slice(from, from + 200);
      return reply({ items, count: rows, next: from + 200 < rows ? items.at(-1).id : null });
    }
    if (path.endsWith('/data/tallies/main')) { const o = Number(u.searchParams.get('offset')); return reply({ section: 'episodes', items: episodes.slice(o, o + 100), count: 130, next: o + 100 < 130 ? o + 100 : null }); }
    if (path.endsWith('/update')) return body.practice_review ? reply({ status: 'awaiting_owner', pending_id: 'p1' }) : reply({ status: 'needs_practice_review' });
    if (path.endsWith('/pause')) return reply({ ...entry, lifecycle: { state: body.paused ? 'pausing' : 'starting' } });
    if (path.includes('/pages/')) return init.method === 'GET' ? pageRevision === null ? reply({ error: 'not_found' }, 404) : reply({ revision: pageRevision }) : reply({ result: 'awaiting_owner' }, 202);
    return reply({ error: 'not_found', message: 'No endpoint' }, 404);
  };
  return { calls, monitor: new DogMonitor({ device: { url: 'http://phone.test:8080', key: 'device-key' }, cloud: { url: 'https://cloud.test/', key: 'cloud-key' }, fetchImpl }) };
}

test('status, history and topology only read', async () => {
  const { calls, monitor } = world({ rows: 450, config: { monitor_camera: 'lan:1', bowl_camera: 'lan:1' } });
  const s = await monitor.status();
  assert.equal(s.last_check.id, 'row449');
  assert.match(s.notes[0], /save the position named bowl/);
  assert.deepEqual((await monitor.checks(2)).map(r => r.id), ['row449', 'row448']);
  const e = await monitor.episodes();
  assert.equal(e.length, 130); assert.equal(e[0].start, new Date(129000).toISOString());
  const cam = (await monitor.topology()).nodes.find(n => n.ref === 'lan:1');
  assert.equal(cam.name, 'Tapo Cam Dog'); assert.equal(cam.role, 'Watches the dog. Sees the bowl');
  assert.ok(calls.every(c => c.method === 'GET'));
});

test('a plan says what changes and which counts restart, and sends nothing', async () => {
  const { calls, monitor } = world();
  const p = await monitor.plan({ meal_deadline: '19:00', interval_s: 10, keep_photos: true });
  assert.deepEqual(p.changed.map(c => c.key), ['meal_deadline', 'keep_photos']);
  assert.deepEqual(p.restarts, ['camera counts']);
  assert.ok(calls.every(c => c.method === 'GET'));
});

test('settings are proposed whole, against the revision read, and reported as waiting', async () => {
  const { calls, monitor } = world({ config: { interval_s: 60 } });
  const out = await monitor.configure({ microphones: [] }, { intent: 'No listening', review: REVIEW });
  assert.equal(out.status, 'awaiting_owner'); assert.deepEqual(out.restarts, ['sound counts']);
  const { body, headers } = calls.at(-1);
  assert.deepEqual(body.config, { ...pkg.defaults, interval_s: 60, microphones: [] });
  assert.equal(body.change.expected_revision, 7); assert.equal(body.change.intent, 'No listening');
  assert.deepEqual(body.package, pkg);
  assert.ok(headers['idempotency-key']);
});

test('nothing is sent for a bad, empty or unexplained change', async () => {
  const { calls, monitor } = world();
  await assert.rejects(monitor.configure({ interval_s: 1 }, { intent: 'x', review: REVIEW }), /interval_s must be 10 to 3600/);
  await assert.rejects(monitor.configure({ colour: 'red' }, { intent: 'x', review: REVIEW }), /isn't a setting/);
  await assert.rejects(monitor.configure({ interval_s: 20 }, { intent: ' ', review: REVIEW }), /Say why/);
  await assert.rejects(monitor.configure({ interval_s: 20 }, { intent: 'x' }), /practice review/);
  assert.equal((await monitor.configure({ interval_s: 10 }, { intent: 'x', review: REVIEW })).status, 'unchanged');
  assert.ok(calls.every(c => c.method === 'GET'));
});

test('each key goes only to its own address, and errors never carry it', async () => {
  const { calls, monitor } = world({ pageRevision: 4 });
  assert.equal((await monitor.sendPage('Kitchen tablet')).result, 'awaiting_owner');
  for (const c of calls) assert.equal(c.headers.authorization, c.host === 'cloud.test' ? 'Bearer cloud-key' : 'Bearer device-key');
  const put = calls.at(-1);
  assert.equal(put.path, '/v1/applets/installed/pkg.dog-monitor/pages/dog-monitor'); assert.equal(put.body.expected_revision, 4);
  assert.match(JSON.stringify(put.body.definition), /Kitchen tablet/);
  await assert.rejects(monitor.get('/nope'), e => e instanceof ApiError && e.status === 404 && !/device-key/.test(e.message + e.stack));
});

test('camera names are optional; a missing applet is said plainly', async () => {
  const { monitor } = world({ lanStatus: 403, config: { monitor_camera: 'lan:1' } });
  assert.equal((await monitor.topology()).nodes.find(n => n.ref === 'lan:1').name, 'lan:1');
  const none = new DogMonitor({ device: { url: 'http://x', key: 'k' }, fetchImpl: async () => new Response('{"installed":[]}') });
  await assert.rejects(none.status(), /isn’t installed/);
});
