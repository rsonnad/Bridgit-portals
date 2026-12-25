// Photos taken with the phone applet: picked up once, painted, and the row told.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rig, row } from './kit.mjs';

test('waiting rows on every page are painted from what the phone saw; rows are updated; nothing is painted twice', async t => {
  const r = await rig(t, { set: { dog: { description: null } } });
  r.phone.rows.push(row('a'), row('b', { status: 'painted' }), row('c', { style: 'pencil' }), row('d', { status: 'skipped' }), row('e'));
  await r.m.sync(); await r.m.idle(); await r.m.sync(); await r.m.idle();
  assert.deepEqual(r.phone.rows.map(x => x.status), ['painted', 'painted', 'painted', 'skipped', 'painted']);
  const p = r.m.db.by('phone_row', 'ai0123456789abcd/a'); assert.equal(r.phone.rows[0].portrait_id, p.id); assert.match(r.phone.rows[0].painted_at, /^2026-12-24T/);
  assert.equal(p.steps.check.status, 'skipped'); assert.equal(p.steps.report.status, 'done');
  assert.match(p.prompt, /brown coat, short fur, floppy ears/); assert.match(p.prompt, /sitting/);
  assert.equal(r.phone.count('POST /v1/camera/snapshot'), 0); assert.equal(r.phone.count('POST /v1/images/generations'), 3);
  r.m.remove(p.id); r.phone.rows[0].status = 'to_paint'; await r.m.sync(); await r.m.idle(); assert.equal(r.phone.count('POST /v1/images/generations'), 3);
  assert.deepEqual(r.logs, []);
});

test('rows over the limit wait with a reason and are painted the next day', async t => {
  const r = await rig(t, { set: { limits: { per_day: 1 } } }); r.phone.rows.push(row('a'), row('b'));
  await r.m.sync(); await r.m.idle(); await r.m.sync();
  assert.equal(r.phone.rows[1].status, 'to_paint'); assert.equal(r.m.link.waiting, 1); assert.match(r.m.link.waiting_reason, /used up/);
  r.clock.t += 86_400_000; await r.m.sync(); await r.m.idle(); assert.equal(r.phone.rows[1].status, 'painted'); await r.m.sync(); assert.equal(r.m.link.waiting, 0);
});

test('a phone that is away when the portrait is ready is told later', async t => {
  const r = await rig(t); r.phone.rows.push(row('a')); const path = 'PATCH /v1/applets/installed/ai0123456789abcd/tables/portraits/rows/a';
  r.phone.fail[path] = ['drop', 'drop'];
  await r.m.sync(); await r.m.idle(); const p = r.m.db.by('phone_row', 'ai0123456789abcd/a');
  assert.equal(p.state, 'painted'); assert.equal(p.steps.report.status, 'failed'); assert.equal(p.report_due, true);
  await r.m.sync(); assert.equal(r.phone.rows[0].status, 'painted'); assert.equal(r.m.db.get(p.id).steps.report.status, 'done');
});

test('a failure reaches the phone with its reason; a removed row or an older applet does no harm', async t => {
  const r = await rig(t); r.phone.rows.push(row('a', { source: 'kept:gone' }));
  await r.m.sync(); await r.m.idle(); assert.equal(r.phone.rows[0].status, 'failed'); assert.ok(r.phone.rows[0].note);
  r.phone.oldApplet = true; r.phone.rows.push(row('b')); await r.m.sync(); await r.m.idle(); assert.equal(r.phone.rows[1].status, 'painted'); assert.equal(r.phone.rows[1].portrait_id, undefined);
  r.phone.rows.push(row('c')); const get = r.m.phone.photo; r.m.phone.photo = function (...a) { r.phone.rows.pop(); return get.apply(this, a); };
  await r.m.sync(); await r.m.idle(); assert.equal(r.m.db.by('phone_row', 'ai0123456789abcd/c').state, 'painted'); assert.equal(r.m.db.reportsDue().length, 0);
});

test('switches: no picking up, no phone, a wrong key', async t => {
  const r = await rig(t, { set: { phone: { import_taps: false } } }); r.phone.rows.push(row('a')); await r.m.sync(); assert.equal(r.phone.rows[0].status, 'to_paint');
  r.m.secrets.set('phone_key', 'wrong'); await r.m.sync(); assert.match(r.m.link.error, /didn't accept/);
  r.m.secrets.set('phone_key', null); await r.m.sync(); assert.equal(r.m.link.error, null);
});
