// The whole monitor with a stand-in camera and vision service and a week of made-up history, to look at or to test the
// portal with:  node service/test/demo.mjs [--no-camera]   Prints the address and a key. Nothing leaves this computer.
process.env.KITCHEN_TEST_LOOPBACK = '1';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeTapo, fakeVision } from './fake-tapo.mjs';
import { ffmpeg } from '../lib/jpeg.mjs';
import { applyPatch, local } from '../lib/config.mjs';
import * as cam from '../lib/camera.mjs';

export async function demo({ camera = true, history = camera, port = 0 } = {}) {
  const [{ openDb }, { openSecrets }, { Monitor }, { OPS }, { createServer }] = await Promise.all(['db', 'secrets', 'monitor', 'ops', 'server'].map(n => import(`../lib/${n}.mjs`)));
  const dir = mkdtempSync(join(tmpdir(), 'kitchen-demo-')), [tapo, vision, clean, dirty] = await Promise.all([fakeTapo({ scene: 'dirty' }), fakeVision(), ...['clean', 'dirty'].map(s => ffmpeg(['-f', 'h264', '-i', 'pipe:0', '-frames:v', '1', '-q:v', '4', '-f', 'mjpeg', 'pipe:1'], readFileSync(new URL(`scenes/${s}.h264`, import.meta.url)), { timeout: 90_000 }))]);
  const db = openDb(join(dir, 'm.db'), false), secrets = openSecrets(join(dir, 's.json')), found = [{ host: '127.0.0.1', model: 'C210', tapo: true, device_id: 'AABBCC001122' }];
  const m = new Monitor({ db, secrets, dir, io: { frame: (c, a) => cam.frame(c, a, 90_000), discover: async () => found } }), who = { id: 'demo', name: 'demo', role: 'configure' };
  secrets.set('vision_token', vision.token); m.save({ settings: applyPatch(m.cfg.settings, { vision: { url: vision.url }, schedule: { from: null, to: null } }) }, 'demo', 'x', {});
  vision.answer = { sink: 'dirty', counters: 'messy', floor: 'dirty', left_dishes: 0.95, left_food: 0.8, left_pans: 0.7 };
  if (history) {
    const A = (c, s, t, f) => ({ counters: c, sink: s, stove: t, floor: f }), kinds = { clean: [A('clean', 'clean', 'clean', 'clean'), [], clean], messy: [A('clean', 'messy', 'clean', 'clean'), ['dishes'], dirty], dirty: [A('messy', 'dirty', 'dirty', 'clean'), ['dishes', 'pans'], dirty], busy: [{}, [], null] };
    const plan = 'clean clean busy messy clean messy busy dirty dirty messy clean clean'.split(' ');
    for (let d = 7; d >= 0; d--) for (let i = 0; i < plan.length; i++) {
      const at = Date.now() - d * 86400_000 - (plan.length - i) * 75 * 60_000, kind = plan[(i + d) % plan.length], [areas, items, photo] = kinds[kind];
      const c = db.addCheck({ at, day: local(at, m.cfg.settings.timezone).day, verdict: kind, areas: Object.fromEntries(Object.entries(areas).map(([k, state]) => [k, { state, confidence: 0.5 }])), items, reason: 'schedule' });
      const n = (i + d) % 5; if (n) db.extendCheck(c.id, at + n * 600_000, n);
      if (photo) { writeFileSync(m.photoPath(c.id), photo); db.setPhoto(c.id, true); }
    }
  }
  const s = createServer(m, { page: new URL('../../web/index.html', import.meta.url) }); await new Promise(r => s.listen(port, '127.0.0.1', r));
  const url = `http://127.0.0.1:${s.address().port}/`; m.pageUrl = url;
  const cameraArgs = { host: tapo.host, port: tapo.port, onvif_port: tapo.onvif_port, username: tapo.username, password: tapo.password };
  if (camera) { await OPS.camera_set.run(m, cameraArgs, who); await m.check(); } // the card refreshes rarely, so it opens on a finished check
  m.start();
  return { url, m, tapo, vision, cameraArgs, key: db.addAccess('demo', 'configure', Date.now()).token, viewKey: db.addAccess('demo phone', 'view', Date.now()).token,
    async close() { s.close(); s.closeAllConnections(); await m.stop(); db.close(); tapo.close(); vision.close(); rmSync(dir, { recursive: true, force: true }); } };
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const d = await demo({ camera: !process.argv.includes('--no-camera'), port: 8788 });
  console.log(`${d.url}\nKey: ${d.key}\nTo add the stand-in camera by hand: address ${d.cameraArgs.host}, user ${d.cameraArgs.username}, password ${d.cameraArgs.password} (its ports are ${d.cameraArgs.port} and ${d.cameraArgs.onvif_port}, so use the API)`);
  process.on('SIGINT', async () => { await d.close(); process.exit(0); });
}
