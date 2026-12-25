// The REST API, the phone bridge and access keys, over real HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rig, areas } from './helpers.mjs';
import { createServer } from '../lib/server.mjs';
import { OPS } from '../lib/ops.mjs';

const CAM = { host: '192.168.1.85', username: 'u', password: 'hunter2-secret' };
async function serve(t, o) {
  const r = rig(t, o), page = new URL('../../web/index.html', import.meta.url), s = createServer(r.m, { page });
  await new Promise(x => s.listen(0, '127.0.0.1', x)); t.after(() => { s.close(); s.closeAllConnections(); });
  const keys = { edit: r.db.addAccess('agent', 'configure', 1).token, view: r.db.addAccess('phone', 'view', 1).token };
  r.call = async (method, path, body, key = keys.edit) => { const x = await fetch(`http://127.0.0.1:${s.address().port}${path}`, { method, headers: key ? { authorization: 'Bearer ' + key } : {}, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }); const text = await x.text(); let json; try { json = JSON.parse(text); } catch { /* page or picture */ } return { code: x.status, json, text, headers: x.headers }; };
  r.bridge = (op, args, key = keys.edit) => r.call('POST', '/v1/bridge', { op, ...(args ? { args: JSON.stringify(args) } : {}) }, key).then(x => x.json); r.keys = keys; return r;
}
test('access: no key, a wrong key, and a key that may only look', async t => {
  const r = await serve(t); assert.equal((await r.call('GET', '/v1/status', undefined, null)).code, 401); assert.equal((await r.call('GET', '/v1/status', undefined, 'nope')).code, 401);
  assert.equal((await r.call('GET', '/v1/status', undefined, r.keys.view)).code, 200);
  for (const o of Object.values(OPS).filter(o => o.rest && o.access === 'configure')) { const [m, p] = o.rest.split(' '); assert.equal((await r.call(m, p.replace(/\{\w+\}/, 'x'), ['GET', 'DELETE'].includes(m) ? undefined : {}, r.keys.view)).code, 403, o.rest); }
  for (let i = 0; i < 20; i++) await r.call('GET', '/v1/status', undefined, 'bad' + i); assert.equal((await r.call('GET', '/v1/status', undefined, 'bad')).code, 429); assert.equal((await r.call('GET', '/health', undefined, null)).code, 200);
});
test('an agent can discover, read and change every setting', async t => {
  const r = await serve(t), d = (await r.call('GET', '/v1')).json; assert.equal(d.operations.length, Object.values(OPS).filter(o => o.rest).length);
  const get = (o, p) => p.split('.').reduce((x, k) => x[k], o), other = { 'timezone': 'Europe/Paris', 'schedule.days': ['sat'], 'detection.sensitivity': 'high', 'vision.url': 'https://other.example/', 'notify.format': 'ntfy', 'retention.photos': 'none' };
  for (const { field } of d.settings) {
    const c = (await r.call('GET', '/v1/config')).json, old = get(c.settings, field), v = other[field] ?? (typeof old === 'boolean' ? !old : typeof old === 'number' ? old + 1 : old === null ? '21:00' : '22:15');
    const w = await r.call('PATCH', '/v1/config', { set: field.split('.').reduceRight((x, k) => ({ [k]: x }), v), if_revision: c.revision }); assert.equal(w.code, 200, field + w.text); assert.deepEqual(get((await r.call('GET', '/v1/config')).json.settings, field), v, field);
  }
  assert.equal((await r.call('PATCH', '/v1/config', { set: { paused: true }, if_revision: 1 })).json.error, 'revision_conflict');
  const e = await r.call('PATCH', '/v1/config', { set: { schedule: { every_min: 'often' } } }); assert.equal(e.code, 400); assert.equal(e.json.field, 'schedule.every_min');
});
test('camera and credentials by API: added, changed, removed, never shown', async t => {
  const r = await serve(t, { camera: false }); assert.equal((await r.call('GET', '/v1/camera')).json.camera, null); assert.equal((await r.call('GET', '/v1/camera/frame.jpeg')).code, 409);
  r.found = [{ host: '192.168.1.85', model: 'C225', tapo: true, device_id: 'X' }]; assert.deepEqual((await r.call('POST', '/v1/camera/find')).json.cameras, [{ host: '192.168.1.85', model: 'C225', tapo: true }]);
  const tried = await r.call('POST', '/v1/camera/test', CAM); assert.equal(tried.json.ok, true); assert.equal((await r.call('GET', '/v1/camera')).json.camera, null, 'a test saves nothing');
  assert.equal((await r.call('PUT', '/v1/camera', CAM)).code, 200); const c = await r.call('GET', '/v1/camera'); assert.equal(c.json.camera.model, 'C210'); assert.equal(c.json.account_configured, true);
  assert.equal((await r.call('PATCH', '/v1/camera', { name: 'By the window', enabled: false })).json.camera.name, 'By the window'); assert.equal((await r.call('GET', '/v1/status')).json.camera.state, 'off');
  assert.equal((await r.call('PUT', '/v1/camera', { ...CAM, host: '8.8.8.8' })).json.field, 'host'); assert.equal((await r.call('PUT', '/v1/camera', { host: CAM.host })).json.field, 'username');
  assert.equal((await r.call('PUT', '/v1/secrets/webhook_secret', { value: 'weak' })).json.field, 'value'); assert.equal((await r.call('PUT', '/v1/secrets/camera_password', { value: 'x' })).code, 404); assert.equal((await r.call('PUT', '/v1/secrets/webhook_url', { value: 'https://ntfy.example/topic-secret' })).code, 200);
  const all = (await Promise.all(['/v1/config', '/v1/camera', '/v1/status', '/v1/how', '/v1/changes'].map(p => r.call('GET', p)))).map(x => x.text).join(); assert.doesNotMatch(all, /hunter2|topic-secret/); assert.match(all, /"camera_account":\{"configured":true\}/);
  assert.equal((await r.call('DELETE', '/v1/camera')).json.removed, true); assert.equal(r.m.account, null);
});
test('history: newest first, pages, filters, picture, delete', async t => {
  const r = await serve(t); for (let i = 1; i <= 5; i++) { r.scene = i; r.seen = i % 2 ? {} : { areas: areas({ sink: 'messy' }) }; r.failing = null; await r.later(15); }
  const a = (await r.call('GET', '/v1/checks?limit=2')).json, b = (await r.call('GET', `/v1/checks?limit=2&cursor=${a.next}`)).json, c = (await r.call('GET', `/v1/checks?limit=2&cursor=${b.next}`)).json;
  const ids = [...a.items, ...b.items, ...c.items]; assert.equal(new Set(ids.map(x => x.id)).size, 5); assert.equal(c.next, null); assert.ok(ids.every((x, i) => !i || x.at < ids[i - 1].at));
  assert.equal((await r.call('GET', '/v1/checks?verdict=needs_cleaning')).json.items.length, 2); assert.equal((await r.call('GET', '/v1/checks?verdict=filthy')).code, 400); assert.equal((await r.call('GET', '/v1/checks?cursor=x')).code, 400);
  const p = await r.call('GET', `/v1/checks/${ids[0].id}/photo.jpeg`); assert.equal(p.headers.get('content-type'), 'image/jpeg'); assert.equal((await r.call('DELETE', `/v1/checks/${ids[0].id}`)).code, 200); assert.equal((await r.call('GET', `/v1/checks/${ids[0].id}/photo.jpeg`)).code, 404);
});
test('odd requests are refused politely', async t => {
  const r = await serve(t); assert.equal((await r.call('GET', '/v1/nothing')).code, 404); assert.equal((await r.call('PUT', '/v1/status', {})).code, 405); assert.equal((await r.call('PATCH', '/v1/config', '{')).code, 400); assert.equal((await r.call('PATCH', '/v1/config', '[1]')).code, 400);
  assert.equal((await r.call('PATCH', '/v1/config', 'x'.repeat(70_000))).code, 413); assert.equal((await r.call('GET', '/v1/checks/%E0%A4%A')).code, 400); assert.equal((await r.call('GET', '/v1/status?constructor=1')).code, 400);
  const page = await r.call('GET', '/', undefined, null); assert.equal(page.code, 200); assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
});
test('the phone’s bridge: small answers, errors inside the reply, no passwords', async t => {
  const r = await serve(t); for (let i = 1; i <= 30; i++) { r.time += 30 * 60_000; r.scene = i % 9; r.seen = { areas: areas({ sink: 'dirty', stove: 'messy', floor: 'messy' }), items: ['dishes', 'food', 'pans'] }; await r.m.check(); }
  const h = await r.bridge('checks', { limit: 50 }); assert.equal(h.ok, true); assert.equal(h.result.items.length, 15); assert.ok(Buffer.byteLength(JSON.stringify(h)) < 16 * 1024);
  for (const op of ['status', 'how', 'config', 'summary', 'news']) { const x = await r.bridge(op, undefined, r.keys.view); assert.equal(x.ok, true, op); assert.ok(Buffer.byteLength(JSON.stringify(x)) < 16 * 1024, op); }
  assert.equal((await r.bridge('how')).result.devices.find(d => d.id === 'phone').state, 'working');
  assert.equal((await r.bridge('config_set', { set: { paused: true } }, r.keys.view)).error, 'forbidden'); assert.equal((await r.bridge('config_set', { set: { paused: true } })).result.settings.paused, true);
  assert.equal((await r.bridge('camera_set', CAM)).error, 'forbidden'); assert.equal((await r.bridge('secret_set', { name: 'vision_token', value: 'x' })).error, 'forbidden'); assert.equal((await r.bridge('nope')).error, 'not_found'); assert.equal((await r.bridge('toString')).error, 'not_found');
});
