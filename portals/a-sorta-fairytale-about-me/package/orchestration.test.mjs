// The declared steps, the run record and recovery. Run all: node --test portals/a-sorta-fairytale-about-me/package/
import test from 'node:test';
import assert from 'node:assert/strict';
import { card, device, no, ok, pkg, settle } from './fixture.mjs';
const count = (f, path, method) => f.calls.filter(c => c.path === path && (!method || c.method === method)).length;
const start = (handler, options) => { const d = device(); return Object.assign(card(r => handler?.(r) ?? d.answer(r), options), { rows: d.rows }); };

test('the declaration is sound: needs name earlier steps, switches name settings, links name nodes', () => {
  const { orchestration: o, topology: t, settings, agent } = pkg.ui.card.data, seen = new Set(), keys = new Set(settings.map(s => s.key));
  for (const s of o.steps) {
    assert.ok(s.needs.every(n => seen.has(n)), s.id); seen.add(s.id); assert.ok((s.when || []).every(k => keys.has(k)), s.id);
    assert.ok(['stop', 'continue', 'wait'].includes(s.on_failure) || keys.has(s.on_failure.setting), s.id);
    if (s.by !== 'you') assert.ok(s.timeout_s > 0, s.id + ' needs a time limit');
  }
  const nodes = new Set(t.nodes.map(n => n.id)); for (const l of t.links) assert.ok(nodes.has(l.from) && nodes.has(l.to));
  for (const n of t.nodes) assert.ok((n.when || []).every(k => keys.has(k)));
  assert.ok(agent.functions.every(f => /^[a-z][a-z0-9_]{0,39}$/.test(f.name) && f.description.length <= 200));
});
test('a finished run is recorded with every step, its settings and cost, and without private content', async () => {
  const f = start(); await f.tale('wild'); const [r] = f.rows.runs, steps = Object.fromEntries(r.steps.map(s => [s.id, s.state]));
  assert.equal(f.rows.runs.length, 1); assert.equal(r.status, 'done'); assert.equal(r.style, 'wild'); assert.ok(r.ended_at); assert.equal(r.story_title, 'A tiny kingdom'); assert.equal(r.cost_usd, 0.024);
  assert.equal(r.settings.frame_count, 6); assert.equal(f.rows.stories[0].run_id, r.run_id); assert.equal(steps.cleanup, 'skipped');
  assert.ok(Object.entries(steps).every(([id, s]) => id === 'cleanup' || s === 'done')); assert.ok(Buffer.byteLength(JSON.stringify(r)) < 4096);
  assert.doesNotMatch(JSON.stringify(r), /latitude|longitude|Hidden Alley|You found/); assert.match(f.text('runs'), /A tiny kingdom[\s\S]*Finished[\s\S]*Write the story/);
});
test('a failed run record never holds up the tale, and says so', async () => {
  const f = start(r => /tables\/runs/.test(r.path) && r.method !== 'GET' ? no('Table full') : null); await f.tale();
  assert.equal(f.node('status').textContent, 'The end.'); assert.match(f.text('runs'), /could not be recorded. Table full/);
});
test('trying again after the story fails keeps the captures and place results', async () => {
  let fail = true; const f = start(r => r.path === '/v1/story/generate' && fail ? (fail = false, no('The model is busy.')) : null); await f.tale();
  assert.match(f.node('status').textContent, /model is busy. Try again/); assert.equal(f.node('create').disabled, false);
  await f.node('create').onclick(); await settle();
  assert.equal(f.node('status').textContent, 'The end.'); assert.equal(count(f, '/v1/location'), 1); assert.equal(count(f, '/v1/services/context'), 2); assert.equal(count(f, '/v1/camera/video'), 1);
  assert.deepEqual(f.rows.runs.map(r => r.status), ['failed', 'done']);
  assert.ok(f.calls.filter(r => r.path === '/v1/story/generate').every(r => r.body.context.places.data.secret_place));
});
test('when the reveal comes after the hold expired, narration and picture are prepared once more', async () => {
  let clock = 1e12, expire = []; const f = start(r => ['/v1/speech/speak', '/v1/story/image'].includes(r.path) && r.body.wait_for_reveal ? new Promise(done => expire.push(done)) : null, { now: () => clock });
  await f.capture(); await settle(); assert.equal(expire.length, 2); clock += 181000; expire.forEach(done => done(no('Timed out'))); await settle();
  assert.equal(count(f, '/v1/story/image'), 1, 'nothing is repeated before the tap'); assert.equal(f.portal.state.waiting_for, 'reveal');
  await f.node('create').onclick(); await settle(); const images = f.calls.filter(r => r.path === '/v1/story/image').map(r => r.body);
  assert.equal(images.length, 2); assert.equal(images[0].request_id, images[1].request_id); assert.equal(images[1].wait_for_reveal, false); assert.equal(f.node('status').textContent, 'The end.'); assert.equal(f.rows.runs[0].status, 'done');
});
test('a run left behind by a closed applet is marked interrupted; a recent one is left alone', async () => {
  const old = m => ({ status: 'running', run_id: 'run' + m, started_at: new Date(Date.now() - m * 6e4).toISOString(), updated_at: new Date(Date.now() - m * 6e4).toISOString(), steps: [] });
  const d = device({ runs: [{ id: 'a', ...old(30) }, { id: 'b', ...old(2) }] }), f = card(d.answer); await settle();
  assert.deepEqual(d.rows.runs.map(r => r.status), ['interrupted', 'running']); assert.match(f.text('runs'), /Interrupted/);
});
test('a video too short for two pictures is refused and its pieces deleted', async () => {
  const f = start(r => r.path === '/v1/camera/video' ? ok({ video_capture_id: 'v', frames: [{ capture_id: 'a' }] }) : null); await settle(); f.node('kind').onclick(); await f.node('panorama').onclick();
  assert.match(f.node('status').textContent, /too short/); assert.equal(f.node('videoStep').hidden, false); assert.equal(count(f, '/v1/captures/v', 'DELETE'), 1);
});
