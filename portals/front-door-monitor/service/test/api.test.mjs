// The REST API and the bridge the card uses, over HTTP. Pictures go through a real ffmpeg.
import assert from 'node:assert/strict';
import test from 'node:test';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRIVE, PORCH, setup } from './helpers.mjs';
import { createServer } from '../lib/server.mjs';
import { FIELDS } from '../lib/config.mjs';
import * as jpeg from '../lib/jpeg.mjs';

const PAGE = fileURLToPath(new URL('../../web/index.html', import.meta.url));
const listen = async (t, s) => { await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => { s.close(); s.closeAllConnections(); }); return `http://127.0.0.1:${s.address().port}`; };
async function api(t, opts) {
  const w = await setup(t, opts), url = await listen(t, createServer(w.m, { page: PAGE }));
  const keys = { view: w.m.db.addAccess('Reader', 'view', w.t).token, configure: w.m.db.addAccess('Agent', 'configure', w.t).token };
  w.call = async (method, path, body, key = keys.configure) => { const r = await fetch(url + path, { method, headers: { ...(key ? { authorization: 'Bearer ' + key } : {}) }, body: body && JSON.stringify(body) }); const type = r.headers.get('content-type'); return { status: r.status, type, body: type.startsWith('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }; };
  w.bridge = async (op, args, key) => (await w.call('POST', '/v1/bridge', { applet: 'x', flow: 'card', sent_at: 'now', phone: 'P', op, ...(args ? { args: JSON.stringify(args) } : {}) }, key)).body;
  return Object.assign(w, { keys, url });
}

test('access: a key is needed, a view key cannot change anything, guessing is slowed, the page loads without one', async t => {
  const w = await api(t);
  assert.equal((await w.call('GET', '/v1/status', null, '')).status, 401);
  assert.equal((await w.call('GET', '/v1/status', null, w.keys.view)).status, 200);
  for (const [m, p, b] of [['PATCH', '/v1/config', { set: {} }], ['POST', '/v1/cameras', PORCH], ['PUT', '/v1/secrets/vision_token', { value: 'x' }], ['GET', '/v1/changes'], ['POST', '/v1/test/greeting', {}]]) assert.equal((await w.call(m, p, b, w.keys.view)).status, 403, p);
  assert.equal((await w.bridge('config_set', { set: {} }, w.keys.view)).error, 'forbidden');
  const page = await fetch(w.url + '/'); assert.equal(page.status, 200); assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal((await w.call('GET', '/health', null, '')).body.ok, true);
  for (let i = 0; i < 25; i++) await w.call('GET', '/v1/status', null, 'wrong');
  assert.equal((await w.call('GET', '/v1/status', null, 'wrong')).status, 429);
});

test('an agent can find, read and set everything; settings survive a round trip; bad values change nothing', async t => {
  const w = await api(t), d = (await w.call('GET', '/v1')).body;
  const paths = (f, at = '') => Object.entries(f).flatMap(([k, v]) => typeof v.check === 'function' ? [at + k] : paths(v, at + k + '.'));
  assert.deepEqual(d.settings.map(s => s.field), paths(FIELDS));
  for (const need of ['status', 'cameras', 'events', 'event', 'photo', 'config', 'config_set', 'camera_add', 'secret_set']) assert.ok(d.operations.some(o => o.name === need), need);
  const c = (await w.call('GET', '/v1/config')).body;
  const r = await w.call('PATCH', '/v1/config', { set: { greeting: { text: 'Hi', volume: 20 }, watch: { vehicle: false } }, if_revision: c.revision });
  assert.deepEqual([r.status, r.body.settings.greeting.text, r.body.settings.watch], [200, 'Hi', { package: true, person: true, vehicle: false }]);
  assert.deepEqual((await w.call('PATCH', '/v1/config', { set: { greeting: { volume: 1 } }, if_revision: c.revision })).body.error, 'revision_conflict');
  for (const [set, field] of [[{ greeting: { volume: 500, text: 'No' } }, 'greeting.volume'], [{ nope: 1 }, 'nope'], [{ vision: { url: 'http://u:p@x/' } }, 'vision.url'], [{ timezone: 'Mars' }, 'timezone'], [{ notify: { quiet_from: '25:00' } }, 'notify.quiet_from'], [{ __proto__x: 1 }, '__proto__x']]) {
    const bad = await w.call('PATCH', '/v1/config', { set }); assert.deepEqual([bad.status, bad.body.field], [400, field]);
  }
  assert.equal((await w.call('GET', '/v1/config')).body.settings.greeting.text, 'Hi');
  assert.equal((await w.call('PATCH', '/v1/config', { set: { greeting: { text: null } } })).body.settings.greeting.text, c.defaults.greeting.text);
  assert.ok((await w.call('GET', '/v1/changes')).body.items.some(x => x.actor === 'Agent' && x.action === 'config_set'));
});

test('cameras: one camera a job, a new picture or job needs its view checked again, removal clears its address', async t => {
  const w = await api(t);
  assert.equal((await w.call('POST', '/v1/cameras', PORCH)).status, 200);
  assert.equal((await w.call('POST', '/v1/cameras', { ...PORCH, id: 'p2', name: 'Second' })).body.error, 'role_taken');
  assert.equal((await w.call('POST', '/v1/cameras', { ...DRIVE, source: { type: 'rtsp', url: 'rtsp://u:p@x/' } })).status, 400, 'an address with a password belongs in secrets');
  assert.equal((await w.call('POST', '/v1/cameras', DRIVE)).status, 200);
  const put = await w.call('PUT', '/v1/secrets/rtsp:drive', { value: 'rtsp://user:hunter2@192.0.2.9/s' }); assert.deepEqual(put.body, { name: 'rtsp:drive', configured: true });
  const all = JSON.stringify([(await w.call('GET', '/v1/cameras')).body, (await w.call('GET', '/v1/config')).body, (await w.call('GET', '/v1/changes')).body]);
  assert.ok(!all.includes('hunter2') && !all.includes('v-token')); assert.match(all, /"address_configured":true/);
  assert.equal(statSync(join(w.dir, 'secrets.json')).mode & 0o777, 0o600);
  await w.call('PATCH', '/v1/cameras/porch', { view_confirmed: true });
  assert.equal((await w.call('PATCH', '/v1/cameras/porch', { name: 'Porch 2' })).body.view_confirmed, true);
  assert.equal((await w.call('PATCH', '/v1/cameras/porch', { source: { type: 'go2rtc', stream: 'other' } })).body.view_confirmed, false);
  assert.equal((await w.call('DELETE', '/v1/cameras/drive')).status, 200); assert.equal(w.m.secrets.get('rtsp:drive'), null);
  assert.equal((await w.call('DELETE', '/v1/cameras/drive')).status, 404);
  assert.equal((await w.call('PUT', '/v1/cameras/porch', {})).status, 405);
});

test('events: filter, page without gaps or repeats, mark as brought in, note, photo, delete', async t => {
  const w = await api(t); await w.run('camera_add', { camera: PORCH });
  for (let i = 0; i < 7; i++) w.m.db.addEvent({ kind: i % 2 ? 'person' : 'package', change: 'x', camera_id: 'porch', camera_name: 'Porch', source: 'vision', started_at: w.t - (i >> 1) * 1000, waiting: i === 0 });
  const ids = []; let next; do { const r = (await w.call('GET', '/v1/events?limit=3' + (next ? '&cursor=' + next : ''))).body; ids.push(...r.items.map(e => e.id)); next = r.next; } while (next);
  assert.equal(new Set(ids).size, 7); assert.equal(ids.length, 7);
  assert.equal((await w.call('GET', '/v1/events?kind=person')).body.items.length, 3);
  assert.equal((await w.call('GET', '/v1/events?since=' + new Date(w.t).toISOString())).body.items.length, 2);
  for (const q of ['kind=cat', 'limit=0', 'limit=x', 'cursor=x', 'since=x', 'foo=1']) assert.equal((await w.call('GET', '/v1/events?' + q)).status, 400, q);
  const [p] = (await w.call('GET', '/v1/events?waiting=true')).body.items;
  const u = await w.call('PATCH', '/v1/events/' + p.id, { waiting: false, note: 'In the kitchen' }); assert.deepEqual([u.body.waiting, u.body.note], [false, 'In the kitchen']);
  assert.equal((await w.call('GET', `/v1/events/${p.id}/photo.jpeg`)).status, 404);
  assert.equal((await w.call('DELETE', '/v1/events/' + p.id)).status, 200); assert.equal((await w.call('GET', '/v1/events/' + p.id)).status, 404);
});

test('the bridge: answers fit the phone’s 16 KiB even with two busy pictures and long notes; credentials are refused', async t => {
  const w = await api(t); await w.run('camera_add', { camera: PORCH }); await w.run('camera_add', { camera: DRIVE });
  const noise = await jpeg.ffmpeg(['-f', 'lavfi', '-i', 'color=gray:s=2688x1512,noise=alls=100:allf=t', '-frames:v', '1', '-q:v', '3', '-f', 'mjpeg', 'pipe:1']);
  w.m.io.snapshot = async () => noise;
  for (let i = 0; i < 25; i++) { const e = w.m.db.addEvent({ kind: 'package', change: 'delivered', camera_id: 'porch', camera_name: 'Porch', source: 'vision', started_at: w.t - i * 1000, waiting: true, note: i < 5 ? 'é'.repeat(500) : null }); w.m.keepPhoto(e, noise); }
  const size = r => Buffer.byteLength(JSON.stringify(r));
  for (const [op, args] of [['screen'], ['events', { limit: 20 }], ['photo', { id: w.events()[0].id }], ['frame', { id: 'porch' }], ['config'], ['cameras'], ['status']]) { const r = await w.bridge(op, args); assert.equal(r.ok, true, op + ' ' + r.message); assert.ok(size(r) <= 16384, `${op} ${size(r)}`); }
  assert.deepEqual(Object.keys((await w.bridge('screen')).result.stills).sort(), ['drive', 'porch']);
  assert.equal((await w.bridge('secret_set', { name: 'vision_token', value: 'x' })).error, 'forbidden');
  assert.equal((await w.bridge('constructor')).error, 'not_found'); assert.equal((await w.bridge('events', { limit: 'x' })).error, 'invalid_parameter');
});
