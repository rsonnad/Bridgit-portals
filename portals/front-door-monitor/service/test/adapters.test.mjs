// The adapters against real HTTP servers and a real ffmpeg.
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { DRIVE, PORCH } from './helpers.mjs';
import * as cams from '../lib/cameras.mjs';
import * as jpeg from '../lib/jpeg.mjs';
import * as outputs from '../lib/outputs.mjs';
import { look } from '../lib/vision.mjs';

const listen = async (t, s) => { await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => { s.close(); s.closeAllConnections(); }); return `http://127.0.0.1:${s.address().port}`; };
const picture = () => jpeg.ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', '-f', 'mjpeg', 'pipe:1']);

test('adapters: go2rtc pictures and stream names, the vision request, signed notifications, the speaker', async t => {
  const shot = await picture(), seen = []; let answer;
  const url = await listen(t, http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c; seen.push({ url: req.url, headers: req.headers, body: b });
    if (req.url.startsWith('/api/frame.jpeg?src=porch')) return res.end(shot);
    if (req.url === '/api/streams') return res.end(JSON.stringify({ 'porch-med': { producers: [{ url: 'rtspx://user:hunter2@x' }] }, 'bad name': {} }));
    if (req.url === '/v1/clef') return res.end(JSON.stringify(answer));
    if (req.url.startsWith('/Front%20Speaker/say/')) return res.end('{}');
    if (req.url === '/flaky' && seen.filter(s => s.url === '/flaky').length < 2) { res.statusCode = 503; return res.end(); }
    if (req.url === '/flaky') return res.end();
    res.statusCode = 404; res.end();
  }));
  const s = { go2rtc_url: url }, none = { get: () => null };
  assert.ok((await cams.snapshot(PORCH, s, none)).equals(shot));
  await assert.rejects(cams.snapshot({ ...PORCH, source: { type: 'go2rtc', stream: 'gone' } }, s, none), /no stream named gone/);
  assert.deepEqual(await cams.streams(s), ['porch-med']);
  await assert.rejects(cams.snapshot(DRIVE, s, { get: () => 'rtsp://user:hunter2@127.0.0.1:1/x' }), e => !e.message.includes('hunter2') && /no picture/.test(e.message));
  answer = { answers: { view: { type: 'choice', choice: 'clear', confidence: 1 }, person: { type: 'noul', noul: 0.97 }, package: { type: 'choice', choice: 'one', confidence: 0.8 } } };
  const r = await look(shot, ['person', 'package'], { url: url + '/v1/clef', token: 'tok' }); assert.deepEqual([r.clear, r.person, r.package], [true, true, 1]);
  const sent = JSON.parse(seen.at(-1).body); assert.deepEqual(Object.keys(sent.questions), ['view', 'person', 'package']); assert.ok(sent.images[0].base64.length > 1000); assert.equal(seen.at(-1).headers.authorization, 'Bearer tok');
  const secret = 'whsec_' + Buffer.alloc(24, 7).toString('base64');
  await outputs.notify({ url: url + '/flaky', format: 'json', secret, message: { title: 'T' }, waits: [5] });
  const [a, b] = seen.filter(x => x.url === '/flaky'); assert.equal(a.headers['webhook-id'], b.headers['webhook-id'], 'a retry keeps its id');
  assert.equal(b.headers['webhook-signature'], 'v1,' + createHmac('sha256', Buffer.alloc(24, 7)).update(`${b.headers['webhook-id']}.${b.headers['webhook-timestamp']}.${b.body}`).digest('base64'));
  await outputs.speak({ sonos_url: url, room: 'Front Speaker', text: 'Hi / there?', volume: 30 }); assert.equal(seen.at(-1).url, '/Front%20Speaker/say/Hi%20%2F%20there%3F/en-us/30');
});
