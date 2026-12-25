import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../lib/db.mjs';
import { openSecrets } from '../lib/secrets.mjs';
import { Monitor } from '../lib/monitor.mjs';
import { applyPatch } from '../lib/config.mjs';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200, 7)]);
export const NOON = Date.parse('2026-12-24T12:00:00-06:00'), MIN = 60_000;
export const areas = (o = {}) => Object.fromEntries(['counters', 'sink', 'stove', 'floor'].map(a => [a, { state: o[a] ?? 'clean', confidence: 0.5 }]));

/** A monitor with a hand-turned clock and a scripted kitchen. No ffmpeg, no network. */
export function rig(t, { camera = true, vision = true, settings = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kitchen-')), r = { dir, time: NOON, scene: 1, seen: {}, looks: 0, frames: 0, offline: null, sent: [], found: [], searches: 0, jpeg: JPEG };
  const io = {
    knock: async () => 'open', info: async () => ({ model: 'C210', firmware: '1' }),
    frame: async () => { r.frames++; if (r.offline) throw Object.assign(new Error(r.offline), { code: 'address' }); return r.jpeg; },
    gray: async () => Buffer.alloc(64 * 36, 0).fill(200, 0, r.scene * 200),
    look: async () => { r.looks++; if (r.failing) throw new Error(r.failing); await r.during?.(); return { visible: 0.9, person: 0, areas: areas(), items: [], ...r.seen }; },
    discover: async () => { r.searches++; return r.found; }, notify: async m => { if (r.refuse) throw new Error('refused'); r.sent.push(m); }
  };
  r.open = () => { r.db = openDb(join(dir, 'm.db'), false); r.secrets = openSecrets(join(dir, 's.json')); return r.m = new Monitor({ db: r.db, secrets: r.secrets, dir, now: () => r.time, io }); };
  const m = r.open();
  m.save({ settings: applyPatch(m.cfg.settings, { timezone: 'America/Chicago', ...settings }) }, 'test', 'x', {});
  if (vision) { r.secrets.set('vision_token', 't'); m.save({ settings: applyPatch(m.cfg.settings, { vision: { url: 'https://vision.example/v1' } }) }, 'test', 'x', {}); }
  if (camera) { r.secrets.setCamera('u', 'p'); m.save({ camera: { name: 'Kitchen camera', host: '192.168.1.85', port: 554, onvif_port: 2020, stream: 'stream1', enabled: true, model: 'C210', firmware: null, device_id: 'AABB', added_at: 1 } }, 'test', 'x', {}); }
  r.set = s => r.m.save({ settings: applyPatch(r.m.cfg.settings, s) }, 'test', 'x', {});
  r.later = async (min, reason) => { r.time += min * MIN; return r.m.check(reason); };
  /** Runs the clock forward the way the service does: one pulse every [step] seconds. */
  r.live = async (min, step = 30) => { for (let i = 0; i < min * 60 / step; i++) { r.time += step * 1000; r.m.pulse(); await new Promise(setImmediate); while (r.m.running || r.m.busy.size) await new Promise(setImmediate); } };
  t.after(() => { r.db.close(); rmSync(dir, { recursive: true, force: true }); });
  return r;
}
