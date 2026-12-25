// The pipeline with a scripted kitchen and a hand-turned clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MIN, areas, rig } from './helpers.mjs';
import { OPS, how, status } from '../lib/ops.mjs';

const HOUR = 60 * MIN, who = { id: 'x', name: 'test' };

test('no camera: runs, says so, keeps looking for one, checks nothing', async t => {
  const r = rig(t, { camera: false }); await r.live(11);
  const s = status(r.m); assert.equal(s.camera.state, 'not_added'); assert.equal(s.monitor.state, 'waiting_for_camera'); assert.equal(s.kitchen, null);
  assert.deepEqual(s.todo.map(x => x.id), ['add_camera'], 'adding the camera is the only thing left'); assert.equal(r.frames, 0); assert.equal(r.looks, 0); assert.equal(r.searches, 3);
  r.found = [{ host: '192.168.1.85', model: 'C210', tapo: true, device_id: 'AABB' }, { host: '192.168.1.9', model: 'G5', tapo: false, device_id: null }]; await r.live(6);
  assert.deepEqual(status(r.m).camera.nearby, [{ host: '192.168.1.85', model: 'C210' }]);
  assert.equal(how(r.m).devices.find(d => d.id === 'camera').state, 'not_added');
});
test('adding the camera is enough: the first check follows by itself', async t => {
  const r = rig(t, { camera: false }); await r.live(2);
  r.found = [{ host: '192.168.1.85', model: 'C210', tapo: true, device_id: 'AABB' }]; await r.m.search();
  await OPS.camera_set.run(r.m, { host: '192.168.1.85', username: 'u', password: 'p' }, who); await r.live(0.5);
  const s = status(r.m); assert.equal(s.camera.state, 'online'); assert.equal(s.camera.model, 'C210'); assert.equal(s.monitor.state, 'watching'); assert.equal(s.kitchen.verdict, 'clean'); assert.deepEqual(s.todo, []);
  assert.equal(r.m.cfg.camera.device_id, 'AABB');
});
test('a camera that gives no picture is not saved, nor is its password', async t => {
  const r = rig(t, { camera: false }); r.offline = 'Nothing answers';
  await assert.rejects(OPS.camera_set.run(r.m, { host: '192.168.1.85', username: 'u', password: 'p' }, who), e => e.code === 'camera_offline');
  assert.equal(r.m.cfg.camera, null); assert.equal(r.m.account, null);
});
test('the same picture costs nothing and lengthens the last check; a change, an hour or a new day looks again', async t => {
  const r = rig(t); await r.m.check(); for (let i = 0; i < 5; i++) assert.equal((await r.later(10)).result, 'same');
  assert.equal(r.looks, 1); let c = r.db.lastCheck(); assert.equal(c.readings, 6); assert.equal(c.until - c.at, 50 * MIN);
  assert.equal((await r.later(10)).result, 'looked', 'reuse ends after an hour'); r.scene = 4; assert.equal((await r.later(1)).result, 'looked'); assert.equal(r.looks, 3); assert.equal(r.db.listChecks().items.length, 3);
  r.time = Date.parse('2026-12-24T23:55:00-06:00'); await r.m.check(); assert.equal((await r.later(10)).result, 'looked', 'a reading never spans two days'); assert.deepEqual(new Set(r.db.listChecks().items.map(x => x.day)), new Set(['2026-12-24', '2026-12-25']));
});
test('the hourly limit holds, also for Check now, and failed looks count', async t => {
  const r = rig(t, { settings: { detection: { max_looks_per_hour: 2 } } }); r.failing = 'Vision service: no answer in time'; assert.equal((await r.m.check()).result, 'failed'); assert.equal(status(r.m).vision.state, 'problem'); assert.equal(r.db.lastCheck(), undefined, 'no verdict is made up');
  r.failing = null; await r.later(1); assert.equal((await r.later(1)).result, 'same');
  await assert.rejects(OPS.check_now.run(r.m, {}, who), e => e.code === 'rate_limited'); assert.equal(r.looks, 2); r.time += HOUR; assert.equal((await OPS.check_now.run(r.m, {}, who)).verdict, 'clean');
});
test('someone in the kitchen: no verdict, no stored picture, looked at again soon', async t => {
  const r = rig(t, { settings: { schedule: { every_min: 30 } } }); r.seen = { person: 0.9, areas: areas({ sink: 'dirty' }) }; await r.live(0.5);
  let s = status(r.m); assert.equal(s.kitchen, null); assert.equal(s.last_check.verdict, 'busy'); assert.equal(s.last_check.photo, false); assert.deepEqual(readdirSync(join(r.dir, 'photos')), []);
  r.seen = {}; await r.live(5.5); s = status(r.m); assert.equal(s.kitchen.verdict, 'clean'); assert.equal(s.kitchen.photo, true); assert.equal(r.looks, 2);
});
test('a notice once it stays dirty, then not again for three hours; quiet hours hold it back', async t => {
  const r = rig(t, { settings: { notify: { enabled: true, quiet_from: '12:00', quiet_to: '12:30' } } }); r.secrets.set('webhook_url', 'https://ntfy.example/kitchen');
  r.seen = { areas: areas({ sink: 'dirty', stove: 'dirty' }), items: ['dishes'] }; await r.live(1); assert.equal(r.db.lastNotice(), null, 'one dirty look is not enough');
  await r.live(25); assert.equal(r.db.lastNotice(), null, 'quiet'); await r.live(15); assert.equal(r.sent.length, 1); assert.equal(r.sent[0].message.title, 'Kitchen needs a clean-up'); assert.match(r.sent[0].message.text, /sink and stove look dirty\. Seen: used dishes/); assert.equal(r.db.lastNotice().sent, 'sent');
  await r.live(150); assert.equal(r.sent.length, 1); await r.live(40); assert.equal(r.sent.length, 2);
  r.scene = 5; r.seen = {}; await r.live(10); assert.equal(r.db.getState('dirty').since, null); assert.equal(status(r.m).kitchen.verdict, 'clean');
});
test('evening: no clean kitchen all day gives one notice; a clean moment or an unseen day gives none', async t => {
  const messy = rig(t); messy.seen = { areas: areas({ counters: 'messy' }) }; await messy.m.check(); messy.time = Date.parse('2026-12-24T21:58:00-06:00'); await messy.live(70); assert.equal(messy.db.noticesAfter(0).filter(n => n.kind === 'not_clean_yet').length, 1);
  const tidy = rig(t); await tidy.m.check(); tidy.scene = 5; tidy.seen = messy.seen; await tidy.later(30); tidy.time = Date.parse('2026-12-24T21:58:00-06:00'); await tidy.live(10); assert.equal(tidy.db.lastNotice(), null);
  const blind = rig(t); blind.offline = 'Nothing answers'; blind.time = Date.parse('2026-12-24T21:58:00-06:00'); await blind.live(10); assert.equal(blind.db.lastNotice(), null);
  const late = rig(t); late.seen = messy.seen; await late.m.check(); late.time = Date.parse('2026-12-24T23:30:00-06:00'); await late.live(3); assert.equal(late.db.lastNotice(), null, 'started long after the hour');
});
test('unplugged: says why, tries every minute, finds it at its new address, recovers', async t => {
  const r = rig(t); await r.live(1); r.offline = 'Nothing answers at 192.168.1.85.'; r.found = [{ host: '192.168.1.99', model: 'C210', tapo: true, device_id: 'AABB' }]; await r.live(12);
  const n = r.frames; await r.live(5); assert.ok(r.frames - n >= 4 && r.frames - n <= 6, `${r.frames - n} tries in 5 minutes`);
  let s = status(r.m); assert.equal(s.camera.state, 'offline'); assert.match(s.camera.problem, /Nothing answers/); assert.equal(s.camera.moved_to, '192.168.1.99'); assert.equal(s.kitchen.verdict, 'clean', 'the last verdict stays, with its time');
  await OPS.camera_update.run(r.m, { host: '192.168.1.99' }, who); r.offline = null; await r.live(1); s = status(r.m); assert.equal(s.camera.state, 'online'); assert.equal(s.camera.host, '192.168.1.99'); assert.ok(r.m.account, 'the account is kept');
});
test('outside the hours and while paused nothing runs, but Check now does', async t => {
  const r = rig(t, { settings: { schedule: { from: '18:00', to: '20:00' } } }); await r.live(30); assert.equal(r.frames, 0); assert.equal(status(r.m).monitor.state, 'outside_hours'); await OPS.check_now.run(r.m, {}, who); assert.equal(r.looks, 1);
  r.set({ paused: true, schedule: { from: null } }); await r.live(30); assert.equal(r.looks, 1); assert.equal(status(r.m).monitor.state, 'paused'); r.set({ paused: false }); r.scene = 6; await r.live(1); assert.equal(r.looks, 2);
});
test('choosing other checks asks again; setup changed during a look throws that look away', async t => {
  const r = rig(t); await r.m.check(); r.set({ checks: { floor: false } }); assert.equal((await r.later(1)).result, 'looked');
  r.scene = 7; r.during = () => r.set({ checks: { sink: false } }); assert.equal((await r.later(1)).result, 'stale'); assert.equal(r.db.listChecks().items.length, 2);
  r.during = null; r.set({ checks: { counters: false, stove: false } }); assert.equal(status(r.m).monitor.state, 'nothing_chosen'); assert.equal((await r.later(1)).result, 'nothing_chosen');
});
test('an area that is never in view is reported', async t => {
  const r = rig(t); r.seen = { areas: areas({ floor: 'not_in_view' }) }; for (let i = 0; i < 3; i++) { r.scene = i + 1; await r.later(5); } assert.deepEqual(status(r.m).todo.map(x => x.id), ['not_in_view:floor']); assert.equal(status(r.m).kitchen.verdict, 'clean');
});
test('pictures and checks are kept only as long as chosen', async t => {
  const r = rig(t, { settings: { retention: { days: 3, photo_days: 1 } } }); await r.m.check(); const id = r.db.lastCheck().id; assert.ok(existsSync(r.m.photoPath(id)));
  r.time += 30 * HOUR; r.m.tidy(); assert.ok(!existsSync(r.m.photoPath(id))); assert.equal(r.db.getCheck(id).photo, false); r.time += 72 * HOUR; r.m.tidy(); assert.equal(r.db.getCheck(id), undefined);
  r.set({ retention: { photos: 'needs_cleaning' } }); await r.m.check(); assert.equal(r.db.lastCheck().photo, false); r.scene = 5; r.seen = { areas: areas({ sink: 'messy' }) }; await r.later(1); assert.equal(r.db.lastCheck().photo, true);
  r.m.removeCheck(r.db.lastCheck().id); assert.deepEqual(readdirSync(join(r.dir, 'photos')), []); assert.equal((await r.later(1)).result, 'looked', 'a deleted check is not lengthened');
});
test('a restart forgets nothing: settings, history, the comparison picture, the dirty clock and the limit', async t => {
  const r = rig(t); r.seen = { areas: areas({ sink: 'dirty' }) }; await r.m.check(); r.db.close(); r.open(); r.time += 10 * MIN; assert.equal((await r.m.check()).result, 'same'); assert.equal(r.looks, 1); assert.equal(r.m.looks().length, 1); assert.equal(r.db.lastNotice().kind, 'needs_cleaning');
});
test('news for the phone: only what is new since it last asked, per phone', async t => {
  const r = rig(t); assert.equal(r.m.news('a').has_news, false); r.m.tell('needs_cleaning', { title: 'One', text: '1' }); r.m.tell('needs_cleaning', { title: 'Two', text: '2' });
  assert.deepEqual([r.m.news('a').title, r.m.news('a').has_news, r.m.news('b').has_news], ['Two', false, false]);
});
test('a week’s summary has every day, also the empty ones', async t => {
  const r = rig(t); await r.m.check(); await r.later(10); const s = OPS.summary.run(r.m, {}); assert.equal(s.days.length, 7); assert.equal(s.days[6].day, '2026-12-24'); assert.equal(s.days[6].clean, 2); assert.equal(s.days[0].day, '2026-12-18');
});
