// Settings, the agent functions, Setup and the package. Run all: node --test portals/a-sorta-fairytale-about-me/package/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { card, device, no, pkg, settle } from './fixture.mjs';
const count = (f, path, method) => f.calls.filter(c => c.path === path && (!method || c.method === method)).length;
const plain = x => JSON.parse(JSON.stringify(x));
const start = (handler, options) => { const d = device(); return Object.assign(card(r => handler?.(r) ?? d.answer(r), options), { rows: d.rows }); };

test('settings change what is captured, sent and told', async () => {
  const f = start(null, { config: { video_seconds: 10, frame_count: 4, portrait_timer: 3, portrait_camera: 'rear', use_places: false, use_air: false, intro_music: false, narrate: false, illustrate: false, delete_captures: true } }); await f.tale();
  const video = f.calls.find(r => r.path === '/v1/camera/video').body, photo = f.calls.find(r => r.path === '/v1/camera/snapshot').body;
  assert.deepEqual([video.duration_seconds, video.extract_frames, photo.countdown_seconds, photo.camera], [10, 4, 3, 'rear']);
  for (const p of ['/v1/location', '/v1/services/context', '/v1/speaker/play', '/v1/speech/speak', '/v1/story/image']) assert.equal(count(f, p), 0, p);
  assert.deepEqual(plain(f.calls.find(r => r.path === '/v1/story/generate').body.context), {}); assert.equal(f.node('result').hidden, false); assert.equal(f.node('status').textContent, 'The end.');
  for (const id of ['frame1', 'frame2', 'video1', 'portrait']) assert.equal(count(f, '/v1/captures/' + id, 'DELETE'), 1);
  assert.doesNotMatch(f.node('consent').textContent, /location/);
});
test('with "carry on without", a place failure or no location still makes a story', async () => {
  for (const bad of ['/v1/location', '/v1/services/context']) {
    const f = start(r => r.path === bad ? no('Unavailable') : null, { config: { if_place_fails: 'continue' } }); await f.tale();
    assert.equal(count(f, '/v1/story/generate'), 1); assert.equal(f.rows.runs[0].status, 'partial'); assert.equal(f.node('result').hidden, false);
  }
});
test('a set style goes straight to filming', async () => {
  const f = start(null, { config: { default_style: 'wild' } }); await settle(); assert.equal(f.node('videoStep').hidden, false); assert.equal(f.node('flavor').value, 'wild');
});
test('the agent reads and changes settings through the table or the open applet, with one check', async () => {
  const d = device(), f = card(d.answer, { config: { places_limit: 3 } }); await settle();
  assert.deepEqual(plain(f.portal.functions.map(x => x[0])), pkg.ui.card.data.agent.functions.map(x => x.name));
  const value = (c, k) => plain(c.settings.find(s => s.key === k));
  let c = await f.portal.call('get_config', {}); assert.equal(c.settings.length, 15); assert.equal(value(c, 'places_limit').source, 'install'); assert.equal(value(c, 'narrate').source, 'default');
  c = await f.portal.call('set_config', { changes: { video_seconds: 12, narrate: false } }); assert.deepEqual([value(c, 'video_seconds').value, value(c, 'video_seconds').source, value(c, 'narrate').value], [12, 'saved', false]);
  await assert.rejects(() => f.portal.call('set_config', { changes: { video_seconds: 9, frame_count: 99 } }), /2 to 8/); await assert.rejects(() => f.portal.call('set_config', { changes: { nope: 1 } }), /no setting nope/); assert.equal(d.rows.settings[0].video_seconds, 12, 'one bad change refuses all');
  Object.assign(d.rows.settings[0], { frame_count: 3, places_radius_m: 9 }); c = await f.portal.call('get_config', {}); // as PATCH …/tables/settings/rows/{row} does
  assert.equal(value(c, 'frame_count').value, 3); assert.equal(value(c, 'places_radius_m').value, 500); assert.match(value(c, 'places_radius_m').problem, /ignored.*50 to 1000/); assert.match(f.text('settings'), /is ignored/);
  c = await f.portal.call('reset_config', { keys: ['video_seconds'] }); assert.equal(value(c, 'video_seconds').value, 20); c = await f.portal.call('reset_config', {}); assert.ok(c.settings.every(s => s.source !== 'saved')); assert.equal(d.rows.settings.length, 1);
});
test('a setting that did not save says so and the old value stays', async () => {
  const f = start(r => /tables\/settings/.test(r.path) && r.method === 'POST' ? no('Storage full') : null); await settle();
  await assert.rejects(() => f.portal.call('set_config', { changes: { narrate: false } }), /Storage full/); assert.equal((await f.portal.call('get_config', {})).settings.find(s => s.key === 'narrate').value, true);
});
test('agent functions cannot film, spend, reveal or drop captures; status and views work', async () => {
  const f = start(); await settle(); const before = f.calls.length;
  await f.portal.call('start_tale', { style: 'kind' }); assert.equal((await f.portal.call('get_status', {})).waiting_for, 'scene');
  await f.portal.call('show_view', { view: 'setup' }); await f.portal.call('get_orchestration', {}); await f.portal.call('get_topology', {});
  assert.ok(f.calls.slice(before).every(c => (c.method === 'GET' && /tables/.test(c.path)))); assert.equal(f.node('setupView').hidden, false);
  await f.node('panorama').onclick(); await assert.rejects(() => f.portal.call('start_tale', { style: 'wild' }), /captures waiting/);
  await f.node('portrait').onclick(); await assert.rejects(() => f.portal.call('start_tale', { style: 'wild' }), /being made/); await f.node('create').onclick(); await settle();
  assert.equal(f.rows.runs[0].started_by, 'agent'); assert.equal((await f.portal.call('open_story', { id: f.rows.stories[0].id })).title, 'A tiny kingdom');
  await assert.rejects(() => f.portal.call('constructor', {}), /no function/); assert.ok(Buffer.byteLength(JSON.stringify(await f.portal.call('get_orchestration', {}))) < 16384);
});
test('setup shows the steps, the device map with what is off, and every setting', async () => {
  const f = start(null, { config: { illustrate: false } }); await settle(); const map = f.text('topology');
  assert.match(map, /This device[\s\S]*Bridgit Cloud[\s\S]*GLM 5.3 Flash/); assert.match(map, /Sunburst \(off\)/); assert.match(f.text('steps'), /Draw the illustration[\s\S]*Off/);
  for (const s of pkg.ui.card.data.settings) assert.ok(f.text('settings').includes(s.label), s.key);
});

test('package: inputs, settings columns and card bindings come from one list; limits and hash hold; 1.3 data is kept', () => {
  const keys = pkg.ui.card.data.settings.map(s => s.key), t = Object.fromEntries(pkg.processing.tables.map(x => [x.id, x]));
  for (const o of [pkg.config_schema.properties, pkg.defaults, pkg.ui.inputs, t.settings.columns, pkg.ui.card.data.config]) assert.deepEqual(Object.keys(o), keys);
  assert.ok(pkg.processing.tables.length <= 3 && pkg.processing.tables.every(x => Object.keys(x.columns).length <= 16)); assert.equal(t.settings.max_rows, 1);
  assert.deepEqual([t.stories.keep_days, t.stories.max_rows, t.stories.columns.result.type, t.stories.columns.status.options], [365, 200, 'json', ['done', 'failed']]);
  const { text, sha256 } = pkg.assets['card.html']; assert.equal(createHash('sha256').update(text).digest('hex'), sha256); assert.equal(text, readFileSync(new URL('card.html', import.meta.url), 'utf8'));
  assert.ok(Buffer.byteLength(text) <= 49152); const daily = pkg.budget.limits.find(l => l.per === 'day'); assert.ok(daily.usd >= 1.1 && daily.usd <= 2);
});
