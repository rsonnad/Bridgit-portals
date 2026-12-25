// The HTTP side: the portal page, the REST API and the bridge the phone card uses.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { Invalid } from './config.mjs';
import { OPS, VERSION, checkArgs, discovery } from './ops.mjs';
import { shrink } from './jpeg.mjs';

const BODY_MAX = 64 * 1024, BRIDGE_REPLY_MAX = 16 * 1024; // a Bridgit connection reads at most 16 KiB of reply
const STATUS = { invalid_parameter: 400, unauthorized: 401, forbidden: 403, not_found: 404, conflict: 409, revision_conflict: 409, role_taken: 409, too_big: 413, rate_limited: 429, upstream_failed: 502, camera_offline: 503 };
const routes = Object.entries(OPS).filter(([, o]) => o.rest).map(([name, o]) => { const [method, path] = o.rest.split(' '); return { name, method, parts: path.split('/') }; });

function match(method, path) {
  const p = path.split('/'); let known = false;
  for (const r of routes) {
    if (r.parts.length !== p.length) continue;
    const params = {};
    if (!r.parts.every((x, i) => x[0] === '{' ? (params[x.slice(1, -1)] = p[i], p[i] !== '') : x === p[i])) continue;
    known = true;
    if (r.method === method) return { op: r.name, params };
  }
  return { known };
}
async function readJson(req) {
  const out = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > BODY_MAX) throw new Invalid('The request is too big', undefined, 'too_big'); out.push(c); }
  if (!n) return {};
  let v; try { v = JSON.parse(Buffer.concat(out)); } catch { throw new Invalid('The body must be JSON'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Invalid('The body must be a JSON object');
  return v;
}

export function createServer(m, { page, log = () => {} }) {
  const misses = new Map(); // address -> times of wrong keys
  const who = req => {
    const from = req.socket.remoteAddress, now = Date.now(), bad = (misses.get(from) ?? []).filter(t => now - t < 60_000);
    if (bad.length >= 20) throw new Invalid('Too many wrong keys. Wait a minute.', undefined, 'rate_limited');
    const key = /^Bearer (\S{1,200})$/.exec(req.headers.authorization ?? '')?.[1], found = key && m.db.findAccess(key, now);
    if (found) return found;
    if (key) { misses.set(from, [...bad, now]); if (misses.size > 1000) misses.delete(misses.keys().next().value); }
    throw new Invalid('Send a valid access key', undefined, 'unauthorized');
  };
  const allowed = (op, caller) => { if (op.access === 'configure' && caller.role !== 'configure') throw new Invalid('This access key can look but not change things', undefined, 'forbidden'); };

  async function bridge(req, caller) {
    const b = await readJson(req);
    const op = typeof b.op === 'string' && Object.hasOwn(OPS, b.op) ? OPS[b.op] : null;
    if (!op) throw new Invalid('There is no such operation', 'op', 'not_found');
    allowed(op, caller);
    // Credentials typed on the phone would pass through its connection log.
    if (op.direct) throw new Invalid("Set credentials on the monitor's own page, not through the phone", 'op', 'forbidden');
    let raw = {}; if (b.args !== undefined) { try { raw = JSON.parse(b.args); } catch { raw = null; } if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Invalid('args must be a JSON object written as text', 'args'); }
    const args = checkArgs(op, raw);
    if (b.op === 'events') args.limit = Math.min(args.limit ?? 20, 20);
    const r = await op.run(m, args, caller);
    const out = r.jpeg ? { at: r.at, jpeg_base64: (await shrink(r.jpeg, 480, 11_000)).toString('base64') } : r;
    if (Buffer.byteLength(JSON.stringify({ ok: true, result: out })) > BRIDGE_REPLY_MAX) throw new Invalid('The answer is too big for the phone. Ask for less.', undefined, 'too_big');
    return out;
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, type, body, extra = {}) => { res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...extra }); res.end(req.method === 'HEAD' ? undefined : body); };
    const json = (status, o) => send(status, 'application/json; charset=utf-8', JSON.stringify(o));
    let isBridge = false;
    try {
      const u = new URL(req.url, 'http://x'), path = u.pathname;
      if (['GET', 'HEAD'].includes(req.method) && path === '/') return send(200, 'text/html; charset=utf-8', readFileSync(page), { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src blob: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
      if (req.method === 'GET' && path === '/health') return json(200, { ok: true, service: 'front-door-monitor', version: VERSION });
      const caller = who(req);
      if (req.method === 'GET' && path === '/v1') return json(200, discovery());
      if (path === '/v1/bridge') { isBridge = true; if (req.method !== 'POST') throw new Invalid('Use POST', undefined, 'invalid_parameter'); return json(200, { ok: true, result: await bridge(req, caller) }); }
      const { op: name, params, known } = match(req.method, path);
      if (!name) return known ? json(405, { error: 'method_not_allowed', message: 'This address takes another method. See GET /v1.' }) : json(404, { error: 'not_found', message: 'No such address. See GET /v1.' });
      const op = OPS[name]; allowed(op, caller);
      let given = {}; for (const [k, v] of Object.entries(params)) { try { given[k] = decodeURIComponent(v); } catch { throw new Invalid(`${k} isn't valid`, k); } }
      const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readJson(req) : {};
      // POST and PATCH on cameras take the camera itself as the body, not wrapped.
      const wrapped = op.args?.camera?.type === 'object' ? { camera: body } : body;
      const args = { ...checkArgs({ args: op.args }, { ...Object.fromEntries(u.searchParams), ...given, ...(Object.keys(wrapped).length ? wrapped : {}) }, true), ...given };
      const r = await op.run(m, args, caller);
      return r.jpeg ? send(200, 'image/jpeg', r.jpeg, { 'x-picture-at': r.at }) : json(200, r);
    } catch (e) {
      const known = e instanceof Invalid;
      if (!known) log('error', 'request failed', { reason: e.message });
      const body = { error: known ? e.code : 'internal', message: known ? e.message : 'Something went wrong in the monitor.', ...(e.field ? { field: e.field } : {}) };
      // Through a phone connection only a 2xx reply reaches the card, so the bridge reports its own errors inside one.
      if (!res.headersSent) return isBridge ? json(200, { ok: false, ...body }) : json(known ? STATUS[e.code] ?? 400 : 500, body);
      res.destroy();
    }
  });
  server.requestTimeout = 30_000; server.headersTimeout = 10_000;
  return server;
}

/** Listens, and keeps trying: after a reboot the VPN address can take a while to exist. Monitoring doesn't wait for it. */
export function listen(server, host, port, log, retry = 5000) {
  server.on('error', e => {
    if (!['EADDRNOTAVAIL', 'EADDRINUSE'].includes(e.code)) throw e;
    log('warn', 'cannot listen yet', { host, port, reason: e.code });
    setTimeout(() => server.listen(port, host), retry);
  });
  server.on('listening', () => log('info', 'listening', { host, port: server.address().port }));
  server.listen(port, host);
}
