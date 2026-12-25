// A small in-memory stand-in for the account's record journal, for the tests that run without a cloud checkout.
// It keeps the rules the board depends on: numbered inserts without gaps, resends as duplicates, grants, roles,
// files. e2e.test.mjs runs the same board code against the real service.
import { randomUUID } from 'node:crypto';
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const no = (status, error, extra) => reply(status, { error, message: error, ...extra });

export function journal() {
  const j = { scopes: [], offline: false, loseReply: 0, noFiles: false, requests: [], now: () => Date.now() };
  // who: the signed-in email, or null
  j.fetchAs = who => async (url, init = {}) => {
    const u = new URL(url, 'https://board.test'), m = init.method || 'GET', p = u.pathname.replace(/^\/v1\/records/, '');
    j.requests.push(m + ' ' + p);
    if (j.offline || (m === 'GET' && j.dropReads?.())) throw new TypeError('fetch failed');
    if (!who) return no(401, 'signed_out');
    const role = s => s.owner === who ? 'owner' : s.members[who]?.role, grant = s => s.owner === who ? 1 : s.members[who]?.grant;
    const view = s => ({ scope_id: s.id, applet: s.applet, instance: s.instance, tables: s.tables, seq: s.changes.length, state: 'active', role: role(s), grant_rev: grant(s) });
    if (p === '/scopes' && m === 'GET') return reply(200, { scopes: j.scopes.filter(role).map(view) });
    if (p === '/scopes') {
      const b = JSON.parse(init.body); let s = j.scopes.find(x => x.owner === who && x.instance === b.instance);
      if (!s) j.scopes.push(s = { id: 'rs_' + 'a'.repeat(19) + 'bcdefgh'[j.scopes.length], owner: who, applet: b.applet, instance: b.instance, members: {}, counter: 2, changes: [], origins: {}, files: {} });
      s.tables = b.tables; return reply(201, view(s));
    }
    const [, id, what, key] = p.split('/'), s = j.scopes.find(x => x.id === id);
    if (!s || !role(s)) return no(404, 'not_found');
    if (what === 'changes' && m === 'GET') { const after = Number(u.searchParams.get('after')), l = s.changes.filter(c => c.seq > after), n = Number(u.searchParams.get('limit')); return reply(200, { changes: l.slice(0, n), next: l.length > n ? l[n - 1].seq : null }); }
    if (what === 'changes') {
      const b = JSON.parse(init.body), k = b.origin + '/' + b.generation, accepted = [], duplicates = [], fresh = [];
      if (b.grant_rev !== grant(s)) return no(409, 'grant_changed', { grant_rev: grant(s) });
      if (role(s) === 'viewer') return no(403, 'read_only');
      const o = s.origins[k] || { who, last: 0 }; if (o.who !== who) return no(409, 'origin_taken');
      let last = o.last;
      for (const c of b.changes) {
        const seen = s.changes.find(x => x.op_id === c.op_id);
        if (seen) { if (seen.origin_seq !== c.origin_seq || JSON.stringify(seen.values) !== JSON.stringify(c.values)) return no(409, 'op_conflict'); duplicates.push({ op_id: c.op_id, seq: seen.seq }); continue; }
        if (c.origin_seq !== last + 1) return no(409, 'origin_gap', { expected: last + 1 });
        last++;
        const cols = s.tables.find(t => t.id === c.table).columns;
        if (Object.keys(c.values).some(x => !cols[x])) return no(400, 'invalid_values');
        if (Buffer.byteLength(JSON.stringify(c.values)) > 4096) return no(413, 'row_too_large');
        if (c.values.file && !s.files[c.values.file.slice(5)]) return no(409, 'file_unavailable');
        fresh.push(c);
      }
      s.origins[k] = { who, last };
      for (const c of fresh) { s.changes.push({ ...c, seq: s.changes.length + 1, author: who, created_at: j.now() }); accepted.push({ op_id: c.op_id, seq: s.changes.length }); }
      if (j.loseReply > 0) { j.loseReply--; throw new TypeError('connection reset'); }
      return reply(200, { accepted, duplicates, seq: s.changes.length });
    }
    if (what === 'files') {
      if (j.noFiles) return new Response('<h1>Not found</h1>', { status: 404 });
      if (m === 'POST') { const bytes = new Uint8Array(await new Response(init.body).arrayBuffer()), h = new Headers(init.headers), fid = h.get('x-file-id'); s.files[fid] = { bytes, type: h.get('content-type'), who }; return reply(201, { file_id: fid, bytes: bytes.length, content_type: h.get('content-type'), stored: true }); }
      if (m === 'GET' && !key) return reply(200, { files: Object.entries(s.files).map(([file_id, f]) => ({ file_id, bytes: f.bytes.length, content_type: f.type, mine: f.who === who })), next: null });
      if (m === 'GET') return s.files[key] ? new Response(s.files[key].bytes, { headers: { 'content-type': s.files[key].type } }) : no(404, 'not_found');
      if (role(s) !== 'owner' && s.files[key] && s.files[key].who !== who) return no(403, 'owner_only');
      delete s.files[key]; return reply(200, { file_id: key, removed: true });
    }
    if (what === 'members') {
      if (role(s) !== 'owner') return no(403, 'owner_only');
      if (m === 'PUT') { const b = JSON.parse(init.body); s.members[b.email] = { role: b.role, grant: s.counter++ }; }
      if (m === 'DELETE') delete s.members[u.searchParams.get('email')];
      return reply(200, { members: Object.entries(s.members).map(([email, x]) => ({ email, role: x.role })) });
    }
    return no(404, 'not_found');
  };
  return j;
}
export const memoryStore = () => { const m = new Map(); return { get: k => m.get(k) ?? null, set: (k, v) => m.set(k, v), id: randomUUID() }; };
