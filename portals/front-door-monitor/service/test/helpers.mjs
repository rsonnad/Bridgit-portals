// A monitor with a made-up clock, cameras, model, speaker and console. Everything else is the real thing.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../lib/db.mjs';
import { openSecrets } from '../lib/secrets.mjs';
import { Monitor } from '../lib/monitor.mjs';
import { OPS, checkArgs } from '../lib/ops.mjs';

export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(200, 1)]);
export const PORCH = { id: 'porch', name: 'Porch', role: 'porch', source: { type: 'go2rtc', stream: 'porch-med' }, protect_id: 'aaaaaaaaaaaa' };
export const DRIVE = { id: 'drive', name: 'Drive', role: 'driveway', source: { type: 'rtsp' }, protect_id: 'bbbbbbbbbbbb' };
export const FP = Array(32).fill('AB').join(':');

export function setup(t, { vision = true, protect = false, dir = mkdtempSync(join(tmpdir(), 'fdm-')) } = {}) {
  const w = { t: Date.UTC(2026, 0, 15, 18), pixels: 0, scene: {}, offline: false, looks: 0, spoken: [], sent: [], detections: [], protectDown: false, dir };
  const io = {
    snapshot: async () => { if (w.offline) throw new Error('no answer in time'); return JPEG; },
    streams: async () => ['drive-med', 'porch-med'],
    gray: async () => { const at = w.pixels % 23 * 80; return Buffer.alloc(64 * 36, 100).fill(200, at, at + 400); }, // a block that moves with every change
    look: async (_, jobs) => { w.looks++; if (w.scene.error) throw new Error(w.scene.error); return { clear: w.scene.clear ?? true, confidence: {}, ...Object.fromEntries(jobs.map(j => [j, w.scene[j] ?? (j === 'person' ? false : 0)])) }; },
    protect: () => ({ events: async (a, b) => { if (w.protectDown) throw new Error('Protect answered 500'); return w.detections.filter(e => e.start >= a && e.start <= b); }, thumbnail: async () => JPEG }),
    fingerprint: async () => FP,
    speak: async g => { if (w.speakerDown) throw new Error('Speaker: no answer in time'); w.spoken.push(g.text); },
    notify: async n => { if (w.notifyDown) throw new Error('The notification service answered 500'); w.sent.push(n); }
  };
  const db = openDb(join(dir, 'monitor.db')), secrets = openSecrets(join(dir, 'secrets.json'));
  w.m = new Monitor({ db, secrets, dir, now: () => w.t, io });
  w.run = (name, a = {}, who = { id: 'test', name: 'test', role: 'configure' }) => OPS[name].run(w.m, checkArgs(OPS[name], a), who);
  /** Time passes; the picture changes unless [still]; one turn of the camera; reactions finish. */
  w.look = async (scene, { s = 5, cam = 'porch', still = false } = {}) => {
    w.t += s * 1000; if (scene) w.scene = scene; if (!still) w.pixels++;
    const r = await w.m.tick(w.m.camera(cam)); await Promise.all([...w.m.pending]); return r;
  };
  w.poll = async (s = 5) => { w.t += s * 1000; const r = await w.m.pollProtect(); await Promise.all([...w.m.pending]); return r; };
  w.events = a => w.run('events', a).items;
  w.ready = (async () => {
    await w.run('config_set', { set: { timezone: 'UTC', detection: { max_looks_per_hour: 240 }, ...(vision ? { vision: { url: 'http://vision.test/v1/clef' } } : {}), ...(protect ? { protect: { host: 'console.test', username: 'viewer', fingerprint256: FP } } : {}) } });
    if (vision) w.run('secret_set', { name: 'vision_token', value: 'v-token' });
    if (protect) w.run('secret_set', { name: 'protect_password', value: 'p-word' });
    return w;
  })();
  t.after(() => { try { db.close(); } catch { /* closed by the test */ } rmSync(dir, { recursive: true, force: true }); });
  return w.ready;
}
