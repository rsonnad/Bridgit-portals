// The three painters, big photos and keeping.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rig, JPEG } from './kit.mjs';
import { typeOf } from '../lib/images.mjs';

test('a painter that never sees the photo needs a description', async t => {
  const r = await rig(t, { set: { dog: { description: null } } });
  assert.throws(() => r.make(), e => e.code === 'dog_not_described'); assert.equal(r.phone.calls.length, 0);
});

test('photo effects paint from the photo, on this computer, for nothing', async t => {
  const r = await rig(t, { phone: false, set: { painter: { kind: 'effects' }, check: { enabled: false }, limits: { per_day: 10 } } });
  for (const style of ['oil', 'watercolour', 'pop-art', 'pencil']) {
    const p = await r.done(r.make({ style, origin: 'upload', photo: JPEG }));
    assert.equal(p.state, 'painted', p.reason); assert.equal(typeOf(r.m.read(p, 'picture')), 'image/jpeg'); assert.notDeepEqual(r.m.read(p, 'picture'), JPEG); assert.equal(p.cost_usd, 0);
  }
  assert.equal(r.phone.calls.length, 0);
});

test('your own service gets the cropped photo; an unclear answer waits for you', async t => {
  const r = await rig(t, { set: { painter: { kind: 'service', service_url: 'https://paint.example/v1', service_model: 'm1' } } }), sent = [];
  r.m.secrets.set('painter_key', 'pk'); const real = r.m.fetch; let answer = () => Response.json({ data: [{ b64_json: JPEG.toString('base64') }] });
  r.m.fetch = async (u, o) => { sent.push({ u, o }); return answer(); };
  let p = await r.done(r.make()); assert.equal(p.state, 'painted', p.reason);
  assert.equal(sent[0].u, 'https://paint.example/v1/images/edits'); assert.equal(sent[0].o.headers.authorization, 'Bearer pk');
  assert.ok(sent[0].o.body.get('image').size > 100); assert.match(sent[0].o.body.get('prompt'), /dog in this photo/); assert.equal(p.cost_usd, 0.05); assert.equal(p.cost_estimated, true);
  answer = () => { throw new TypeError('fetch failed'); };
  p = await r.done(r.make()); assert.equal(p.state, 'unsure'); assert.equal(sent.length, 2, 'not asked again by itself');
  answer = () => Response.json({ error: { message: 'Bad size' } }, { status: 400 });
  p = await r.done(r.m.retry(p.id, true)); assert.equal(p.state, 'failed'); assert.match(p.reason, /Bad size/); r.m.fetch = real;
});

test('old portraits go, favourites stay', async t => {
  const r = await rig(t, { set: { keep: { days: 30 } } }), a = await r.done(r.make()), b = await r.done(r.make());
  r.m.db.set(b.id, { favorite: true }, 1); r.clock.t += 31 * 86_400_000; r.m.tidy();
  assert.equal(r.m.db.get(a.id), null); assert.equal(r.m.read(a, 'picture'), null); assert.ok(r.m.read(b, 'picture'));
});

test('a big photo is made smaller before the check', async t => {
  const r = await rig(t), big = Buffer.concat([JPEG, Buffer.alloc(1_300_000)]);
  const p = await r.done(r.make({ origin: 'upload', photo: big })); assert.equal(p.state, 'painted', p.reason);
  const sent = r.phone.calls.find(c => c.call === 'POST /v1/images/find').body.data_base64; assert.ok(sent.length < 100_000); assert.equal(typeOf(Buffer.from(sent, 'base64')), 'image/jpeg');
});
