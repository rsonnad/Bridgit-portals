// The HTTP side: the page, the REST API and the pictures. Every /v1 call needs an access key.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { Invalid } from './config.mjs';
import { OPS, checkArgs, discovery } from './ops.mjs';

const JSON_MAX = 64 * 1024, PHOTO_MAX = 12 * 1024 * 1024;
const STATUS = { invalid_parameter: 400, unauthorized: 401, forbidden: 403, not_found: 404, not_allowed: 405, conflict: 409, revision_conflict: 409, confirm_needed: 409, dog_not_described: 409, phone_not_set_up: 409, switched_off: 409, too_big: 413, limit_reached: 429, rate_limited: 429, phone_unreachable: 502 };
const routes = Object.values(OPS).map(op => { const [method, path] = op.rest.split(' '); return { op, method, parts: path.split('/') }; })
  .sort((a, b) => a.parts.filter(x => x[0] === '{').length - b.parts.filter(x => x[0] === '{').length);
const web = n => readFileSync(new URL('../web/' + n, import.meta.url));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function match(method, path) {
  let parts; try { parts = path.split('/').map(decodeURIComponent); } catch { return {}; }
  let known = false;
  for (const r of routes) {
    if (r.parts.length !== parts.length) continue;
    const params = {};
    if (!r.parts.every((x, i) => x[0] === '{' ? (params[x.slice(1, -1)] = parts[i], parts[i] !== '') : x === parts[i])) continue;
    known = true; if (r.method === method) return { op: r.op, params };
  }
  return { known };
}
async function readBody(req, max) {
  const out = []; let n = 0;
  if (Number(req.headers['content-length']) > max) throw new Invalid('That is too big', undefined, 'too_big');
  for await (const c of req) { n += c.length; if (n > max) throw new Invalid('That is too big', undefined, 'too_big'); out.push(c); }
  return Buffer.concat(out);
}

export function createServer(m, { log = () => {} } = {}) {
  const files = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
  const misses = new Map(); // address -> times of wrong keys
  const caller = req => {
    const from = req.socket.remoteAddress, now = Date.now(), bad = (misses.get(from) ?? []).filter(t => now - t < 60_000);
    const key = /^Bearer (\S{1,200})$/.exec(req.headers.authorization ?? '')?.[1];
    if (bad.length >= 20) throw new Invalid('Too many wrong keys. Wait a minute.', undefined, 'rate_limited');
    const who = key && m.db.findAccess(key, m.now()); if (who) return who;
    if (key) { misses.set(from, [...bad, now]); if (misses.size > 1000) misses.delete(misses.keys().next().value); }
    throw new Invalid('Send a valid access key', undefined, 'unauthorized');
  };
  const send = (res, code, type, body, extra = {}) => res.writeHead(code, { 'content-type': type, 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...extra }).end(body);
  const json = (res, code, v) => send(res, code, 'application/json; charset=utf-8', JSON.stringify(v));

  return http.createServer({ requestTimeout: 60_000 }, async (req, res) => {
    try {
      const u = new URL(req.url, 'http://studio');
      if (Object.hasOwn(files, u.pathname) && ['GET', 'HEAD'].includes(req.method)) { const [f, type] = files[u.pathname]; return send(res, 200, type, web(f), { 'content-security-policy': CSP }); }
      if (!u.pathname.startsWith('/v1')) throw new Invalid('Nothing is here', undefined, 'not_found');
      const who = caller(req);
      if (u.pathname === '/v1' && req.method === 'GET') return json(res, 200, { ...discovery(), you: { name: who.name, access: who.role } });
      const { op, params, known } = match(req.method, u.pathname);
      if (!op) throw new Invalid(known ? 'That method does not work here' : 'Nothing is here. GET /v1 lists what is.', undefined, known ? 'not_allowed' : 'not_found');
      if (op.access === 'manage' && who.role !== 'manage') throw new Invalid('This access key can look but not change things', undefined, 'forbidden');
      const query = Object.fromEntries(u.searchParams); let body = {}, binary;
      if (op.binary) binary = await readBody(req, PHOTO_MAX);
      else if (req.method !== 'GET') {
        const b = await readBody(req, JSON_MAX);
        if (b.length) { try { body = JSON.parse(b); } catch { throw new Invalid('The body must be JSON'); } if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Invalid('The body must be a JSON object'); }
      }
      // PUT /v1/styles/{id} takes the style itself as its body.
      if (op === OPS.style_set) body = { style: body };
      const out = await op.run(m, checkArgs(op, { ...body, ...query, ...params }, new Set([...Object.keys(query), ...Object.keys(params)])), who, binary);
      if (out.image) return send(res, 200, out.type, out.image);
      json(res, 200, out);
    } catch (e) {
      if (!(e instanceof Invalid)) log(`${req.method} ${req.url?.split('?')[0]}: ${e.stack}`);
      if (res.headersSent) return res.destroy();
      const known = e instanceof Invalid;
      if (e.code === 'too_big') res.setHeader('connection', 'close');
      json(res, known ? STATUS[e.code] ?? 400 : 500, known ? { error: e.code, message: e.message, ...(e.field ? { field: e.field } : {}) } : { error: 'internal', message: 'Something went wrong in the studio.' });
    }
  });
}
