// What the cameras see, turned into events, greetings and notices. Run: node --test portals/front-door-monitor/service/test/
import assert from 'node:assert/strict';
import test from 'node:test';
import { DRIVE, PORCH, setup } from './helpers.mjs';
import { read } from '../lib/vision.mjs';
import { changed, settle } from '../lib/jpeg.mjs';
import { isQuiet } from '../lib/config.mjs';

const short = e => [e.kind, e.change, e.count, e.camera];

test('one camera: a package is recorded once two looks agree, waits, and ends when it is brought in', async t => {
  const w = await setup(t); await w.run('camera_add', { camera: PORCH });
  await w.look({});
  await w.look({ package: 1 }); assert.equal(w.events().length, 0, 'one look is not enough');
  await w.look({ package: 1 }, { still: true });
  assert.deepEqual(w.events().map(short), [['package', 'delivered', 1, 'porch']]);
  assert.equal(w.run('status').packages_waiting, 1);
  for (let i = 0; i < 3; i++) await w.look({ package: 1 }, { s: 70 });
  assert.equal(w.events().length, 1, 'the same package is not news');
  await w.look({ package: 0, person: true }); await w.look({ package: 0, person: true });
  assert.equal(w.run('status').packages_waiting, 1, 'a person standing in front hides it; it did not leave');
  await w.look({ package: 0 }, { s: 70 }); await w.look({ package: 0 }, { still: true });
  assert.equal(w.run('status').packages_waiting, 0);
});

test('one camera: vehicles are followed from the porch and marked partial; a driveway camera takes over without a restart', async t => {
  const w = await setup(t); await w.run('camera_add', { camera: PORCH });
  assert.equal(w.run('status').coverage.vehicle.state, 'limited');
  await w.look({ vehicle: 2 }); await w.look({ vehicle: 2 }, { still: true });
  assert.equal(w.events().length, 0, 'cars already parked are not news');
  await w.look({ vehicle: 3 }, { s: 70 }); await w.look({ vehicle: 3 }, { still: true });
  await w.look({ vehicle: 2 }, { s: 70 }); await w.look({ vehicle: 2 }, { still: true });
  assert.deepEqual(w.events().map(e => [e.change, e.limited]), [['left', true], ['arrived', true]]);

  await w.run('camera_add', { camera: DRIVE });
  const s = w.run('status');
  assert.deepEqual([s.coverage.vehicle, s.cameras.map(c => c.watches)], [{ state: 'full', camera: 'drive' }, [['package', 'person'], ['vehicle']]]);
  await w.look({ vehicle: 5 }, { s: 70 }); assert.equal(w.events().length, 2, 'the porch camera no longer reports vehicles');
  await w.look({ vehicle: 1 }, { cam: 'drive' }); await w.look({ vehicle: 1 }, { cam: 'drive', still: true });
  await w.look({ vehicle: 2 }, { cam: 'drive', s: 70 }); await w.look({ vehicle: 2 }, { cam: 'drive', still: true });
  assert.deepEqual([w.events()[0].camera, w.events()[0].change, w.events()[0].limited], ['drive', 'arrived', false]);
  await w.run('camera_update', { id: 'drive', camera: { enabled: false } });
  assert.equal(w.run('status').coverage.vehicle.state, 'limited', 'the porch camera covers for it again');
});

test('a visitor is greeted once per visit, not again in the pause, and never in quiet hours', async t => {
  const w = await setup(t); await w.run('camera_add', { camera: PORCH });
  await w.run('config_set', { set: { greeting: { enabled: true } } });
  await w.look({ person: true });
  assert.equal(w.spoken.length, 1); assert.equal(w.events()[0].greeted, true); assert.equal(w.run('status').person_at_door, true);
  await w.look({ person: true }, { s: 25, still: true });
  await w.look({}, { s: 25 }); await w.look({}, { still: true });
  assert.ok(w.events()[0].ended_at); assert.equal(w.run('status').person_at_door, false);
  await w.look({ person: true }, { s: 60 }); assert.equal(w.events().length, 1, 'back within five minutes: the same visit');
  await w.look({}, { s: 25 }); await w.look({}, { still: true });
  await w.look({ person: true }, { s: 400 }); assert.equal(w.events().length, 2); assert.equal(w.spoken.length, 2);
  await w.look({}, { s: 25 }); await w.look({}, { still: true });
  w.t = Date.UTC(2026, 0, 15, 22);
  await w.look({ person: true }); assert.equal(w.events().length, 3); assert.equal(w.spoken.length, 2, 'silent at 22:00');
  w.speakerDown = true; w.t = Date.UTC(2026, 0, 16, 12); await w.look({}); await w.look({}, { still: true });
  await w.look({ person: true }, { s: 700 });
  assert.equal(w.events()[0].greeted, false); assert.match(w.run('status').greeting.problem, /Speaker/);
});

test('visitor photos are kept only when switched on; package photos always', async t => {
  const w = await setup(t); await w.run('camera_add', { camera: PORCH });
  await w.look({ person: true, package: 1 }); await w.look({ person: true, package: 1 }, { still: true });
  const by = k => w.events({ kind: k })[0];
  assert.equal(by('person').photo, false); assert.equal(by('package').photo, true);
  assert.throws(() => w.run('photo', { id: by('person').id }), { code: 'not_found' });
  await w.run('config_set', { set: { retention: { visitor_photos: true } } });
  await w.look({}, { s: 70 }); await w.look({}, { still: true }); await w.look({ person: true }, { s: 700 });
  assert.equal(by('person').photo, true); assert.ok(w.run('photo', { id: by('person').id }).jpeg.length);
});

test('notifications: chosen kinds only, failures shown, and phone news read once', async t => {
  const w = await setup(t); await w.run('camera_add', { camera: PORCH });
  w.run('secret_set', { name: 'webhook_url', value: 'https://hooks.test/x' });
  await w.run('config_set', { set: { notify: { enabled: true, person: false } } });
  const phone = { id: 'phone', name: 'phone', role: 'view' };
  assert.deepEqual(w.run('news', {}, phone), { has_news: false });
  await w.look({ person: true, package: 1 }); await w.look({ person: true, package: 1 }, { still: true });
  assert.deepEqual(w.sent.map(s => s.message.kind), ['package']);
  assert.equal(w.events({ kind: 'package' })[0].notified, 'sent'); assert.equal(w.events({ kind: 'person' })[0].notified, null);
  const n = w.run('news', {}, phone); assert.deepEqual([n.has_news, n.count, n.title], [true, 1, 'A package is at the front door']);
  assert.equal(w.run('news', {}, phone).has_news, false);
  w.notifyDown = true; await w.look({ package: 2 }, { s: 70 }); await w.look({ package: 2 }, { still: true });
  assert.equal(w.events({ kind: 'package' })[0].notified, 'failed'); assert.match(w.run('status').notify.problem, /500/);
});

test('looks are paid: none without a change, none past the cap, and some kept for real detections', async t => {
  const w = await setup(t); await w.run('camera_add', { camera: PORCH });
  await w.run('config_set', { set: { detection: { max_looks_per_hour: 10, recheck_s: 0 } } });
  await w.look({}); await w.look({}, { still: true }); const n = w.looks; // the second look settles how many cars are parked
  for (let i = 0; i < 20; i++) assert.equal(await w.look(null, { still: true }), 'unchanged');
  assert.equal(w.looks, n);
  const r = []; for (let i = 0; i < 20; i++) r.push(await w.look(null, { s: 65 }));
  assert.equal(w.looks, 8, 'routine looks stop at 80%'); assert.equal(r.at(-1), 'capped');
  assert.equal(await w.m.tick(w.m.camera('porch'), true), 'looked');
  w.t += 3600_000; assert.equal(await w.look(null), 'looked', 'the hour is over');
});

test('a dark or failed look changes nothing', async t => {
  const w = await setup(t); await w.run('camera_add', { camera: PORCH });
  await w.look({ package: 1 }); await w.look({ package: 1 }, { still: true });
  assert.equal(await w.look({ clear: false, package: 0 }, { s: 70 }), 'unclear');
  assert.equal(await w.look({ error: 'The vision service answered 500' }, { s: 70 }), 'failed');
  assert.equal(w.run('status').packages_waiting, 1); assert.match(w.run('status').detectors.vision.problem, /500/);
});

test('camera offline: shown with its reason, nothing recorded, recovers by itself', async t => {
  const w = await setup(t); await w.run('camera_add', { camera: PORCH });
  await w.look({ package: 1 }); await w.look({ package: 1 }, { still: true });
  w.offline = true; assert.equal(await w.look({ package: 0 }), 'offline');
  const c = w.run('status').cameras[0]; assert.deepEqual([c.state, c.problem], ['offline', 'no answer in time']);
  assert.equal(w.run('status').packages_waiting, 1);
  w.offline = false; await w.look({ package: 1 }, { s: 70 }); assert.equal(w.run('status').cameras[0].state, 'online');
  assert.equal(w.events().length, 1);
});

test('restart: the same package is not announced again', async t => {
  const w = await setup(t); await w.run('camera_add', { camera: PORCH });
  await w.look({ package: 1 }); await w.look({ package: 1 }, { still: true });
  w.m.db.close();
  const again = await setup(t, { dir: w.dir }); again.t = w.t + 600_000;
  await again.look({ package: 1 }); await again.look({ package: 1 }, { still: true });
  assert.equal(again.events().length, 1); assert.equal(again.run('status').packages_waiting, 1);
});

test('UniFi Protect alone: works without a vision service, and a detection is recorded once', async t => {
  const w = await setup(t, { vision: false, protect: true }); await w.run('camera_add', { camera: PORCH });
  await w.poll();
  const add = (id, types, extra = {}) => w.detections.push({ id, camera: PORCH.protect_id, types, score: 80, start: w.t, end: w.t + 4000, ...extra });
  add('e1', ['person']); add('e2', ['package']); add('e3', ['vehicle']); add('e4', ['person'], { camera: 'cccccccccccc' });
  await w.poll(); await w.poll(); await w.poll();
  assert.deepEqual(w.events().map(e => [e.kind, e.change, e.source]).sort(), [['package', 'delivered', 'protect'], ['person', 'arrived', 'protect'], ['vehicle', 'seen', 'protect']]);
  assert.equal(w.looks, 0);
  w.t += 200_000; w.m.closeVisits(); assert.ok(w.events({ kind: 'person' })[0].ended_at);
  w.protectDown = true; assert.equal(await w.poll(), false); assert.match(w.run('status').detectors.protect.problem, /500/);
});

test('UniFi Protect with vision: a detection makes the camera look at once, and nothing is recorded twice', async t => {
  const w = await setup(t, { protect: true }); await w.run('camera_add', { camera: PORCH });
  await w.look({}); await w.poll();
  w.scene = { package: 1, person: true };
  w.detections.push({ id: 'e1', camera: PORCH.protect_id, types: ['person', 'package'], score: 90, start: w.t, end: null });
  await w.poll(); await w.look(null, { still: true }); await w.poll();
  assert.deepEqual(w.events().map(e => e.kind).sort(), ['package', 'person']);
});

test('history limits: old events and their photos go, a package still waiting stays', async t => {
  const w = await setup(t); await w.run('camera_add', { camera: PORCH });
  await w.look({ package: 1, vehicle: 0 }); await w.look({ package: 1, vehicle: 0 }, { still: true });
  await w.look({ package: 1, vehicle: 1 }, { s: 70 }); await w.look({ package: 1, vehicle: 1 }, { still: true });
  const car = w.events({ kind: 'vehicle' })[0]; assert.ok(w.m.photo(car.id));
  w.t += 91 * 86400_000; w.m.tidy();
  assert.deepEqual(w.events().map(e => e.kind), ['package']); assert.equal(w.m.photo(car.id), null);
});

test('parts: model answers, change check, quiet hours', () => {
  const c = (choice, confidence = 0.9) => ({ type: 'choice', choice, confidence });
  assert.deepEqual(read({ view: c('unclear') }), { clear: false });
  const r = read({ view: c('clear'), person: { type: 'noul', noul: 0.5 }, package: c('two'), vehicle: c('one', 0.3) });
  assert.deepEqual([r.person, r.package, r.vehicle], [undefined, 2, undefined], 'unsure answers are left out');
  assert.equal(read({ view: c('clear'), package: c('three_or_more') }).package, 3);
  const a = Buffer.alloc(2304, 100), brighter = Buffer.alloc(2304, 140), moved = Buffer.from(a).fill(200, 0, 200);
  assert.equal(changed(a, brighter, 'high'), false, 'a cloud passing'); assert.equal(changed(a, moved, 'normal'), true); assert.equal(settle(a, moved)[0], 110);
  const at = h => Date.UTC(2026, 6, 1, h);
  assert.deepEqual([21, 23, 3, 8, 12].map(h => isQuiet('21:00', '08:00', at(h), 'UTC')), [true, true, true, false, false]);
  assert.equal(isQuiet('08:00', '08:00', at(8), 'UTC'), false);
});
