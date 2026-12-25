// The tale as a person makes it. Run all: node --test portals/a-sorta-fairytale-about-me/package/
import test from 'node:test';
import assert from 'node:assert/strict';
import { card, device, no, ok, settle, STORY } from './fixture.mjs';
const count = (f, path, method) => f.calls.filter(c => c.path === path && (!method || c.method === method)).length;
const start = (handler, options) => { const d = device(); return Object.assign(card(r => handler?.(r) ?? d.answer(r), options), { rows: d.rows }); };

test('capture, context, story and narration run in order with compact ids and bounded chunks', async () => {
  const f = start(); await f.tale('wild');
  const p = f.paths(); assert.ok(p.indexOf('/v1/camera/video') < p.indexOf('/v1/story/generate'));
  assert.deepEqual(f.calls.filter(x => x.path === '/v1/services/context').map(x => x.body.service), ['places', 'airquality']);
  const story = f.calls.find(x => x.path === '/v1/story/generate').body;
  assert.equal(story.mode, 'wild'); assert.equal(story.portrait_capture_id, 'portrait'); assert.equal(story.frame_capture_ids.length, 2);
  assert.equal(f.rows.stories.length, 1); assert.deepEqual(f.rows.stories[0].result, { title: 'A tiny kingdom', narration: STORY, mode: 'wild' });
  const voices = f.calls.filter(x => x.path === '/v1/speech/speak'); assert.ok(voices.length > 1);
  assert.ok(voices.every(x => x.body.text.length <= 600 && ['now', 'queue'].includes(x.body.replace) && x.body.task_key === 'fairytale_narration'));
  assert.equal(f.node('storyTitle').textContent, 'A tiny kingdom'); assert.equal(f.node('status').textContent, 'The end.');
});
test('a failed history write leaves the story readable and never repeats generation', async () => {
  const f = start(r => r.method === 'POST' && r.path === '/v1/applet/tables/stories/rows' ? no('Storage full') : null); await f.tale();
  assert.equal(f.node('saveError').hidden, false); assert.match(f.node('saveError').textContent, /Storage full/);
  assert.equal(f.node('storyTitle').textContent, 'A tiny kingdom'); assert.equal(count(f, '/v1/story/generate'), 1); assert.equal(f.rows.runs[0].status, 'partial');
});
test('Stop rejects a late story response and never starts narration', async () => {
  let resolve; const f = start(r => r.path === '/v1/story/generate' ? new Promise(done => resolve = done) : null);
  await f.capture(); const run = f.node('create').onclick(); await settle(); await f.node('stop').onclick();
  resolve(ok({ title: 'Late', narration: 'Never speak this' })); await run; await settle();
  assert.equal(count(f, '/v1/speech/speak'), 0); assert.equal(f.node('status').textContent, 'Stopped.'); assert.equal(f.rows.stories.length, 0);
  assert.equal(count(f, '/v1/story/stop'), 1); assert.equal(f.rows.runs[0].status, 'stopped'); assert.equal(f.rows.runs[0].steps.find(s => s.id === 'story').state, 'stopped');
});
test('missing provider keys produce an actionable error and no model call', async () => {
  const f = start(r => r.path === '/v1/services/context' ? no('Configure Google Maps before using places.') : null); await f.tale();
  assert.match(f.node('status').textContent, /Configure Google/); assert.equal(count(f, '/v1/story/generate'), 0);
  assert.equal(f.rows.runs[0].status, 'failed'); assert.match(f.rows.runs[0].error, /Configure Google/);
});
test('the illustration starts beside the narration and does not block it', async () => {
  let release; const f = start(r => r.path === '/v1/story/image' ? new Promise(done => release = done) : null);
  await f.capture(); const run = f.node('create').onclick(); await settle();
  assert.ok(count(f, '/v1/speech/speak')); const image = f.calls.find(r => r.path === '/v1/story/image').body;
  assert.ok(image.request_id.startsWith('fairytale-')); assert.equal(image.title, 'A tiny kingdom');
  release(ok({ interaction_id: 1 })); await run; assert.equal(f.node('status').textContent, 'The end.');
});
test('image failure leaves the narration intact; narration failure leaves the story and picture intact', async () => {
  const f = start(r => r.path === '/v1/story/image' ? no('Monthly image allowance exhausted') : null); await f.tale();
  assert.ok(count(f, '/v1/speech/speak')); assert.match(f.node('status').textContent, /allowance exhausted/);
  const g = start(r => r.path === '/v1/speech/speak' ? no('Voice is down') : null); await g.tale();
  assert.equal(g.node('result').hidden, false); assert.match(g.node('status').textContent, /Voice is down/); assert.equal(count(g, '/v1/story/image'), 1);
  assert.equal(count(g, '/v1/story/stop'), 0, 'the picture card is not cancelled'); assert.equal(g.rows.runs[0].status, 'partial');
});
test('capture buttons give immediate progress and require the native viewfinder', async () => {
  let complete; const f = start(r => r.path === '/v1/camera/video' ? new Promise(done => complete = done) : null);
  await settle(); f.node('kind').onclick(); const run = f.node('panorama').onclick();
  assert.match(f.node('status').textContent, /Opening the video camera/); assert.equal(f.node('panorama').disabled, true); assert.equal(f.node('stop').hidden, false);
  assert.equal(f.calls.find(r => r.path === '/v1/camera/video').body.viewfinder, true);
  complete(ok({ video_capture_id: 'v1', frames: [{ capture_id: 'a' }, { capture_id: 'b' }] })); await run;
  assert.equal(f.node('sceneState').textContent, '✓ Video ready'); assert.equal(f.node('photoStep').hidden, false);
});
test('accepted captures can be played, deleted and replaced without keeping old videos', async () => {
  const f = start(); await f.capture(); await f.node('stop').onclick(); await f.node('playVideo').onclick();
  assert.ok(f.calls.some(r => r.path === '/v1/camera/video/review' && r.body.capture_id === 'video1'));
  await f.node('panorama').onclick(); assert.equal(count(f, '/v1/captures/video1', 'DELETE'), 1);
  await f.node('deleteVideo').onclick(); assert.equal(f.node('videoReview').hidden, true); assert.equal(f.node('create').disabled, true);
  await f.node('deletePhoto').onclick(); assert.equal(f.node('photoReview').hidden, true);
});
test('Stop during replacement cleanup keeps the newly accepted capture', async () => {
  let videos = 0, release; const f = start(r => {
    if (r.path === '/v1/camera/video') { videos++; return ok({ video_capture_id: 'v' + videos, frames: [{ capture_id: 'a' + videos }, { capture_id: 'b' + videos }] }); }
    if (r.method === 'DELETE' && r.path === '/v1/captures/a1') return new Promise(done => release = done);
  });
  await f.capture(); await f.node('stop').onclick(); const again = f.node('panorama').onclick(); await settle();
  await f.node('stop').onclick(); release(ok({ deleted: true })); await again;
  assert.equal(f.node('create').disabled, false); assert.equal(f.node('sceneState').textContent, '✓ Video ready');
});
test('accepting the portrait prepares everything behind the reveal button', async () => {
  const f = start(); await f.capture(); await settle();
  assert.ok(f.calls.some(r => r.path === '/v1/speaker/play' && r.body.loop === false && r.body.url.endsWith('fairytale-quiet-intro.mp3')));
  for (const path of ['/v1/story/image', '/v1/speech/speak']) assert.equal(f.calls.find(r => r.path === path).body.wait_for_reveal, true);
  assert.equal(count(f, '/v1/story/reveal'), 0); assert.equal(f.node('result').hidden, true); assert.equal(f.portal.state.waiting_for, 'reveal'); assert.equal(f.portal.state.title, null);
  await f.node('create').onclick(); assert.equal(count(f, '/v1/story/reveal'), 1); assert.equal(f.node('result').hidden, false);
});
test('one step shows at a time, from a style to a single reveal', async () => {
  let finish; const f = start(r => r.path === '/v1/story/generate' ? new Promise(done => finish = done) : null);
  await settle(); assert.equal(f.node('styleStep').hidden, false); assert.equal(f.node('videoStep').hidden, true);
  await f.capture('wild'); assert.equal(f.node('photoStep').hidden, true); assert.equal(f.node('makeStep').hidden, false);
  const run = f.node('create').onclick(); assert.equal(f.node('create').hidden, true); assert.match(f.node('status').textContent, /Making your story/);
  await settle(); finish(ok({ title: 'T', narration: 'N.', mode: 'wild', presentation_token: '1' })); await run;
  assert.equal(f.node('makeStep').hidden, true); await f.node('another').onclick(); assert.equal(f.node('styleStep').hidden, false); assert.equal(f.node('result').hidden, true);
});
