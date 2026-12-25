// The agent API over HTTP: access, every setting, portraits, topology and flow.
import assert from 'node:assert/strict';
import test from 'node:test';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { rig, JPEG } from './kit.mjs';
import { FIELDS } from '../lib/config.mjs';
import { STEP_IDS } from '../lib/flow.mjs';

test('keys: none, wrong and view-only are held back; discovery lists every operation', async t => {
  const r = await rig(t); await r.serve();
  assert.equal((await r.api('GET /v1/status', undefined, { key: null })).status, 401); assert.equal((await r.api('GET /v1/status', undefined, { key: 'x' })).status, 401);
  assert.equal((await r.api('GET /v1/status', undefined, { key: r.keys.view })).status, 200);
  for (const c of ['POST /v1/portraits', 'PATCH /v1/config', 'PUT /v1/keys/phone_key', 'GET /v1/access', 'GET /v1/changes']) assert.equal((await r.api(c, c[0] === 'G' ? undefined : {}, { key: r.keys.view })).status, 403, c);
  const d = (await r.api('GET /v1')).body; assert.ok(d.operations.some(o => o.request === 'GET /v1/topology')); assert.equal(d.you.access, 'manage');
  assert.equal((await r.api('GET /v1/nothing')).status, 404); assert.equal((await r.api('DELETE /v1/status')).status, 405);
  const page = await r.api('GET /', undefined, { key: null }); assert.equal(page.status, 200);
  for (let i = 0; i < 20; i++) await r.api('GET /v1/status', undefined, { key: 'wrong' });
  assert.equal((await r.api('GET /v1/status', undefined, { key: 'wrong' })).status, 429);
});

test('every setting can be read, changed and reset by an agent', async t => {
  const r = await rig(t); await r.serve(); let c = (await r.api('GET /v1/config')).body;
  const known = c.schema.flatMap(g => g.fields.map(f => f.path)); assert.deepEqual(known, Object.entries(FIELDS).flatMap(([g, x]) => Object.keys(x.fields).map(k => `${g}.${k}`)));
  const special = { 'studio.timezone': 'Europe/Oslo', 'phone.url': r.phone.url + '/x', 'painter.service_url': 'https://paint.example/v1' };
  const other = f => { const [g, k] = f.path.split('.'), now = c.settings[g][k];
    return special[f.path] ?? (f.type === 'boolean' ? !now : f.type === 'integer' ? (now === f.max ? f.min : now + 1) : f.type === 'number' ? now + 0.5 : f.type === 'choice' ? Object.keys(f.options).find(o => o !== now && !['house', 'service'].includes(o)) : 'words'); };
  for (const g of c.schema) {
    const set = Object.fromEntries(g.fields.map(f => [f.path.split('.')[1], other(f)])), x = await r.api('PATCH /v1/config', { set: { [g.id]: set } });
    assert.equal(x.status, 200, `${g.id}: ${x.body.message}`); assert.deepEqual(x.body.settings[g.id], set);
    const y = await r.api('PATCH /v1/config', { set: { [g.id]: Object.fromEntries(Object.keys(set).map(k => [k, null])) } }); assert.equal(y.status, 200); assert.deepEqual(y.body.settings[g.id], c.defaults[g.id]);
  }
  c = (await r.api('GET /v1/config')).body;
  assert.equal((await r.api('PATCH /v1/config', { set: { limits: { per_day: 9 } }, if_revision: c.revision - 1 })).body.error, 'revision_conflict');
  for (const [set, field] of [[{ limits: { per_day: 0 } }, 'limits.per_day'], [{ nope: {} }, 'nope'], [{ painter: { kind: 'service' } }, 'painter.service_url'], [{ camera: { kind: 'house' } }, 'camera.house_id'], [{ phone: { url: 'http://example.com' } }, 'phone.url'], [{ painter: { kind: '__proto__' } }, 'painter.kind']]) {
    const x = await r.api('PATCH /v1/config', { set }); assert.equal(x.status, 400); assert.equal(x.body.field, field); }
  assert.equal((await r.api('GET /v1/config')).body.revision, c.revision);
});

test('keys are stored privately and never come back', async t => {
  const r = await rig(t); await r.serve(); assert.equal((await r.api('PUT /v1/keys/painter_key', { value: 'top-secret-1' })).status, 200);
  for (const c of ['GET /v1/config', 'GET /v1/changes', 'GET /v1/status', 'GET /v1/topology', 'GET /v1']) assert.ok(!JSON.stringify((await r.api(c)).body).includes('top-secret-1'), c);
  assert.equal(statSync(join(r.dir, 'secrets.json')).mode & 0o777, 0o600); assert.equal((await r.api('PUT /v1/keys/other', { value: 'x' })).status, 404);
  assert.equal((await r.api('DELETE /v1/keys/painter_key')).body.configured, false);
});

test('make, follow, look, change and delete a portrait', async t => {
  const r = await rig(t); await r.serve();
  const a = await r.api('POST /v1/portraits', { style: 'pencil', request_key: 'k1' }); assert.equal(a.status, 200); assert.equal((await r.api('POST /v1/portraits', { style: 'pencil', request_key: 'k1' })).body.id, a.body.id);
  await r.m.idle(); const id = a.body.id, p = (await r.api('GET /v1/portraits/' + id)).body; assert.equal(p.state, 'painted'); assert.deepEqual(p.steps.map(s => s.id), STEP_IDS); assert.ok(p.prompt);
  const pic = await r.api(`GET /v1/portraits/${id}/picture`); assert.equal(pic.type, 'image/jpeg'); assert.deepEqual(pic.body, JPEG);
  assert.equal((await r.api(`GET /v1/portraits/${id}/photo?size=small`)).type, 'image/jpeg');
  assert.equal((await r.api('PATCH /v1/portraits/' + id, { title: 'King Biscuit', favorite: true, note: 'For the hall' })).body.title, 'King Biscuit'); assert.equal((await r.api('PATCH /v1/portraits/' + id, { title: ' ' })).status, 400);
  const u = await r.api('POST /v1/portraits/upload?style=oil&title=From%20a%20file', JPEG, { raw: true }); assert.equal(u.body.started_by, 'upload'); await r.m.idle();
  assert.equal((await r.api('POST /v1/portraits/upload?style=oil', Buffer.from('not a picture'), { raw: true })).status, 400);
  const one = (await r.api('GET /v1/portraits?limit=1')).body; assert.equal(one.items[0].title, 'From a file'); const two = (await r.api('GET /v1/portraits?limit=1&cursor=' + one.next)).body; assert.equal(two.items[0].id, id); assert.equal(two.next, null);
  assert.equal((await r.api('GET /v1/portraits?favorite=true')).body.items.length, 1); assert.equal((await r.api('GET /v1/portraits?state=nope')).status, 400);
  assert.equal((await r.api('DELETE /v1/portraits/' + id)).status, 200); assert.equal((await r.api('GET /v1/portraits/' + id)).status, 404);
  assert.equal((await r.api('POST /v1/portraits', { style: 'nope' })).status, 400); assert.equal((await r.api(`POST /v1/portraits/${u.body.id}/retry`, {})).status, 409);
});

test('the topology and flow follow the settings', async t => {
  const r = await rig(t); await r.serve(); await r.api('POST /v1/sync'); let g = (await r.api('GET /v1/topology')).body; const dev = i => g.devices.find(d => d.id === i);
  assert.equal(dev('phone').state, 'online'); assert.equal(dev('phone_applet').state, 'online'); assert.equal(dev('house_camera').state, 'not_used'); assert.equal(dev('painter').where, 'cloud');
  assert.match(g.links.find(l => l.to === 'painter').carries, /no photo/); for (const l of g.links) assert.ok(dev(l.from) && dev(l.to));
  await r.api('PATCH /v1/config', { set: { painter: { kind: 'effects' }, camera: { kind: 'house', house_id: 'yard' }, check: { enabled: false } } }); g = (await r.api('GET /v1/topology')).body;
  assert.equal(dev('painter').where, 'home'); assert.deepEqual(dev('house_camera').runs, ['photo']); assert.equal(dev('checker').state, 'not_used');
  const f = (await r.api('GET /v1/flow')).body; assert.deepEqual(f.steps.map(s => s.runs_on), ['house_camera', 'checker', 'studio', 'painter', 'studio']); for (const s of f.steps) assert.ok(s.needs.length && s.on_failure);
  assert.deepEqual((await r.api('GET /v1/cameras')).body.cameras.map(c => c.id ?? c.kind), ['rear', 'front', 'yard']); assert.equal((await r.api('GET /v1/allowance')).body.remaining, 37);
  await r.phone.close(); await r.api('POST /v1/sync'); g = (await r.api('GET /v1/topology')).body; assert.equal(dev('phone').state, 'problem'); assert.ok((await r.api('GET /v1/status')).body.todo.some(x => x.id === 'phone'));
});

test('styles and access keys', async t => {
  const r = await rig(t); await r.serve();
  assert.equal((await r.api('PUT /v1/styles/mosaic', { name: 'Mosaic', prompt: 'Small glass tiles.' })).status, 200); assert.equal((await r.api('PUT /v1/styles/oil', { enabled: false })).body.enabled, false);
  assert.equal((await r.api('POST /v1/portraits', { style: 'oil' })).status, 400); assert.equal((await r.api('POST /v1/portraits', { style: 'mosaic' })).status, 200);
  assert.deepEqual((await r.api('DELETE /v1/styles/oil')).body, { reset: 'oil' }); assert.equal((await r.api('PUT /v1/styles/Bad!', { name: 'x', prompt: 'y' })).status, 400); await r.m.idle();
  const k = (await r.api('POST /v1/access', { name: 'Tablet', role: 'view' })).body; assert.equal((await r.api('GET /v1/status', undefined, { key: k.key })).status, 200);
  const all = (await r.api('GET /v1/access')).body.items; assert.ok(!JSON.stringify(all).includes(k.key)); await r.api('DELETE /v1/access/' + k.id); assert.equal((await r.api('GET /v1/status', undefined, { key: k.key })).status, 401);
  assert.equal((await r.api('DELETE /v1/access/' + all.find(a => a.name === 'Agent').id)).status, 409);
  assert.ok((await r.api('GET /v1/changes')).body.items.some(c => c.what === 'style_reset' && c.who === 'Agent'));
});
