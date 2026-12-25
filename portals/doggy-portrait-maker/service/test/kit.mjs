// A pretend camera phone that answers like the Bridgit API (revision 162), and a studio wired to it.
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Studio } from '../lib/studio.mjs';
import { createServer } from '../lib/server.mjs';
export const JPEG = Buffer.from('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', 'base64');
const APPLET = 'ai0123456789abcd';
export async function fakePhone() {
  const p = { calls: [], rows: [], photos: { p1: JPEG }, fail: {}, painted: new Map(), box: { x0: .2, y0: .2, x1: .8, y1: .9 }, applet: true, oldApplet: false, delay: 0 };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const u = new URL(req.url, 'http://x'), body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null, call = `${req.method} ${u.pathname}`;
    p.calls.push({ call, body, key: req.headers['idempotency-key'] });
    const json = (code, v) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (req.headers.authorization !== 'Bearer phone-key') return json(401, { error: 'unauthorized', message: 'no' });
    const f = p.fail[call]?.shift(); if (f === 'drop') return req.socket.destroy(); if (f) return json(f[0], { error: f[1], message: f[2] ?? f[1] });
    if (call === 'GET /v1/health') return json(200, { status: 'ok', app_version: '4.2.0', battery_level: 81, api_revision: 162 });
    if (call === 'GET /v1/applets/installed') return json(200, { installed: p.applet ? [{ id: APPLET, package_id: 'doggy-portrait-maker', version: '1.1.0', status: 'active', config: { camera: 'rear' } }] : [] });
    if (call === 'GET /v1/lan-cameras') return json(200, { cameras: [{ id: 'yard', name: 'Yard', host: '10.0.0.9' }] });
    if (call === 'POST /v1/camera/snapshot' || call === 'POST /v1/lan-cameras/snapshot') return json(200, { captured_at: '2026-12-24T18:00:00Z', data_base64: JPEG.toString('base64') });
    if (call === 'POST /v1/images/find') return json(200, { items: p.box ? [{ label: 'dog', box: p.box }] : [], count: p.box ? 1 : 0, model: 'finder', cost_usd: 0.001 });
    if (call === 'GET /v1/images/usage') return json(200, { limit: 40, used: 3, remaining: 37, resets_at: '2027-01-01T00:00:00Z' });
    if (call === 'POST /v1/images/generations') {
      const k = req.headers['idempotency-key']; if (!p.painted.has(k)) p.painted.set(k, 0); p.painted.set(k, p.painted.get(k) + 1);
      if (p.delay) await new Promise(r => setTimeout(r, p.delay));
      return json(200, { model: 'gpt-image', cost_usd: 0.021, data: [{ b64_json: JPEG.toString('base64') }] });
    }
    const rows = `/v1/applets/installed/${APPLET}/tables/portraits/rows`;
    if (call === `GET ${rows}`) { const i = u.searchParams.has('since') ? p.rows.findIndex(r => r.id === u.searchParams.get('since')) + 1 : 0, items = p.rows.slice(i, i + 2); return json(200, { items, next: i + 2 < p.rows.length ? items.at(-1).id : null }); }
    if (req.method === 'PATCH' && u.pathname.startsWith(rows + '/')) {
      const r = p.rows.find(x => x.id === u.pathname.slice(rows.length + 1)); if (!r) return json(404, { error: 'row_not_found', message: 'gone' });
      if (p.oldApplet && (Object.keys(body.set).some(k => k !== 'status') || !['painted', 'skipped'].includes(body.set.status))) return json(400, { error: 'invalid_parameter', message: 'unknown column' });
      for (const [k, v] of Object.entries(body.set)) if (v === null) delete r[k]; else r[k] = v; return json(200, r);
    }
    const ph = /\/photos\/(\w+)$/.exec(u.pathname); if (ph && p.photos[ph[1]]) return res.writeHead(200, { 'content-type': 'image/jpeg' }).end(p.photos[ph[1]]);
    json(404, { error: 'not_found', message: 'not found' });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return Object.assign(p, { url: `http://127.0.0.1:${server.address().port}`, count: c => p.calls.filter(x => x.call === c).length, close: () => { server.closeAllConnections(); return new Promise(r => server.close(r)); } });
}
export async function rig(t, { set = {}, phone: connect = true } = {}) {
  const phone = await fakePhone(), dir = mkdtempSync(join(tmpdir(), 'doggy-')), clock = { t: Date.parse('2026-12-24T18:00:00Z') }, waits = [], logs = [];
  const open = () => new Studio({ dir, now: () => clock.t++, sleep: async ms => { waits.push(ms); }, log: x => logs.push(x) });
  const r = { phone, dir, clock, waits, logs, m: open() };
  r.set = (group, v) => { const c = r.m.cfg; r.m.db.saveConfig({ revision: c.revision + 1, settings: { ...c.settings, [group]: { ...c.settings[group], ...v } } }); };
  if (connect) { r.set('phone', { url: phone.url }); r.m.secrets.set('phone_key', 'phone-key'); }
  r.set('studio', { timezone: 'America/Chicago' }); r.set('dog', { name: 'Biscuit', description: 'A small brown terrier with a white chest.' });
  for (const [g, v] of Object.entries(set)) r.set(g, v);
  r.make = (x = {}) => r.m.create({ style: 'oil', origin: 'studio', who: 'Test', camera: { kind: 'rear' }, ...x });
  r.done = async p => { await r.m.idle(); return r.m.db.get(p.id); };
  r.reopen = async () => { await r.m.close(); r.m = open(); };
  r.serve = async () => {
    const s = createServer(r.m, { log: x => logs.push(x) }); await new Promise(k => s.listen(0, '127.0.0.1', k)); r.http = s;
    r.keys = { manage: r.m.db.addAccess('Agent', 'manage', clock.t).key, view: r.m.db.addAccess('Guest', 'view', clock.t).key };
    r.api = async (call, body, { key = r.keys.manage, raw } = {}) => { const [method, path] = call.split(' '); const x = await fetch(`http://127.0.0.1:${s.address().port}${path}`, { method, headers: { ...(key ? { authorization: 'Bearer ' + key } : {}) }, ...(body !== undefined ? { body: raw ? body : JSON.stringify(body) } : {}) }); return { status: x.status, type: x.headers.get('content-type'), body: x.headers.get('content-type')?.includes('json') ? await x.json() : Buffer.from(await x.arrayBuffer()) }; };
  };
  t.after(async () => { r.http?.closeAllConnections(); r.http?.close(); await r.m.close().catch(() => {}); await phone.close(); rmSync(dir, { recursive: true, force: true }); });
  return r;
}
export const row = (id, x = {}) => ({ id, at: '2026-12-24T17:00:00Z', title: 'Oil portrait', style: 'oil', status: 'to_paint', source: 'kept:p1', taken_at: '2026-12-24T17:00:00Z', coat: 'brown', coat_length: 'short', ears: 'floppy', pose: 'sitting', ...x });
