// The real camera code against a stand-in Tapo: RTSP, ONVIF, discovery, and the whole service from "no camera" to a verdict.
process.env.KITCHEN_TEST_LOOPBACK = '1';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { WS_ANSWER, fakeTapo, fakeVision, tdpAnswer } from './fake-tapo.mjs';
import { frame, info, knock, tryCamera } from '../lib/camera.mjs';
import { discover } from '../lib/discover.mjs';
import { gray, changed, isJpeg } from '../lib/jpeg.mjs';

const patient = (c, a) => frame(c, a, 90_000), io = { frame: patient, info, knock }; // busy test machines start ffmpeg slowly
const until = async (what, ms = 90_000) => { for (const end = Date.now() + ms; ;) { const v = await what(); if (v) return v; if (Date.now() > end) throw new Error('waited too long'); await new Promise(r => setTimeout(r, 200)); } };

test('a Tapo camera: picture, model, clear reasons, and no password in the process list', { timeout: 240_000 }, async t => {
  const tapo = await fakeTapo(), cam = { ...tapo, stream: 'stream1' }; t.after(() => tapo.close());
  const seen = new Set(), spy = setInterval(() => { for (const p of readdirSync('/proc').filter(x => /^\d+$/.test(x))) try { const a = readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0'); if (/ffmpeg$/.test(a[0]) && a.includes('concat')) seen.add(a.join(' ')); } catch { /* gone */ } }, 20);
  const r = await tryCamera(cam, tapo, io); clearInterval(spy);
  assert.ok(r.ok, JSON.stringify(r.steps)); assert.ok(isJpeg(r.jpeg)); assert.equal(r.model, 'Tapo C210'); assert.equal(r.firmware, '1.4.2', 'signed in although the camera’s clock is two hours off');
  if (process.platform === 'linux') { assert.ok(seen.size, 'ffmpeg was seen'); for (const a of seen) assert.doesNotMatch(a, /kitchen|p%40ss|rtsp:/); }
  const before = await gray(r.jpeg); tapo.show('dirty'); assert.ok(changed(before, await gray(await patient(cam, tapo)), 'normal'), 'a dirty kitchen is a changed picture');
  const [pw, path, closed, silent] = await Promise.all([tryCamera(cam, { username: 'kitchen', password: 'wrong' }, io), tryCamera({ ...cam, stream: 'stream7' }, tapo, io), tryCamera({ ...cam, port: 1 }, tapo, io), tryCamera(cam, tapo, { ...io, knock: async () => 'silent' })]);
  assert.match(pw.problem, /refused the user name or password/); assert.equal(pw.field, 'password'); assert.match(path.problem, /no stream7/); assert.match(closed.problem, /isn’t streaming/); assert.match(silent.problem, /Nothing answers/);
  for (const x of [pw, path, closed, silent]) assert.doesNotMatch(JSON.stringify(x), /wrong|w\/ord|rtsp:/);
});
const ONE = [{ host: '127.0.0.1', model: 'C210', tapo: true, device_id: 'AABBCC001122' }];
test('discovery asks both ways and joins the answers; being unable to ask is not "no camera"', async () => {
  const answers = { 20002: tdpAnswer(), 3702: WS_ANSWER }, lan = { address: '192.168.1.20', broadcast: '192.168.1.255', has: ip => ip.startsWith('192.168.1.') }, sent = [];
  const open = (code, from = '192.168.1.85') => () => { const on = {}; return { on: (k, f) => { on[k] = f; }, bind: (p, a, f) => setImmediate(f), setBroadcast() {}, setMulticastInterface() {}, setMulticastTTL() {}, close() {},
    send: (b, port, address, done) => { sent.push(`${address}:${port}`); done(code ? Object.assign(new Error(code), { code }) : null); if (!code && answers[port]) setImmediate(() => on.message(answers[port], { address: from })); } }; };
  assert.deepEqual(await discover({ networks: [lan], wait: 900, open: open() }), [{ ...ONE[0], host: '192.168.1.85' }]);
  assert.deepEqual([...new Set(sent)].sort(), ['192.168.1.255:20002', '192.168.1.255:20004', '239.255.255.250:3702', '255.255.255.255:20002', '255.255.255.255:20004']);
  assert.deepEqual(await discover({ networks: [lan], wait: 900, open: open(null, '10.9.9.9') }), [], 'an answer from another network is ignored');
  await assert.rejects(discover({ networks: [lan], wait: 900, open: open('EPERM') }), /may not ask on the network \(EPERM\)/); await assert.rejects(discover({ networks: [] }), /no home network/);
});
test('discovery over real UDP', { timeout: 60_000 }, async t => {
  const tapo = await fakeTapo(); t.after(() => tapo.close());
  const go = () => discover({ networks: [tapo.network], ports: tapo.ports, wait: 1500 });
  try { await go(); } catch (e) { if (/EPERM/.test(e.message)) return t.skip('this machine blocks UDP'); throw e; }
  assert.deepEqual(await until(async () => { const l = await go(); return l[0]?.device_id && l; }, 50_000), ONE);
});
test('the service, from no camera to a verdict, over its API', { timeout: 280_000 }, async t => {
  const [tapo, vision] = await Promise.all([fakeTapo(), fakeVision()]), dir = mkdtempSync(join(tmpdir(), 'kitchen-e2e-')), main = new URL('../main.mjs', import.meta.url).pathname;
  const env = { ...process.env, KITCHEN_STATE: dir, STATE_DIRECTORY: '', KITCHEN_TEST_LOOPBACK: '1' };
  const cli = (args, input = '') => new Promise((ok, no) => { const p = spawn(process.execPath, [main, ...args], { env }); let o = '', e = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => e += d); p.on('close', c => c ? no(new Error(e)) : ok(o)); p.stdin.end(input); });
  const key = (await cli(['access', 'add', 'test', '--configure'])).split('\n')[0], viewer = (await cli(['access', 'add', 'phone'])).split('\n')[0];
  await cli(['set', 'vision.url', vision.url]); await cli(['secret', 'set', 'vision_token'], 'test-token\n'); await cli(['set', 'camera_search', 'false']);
  let log = '', port; const start = () => { log = ''; const p = spawn(process.execPath, [main, 'serve'], { env: { ...env, KITCHEN_LISTEN: '127.0.0.1:0' } }); p.stdout.on('data', d => log += d); p.stderr.on('data', d => log += d); return p; };
  let p = start(); t.after(() => { p.kill('SIGKILL'); tapo.close(); vision.close(); rmSync(dir, { recursive: true, force: true }); });
  const up = async () => { port = await until(() => /"port":(\d+)/.exec(log)?.[1]); };
  const api = async (method, path, body, k = key) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: 'Bearer ' + k }, body: body && JSON.stringify(body) }), b = Buffer.from(await r.arrayBuffer()); return { code: r.status, body: r.headers.get('content-type').startsWith('image/') ? b : JSON.parse(b) }; };
  await up();
  let s = (await api('GET', '/v1/status')).body; assert.equal(s.camera.state, 'not_added'); assert.deepEqual(s.todo.map(x => x.id), ['add_camera']); assert.equal(s.kitchen, null);
  assert.equal((await api('GET', '/v1/camera/frame.jpeg')).body.error, 'no_camera'); assert.equal((await api('POST', '/v1/checks')).body.error, 'no_camera');
  // The one remaining step: add the camera.
  const cam = { host: tapo.host, port: tapo.port, onvif_port: tapo.onvif_port, username: tapo.username, password: tapo.password };
  vision.answer = { sink: 'dirty', left_dishes: 0.9 }; tapo.show('dirty');
  const add = async () => { for (let i = 0; ; i++) { const r = await api('PUT', '/v1/camera', cam); if (r.code === 200 || i === 4) return r; } }; // the 20 s limit can be short on a busy test machine
  const added = await add(); assert.equal(added.code, 200, JSON.stringify(added.body)); assert.equal(added.body.camera.model, 'Tapo C210'); assert.doesNotMatch(JSON.stringify(added.body), /w\/ord/);
  s = await until(async () => { const x = (await api('GET', '/v1/status')).body; return x.kitchen && x; }, 150_000);
  assert.equal(s.camera.state, 'online'); assert.equal(s.kitchen.verdict, 'dirty'); assert.deepEqual(s.kitchen.needs_cleaning, [{ area: 'sink', level: 'dirty', text: 'Sink: needs cleaning' }]); assert.deepEqual(s.kitchen.items, ['dishes']); assert.deepEqual(s.todo, []);
  assert.ok(isJpeg((await api('GET', `/v1/checks/${s.kitchen.id}/photo.jpeg`, null, viewer)).body)); assert.equal(Object.keys(vision.calls[0].questions).length, 10);
  for (const f of ['secrets.json', 'monitor.db', `photos/${s.kitchen.id}.jpg`]) assert.equal(statSync(join(dir, f)).mode & 0o077, 0, `${f} is private`);
  assert.doesNotMatch(readFileSync(join(dir, 'monitor.db'), 'latin1') + log + JSON.stringify([(await api('GET', '/v1/camera')).body, (await api('GET', '/v1/config')).body, (await api('GET', '/v1/changes')).body]), /w\/ord|test-token/, 'credentials stay in secrets.json');
  // After a reboot it carries on with everything it knew.
  p.kill('SIGTERM'); await new Promise(r => p.on('close', r)); p = start(); await up(); s = (await api('GET', '/v1/status')).body; assert.equal(s.kitchen.verdict, 'dirty'); assert.notEqual(s.camera.state, 'not_added');
});
