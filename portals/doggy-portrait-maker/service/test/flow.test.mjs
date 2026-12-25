// The flow: steps in order, failures, lost answers, limits and restarts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rig, JPEG } from './kit.mjs';
import { STEP_IDS } from '../lib/flow.mjs';
import { periods } from '../lib/studio.mjs';
const PAINT = 'POST /v1/images/generations';
const statuses = p => Object.fromEntries(STEP_IDS.map(k => [k, p.steps[k]?.status]));

test('a portrait goes photo, check, describe, paint; the painter gets words and one key', async t => {
  const r = await rig(t), p = await r.done(r.make());
  assert.equal(p.state, 'painted'); assert.equal(p.title, 'Biscuit, oil painting');
  assert.deepEqual(statuses(p), { photo: 'done', check: 'done', describe: 'done', paint: 'done', report: 'skipped' });
  const g = r.phone.calls.find(c => c.call === PAINT);
  assert.match(g.body.prompt, /small brown terrier/); assert.equal(g.body.size, '1024x1536'); assert.match(g.key, /^portrait-[0-9a-f-]{36}-1$/);
  assert.ok(!JSON.stringify(g.body).includes(JPEG.toString('base64').slice(0, 60)), 'the photo is not sent to the painter');
  assert.deepEqual(r.m.read(p, 'picture'), JPEG); assert.equal(p.cost_usd, 0.021); assert.equal(p.cost_estimated, false);
  assert.equal(r.m.limits().today.usd, 0.022); assert.equal(r.m.limits().today.portraits, 1); assert.deepEqual(r.logs, []);
});

test('no dog, or a tiny one, stops before painting; trying again takes a new photo', async t => {
  const r = await rig(t); r.phone.box = null;
  let p = await r.done(r.make()); assert.equal(p.state, 'stopped'); assert.equal(p.code, 'no_dog'); assert.equal(r.phone.count(PAINT), 0);
  r.phone.box = { x0: 0, y0: 0, x1: .1, y1: .1 };
  p = await r.done(r.m.retry(p.id)); assert.equal(p.code, 'dog_too_small');
  r.phone.box = { x0: 0, y0: 0, x1: .5, y1: .5 };
  p = await r.done(r.m.retry(p.id)); assert.equal(p.state, 'painted'); assert.equal(r.phone.count('POST /v1/camera/snapshot'), 3);
});

test('a busy camera is tried again; a hard error fails without spending', async t => {
  const r = await rig(t); r.phone.fail['POST /v1/camera/snapshot'] = [[409, 'sensor_busy'], [409, 'sensor_busy']];
  let p = await r.done(r.make()); assert.equal(p.state, 'painted'); assert.equal(p.steps.photo.tries, 3); assert.deepEqual(r.waits, [2000, 5000]);
  r.phone.fail['POST /v1/camera/snapshot'] = [[403, 'capability_disabled', 'Camera is off']];
  p = await r.done(r.make()); assert.equal(p.state, 'failed'); assert.equal(p.reason, 'Camera is off'); assert.equal(r.phone.count(PAINT), 1);
});

test('a lost answer is asked for again with the same key, never bought twice', async t => {
  const r = await rig(t); r.phone.fail[PAINT] = ['drop', [409, 'image_in_progress']];
  let p = await r.done(r.make()); assert.equal(p.state, 'painted');
  assert.equal(new Set(r.phone.calls.filter(c => c.call === PAINT).map(c => c.key)).size, 1); assert.equal(r.m.limits().today.usd, 0.022);
  r.phone.fail[PAINT] = Array(4).fill([409, 'image_in_progress']);
  p = await r.done(r.make()); assert.equal(p.state, 'unsure'); assert.equal(+(r.m.limits().today.usd - 0.022).toFixed(3), 0.051, 'the expected price stays counted');
  const key = r.phone.calls.at(-1).key; p = await r.done(r.m.retry(p.id)); assert.equal(p.state, 'painted'); assert.equal(r.phone.calls.at(-1).key, key);
  assert.equal(r.m.limits().today.usd, 0.044);
});

test('a refusal gives the money back; the next try has a new key', async t => {
  const r = await rig(t); r.phone.fail[PAINT] = [[409, 'image_refused', 'Refused']];
  let p = await r.done(r.make()); assert.equal(p.state, 'failed'); assert.equal(r.m.limits().today.usd, 0.001);
  p = await r.done(r.m.retry(p.id)); assert.equal(p.state, 'painted'); assert.match(r.phone.calls.at(-1).key, /-2$/);
  assert.equal(r.phone.count('POST /v1/camera/snapshot'), 1, 'the photo is kept');
});

test('limits: portraits a day, dollars a day; deleting gives nothing back; a new day starts over', async t => {
  const r = await rig(t, { set: { limits: { per_day: 2 } } });
  const a = await r.done(r.make()); await r.done(r.make()); r.m.remove(a.id);
  assert.throws(() => r.make(), e => e.code === 'limit_reached' && /2 portraits/.test(e.message));
  r.clock.t += 86_400_000; await r.done(r.make());
  r.set('limits', { per_day: 50, day_usd: 0.06 }); assert.throws(() => r.make(), e => e.code === 'limit_reached' && /budget/.test(e.message));
  r.set('painter', { kind: 'effects' }); r.set('check', { enabled: false }); assert.ok(r.make());
});

test('days and months start at midnight in the chosen time zone, also when clocks change', () => {
  assert.equal(new Date(periods(Date.parse('2026-12-24T03:00:00Z'), 'America/Chicago').day).toISOString(), '2026-12-23T06:00:00.000Z');
  assert.equal(new Date(periods(Date.parse('2026-11-01T20:00:00Z'), 'America/Chicago').day).toISOString(), '2026-11-01T05:00:00.000Z');
  assert.equal(new Date(periods(Date.parse('2026-11-20T20:00:00Z'), 'America/Chicago').month).toISOString(), '2026-11-01T05:00:00.000Z');
});

test('a restart carries on: finished steps are kept and the same picture is asked for', async t => {
  const r = await rig(t), p = await r.done(r.make());
  r.m.db.set(p.id, { state: 'working', step: 'paint', picture_type: null, steps: { photo: p.steps.photo, check: p.steps.check, describe: p.steps.describe, paint: { status: 'working' } } }, 1);
  const n = r.phone.count('POST /v1/camera/snapshot'); await r.reopen(); r.m.kick();
  const q = await r.done(p); assert.equal(q.state, 'painted'); assert.equal(r.phone.count('POST /v1/camera/snapshot'), n);
  assert.equal(r.phone.painted.size, 1); assert.equal(r.m.limits().today.usd, 0.022);
  r.m.db.set(p.id, { state: 'working', step: 'paint', painter: 'service' }, 1); await r.reopen();
  assert.equal(r.m.db.get(p.id).state, 'unsure'); assert.throws(() => r.m.retry(p.id), e => e.code === 'confirm_needed');
});
