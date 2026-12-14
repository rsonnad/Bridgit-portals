// Host adapter checks: a save is reported only after the row is read back,
// writes are insert-only, and the built package embeds the card it declares.
// Run: node --test portals/flora/package/
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';

const src = n => readFileSync(new URL('src/' + n, import.meta.url), 'utf8');
const Flora = (await import('./src/store.js')).default;

function bridgitHost(handler) {
  const calls = [];
  const ctx = { window: { Bridgit: { async act(r) { calls.push(r); return handler(r); } } }, Object, Error, Promise, JSON, encodeURIComponent };
  vm.runInNewContext(src('host-bridgit.js') + '\nthis.Host = Host;', ctx);
  return { Host: ctx.Host, calls };
}
function phoneTables() {
  const t = {}; let n = 0;
  return r => {
    const m = r.path.match(/^\/v1\/applet\/tables\/(\w+)\/rows$/);
    if (m && r.method === 'POST') { (t[m[1]] ||= []).push({ id: ++n, ...r.body.row }); return { ok: true, body: { id: n } }; }
    if (m && r.method === 'GET') return { ok: true, body: { items: (t[m[1]] || []).map(row => ({ row })), next: null } };
    return { ok: true, body: {} };
  };
}

test('bridgit: insert posts the row with our id as uid and reports saved only after read-back', async () => {
  const { Host, calls } = bridgitHost(phoneTables());
  const rec = Flora.make.log({ id: 'p1' }, 'note', 'Watered');
  const r = await Host.insert(rec);
  assert.equal(r.state, 'saved');
  assert.match(r.message, /Saved on this phone\. Not synced to the shared journal/);
  const post = calls.find(c => c.method === 'POST');
  assert.equal(post.body.row.uid, rec.row.id);
  assert.equal(post.body.row.id, undefined);
  assert.ok(calls.some(c => c.method === 'GET' && c.path === '/v1/applet/tables/flora_care_log/rows'), 'read back');
  const loaded = await Host.load();
  assert.equal(loaded.rows.flora_care_log[0].id, rec.row.id);
  assert.ok(calls.every(c => c.method === 'GET' || c.method === 'POST'), 'insert-only');
});

test('bridgit: a row missing on read-back is a failed save, not a saved one', async () => {
  const { Host } = bridgitHost(r => r.method === 'GET' ? { ok: true, body: { items: [], next: null } } : { ok: true, body: {} });
  const r = await Host.insert(Flora.make.log({ id: 'p1' }, 'watered'));
  assert.equal(r.state, 'failed');
  assert.match(r.message, /read-back/);
});

test('bridgit: assess asks the cloud image finder and returns its labels', async () => {
  const { Host, calls } = bridgitHost(r => {
    if (r.path.startsWith('/v1/captures/')) return { ok: true, body: { data_base64: 'AAAA' } };
    if (r.path === '/v1/images/find') return { ok: true, body: { items: [{ label: 'yellow leaves' }] } };
    return { ok: true, body: {} };
  });
  const out = await Host.assess('capture:abc', {}, 'health');
  assert.deepEqual([...out.labels], ['yellow leaves']);
  assert.equal(calls.find(c => c.path === '/v1/images/find').body.mode, 'cloud');
  assert.equal(await Host.assess('img/2665.jpg', {}, 'health'), null);
});

function webHost(fetchImpl) {
  const store = {};
  const ctx = {
    window: {}, localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
    fetch: fetchImpl, JSON, Error, Promise, Object
  };
  vm.runInNewContext(src('host-web.js') + '\nthis.Host = Host;', ctx);
  return { Host: ctx.Host, store };
}
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });

test('web: with the gateway refusing flora, a save stays on the phone and says so', async () => {
  const { Host, store } = webHost(async (u, o) => reply(400, { error: 'Unknown resource: ' + JSON.parse(o.body).resource }));
  const r = await Host.insert(Flora.make.log({ id: 'p1' }, 'note', 'x'));
  assert.equal(r.state, 'device');
  assert.match(r.message, /Saved on this phone\. Waiting to sync to the shared journal\./);
  assert.equal(JSON.parse(store['flora.outbox.v1']).length, 1);
  assert.match(Host.statusLine().text, /Couldn.t sync with the shared journal/);
});

test('web: with a working gateway, saved is shown only after create then get, and nothing is updated', async () => {
  const db = {}, actions = [];
  const { Host, store } = webHost(async (u, o) => {
    const b = JSON.parse(o.body); actions.push(b.action);
    if (b.action === 'create') { (db[b.resource] ||= {})[b.data.id] = b.data; return reply(200, { data: b.data }); }
    if (b.action === 'get') return reply(200, { data: (db[b.resource] || {})[b.id] || null });
    if (b.action === 'list') return reply(200, { data: Object.values(db[b.resource] || {}) });
    return reply(400, { error: 'no' });
  });
  const rec = Flora.make.log({ id: 'p1' }, 'watered');
  const r = await Host.insert(rec);
  assert.equal(r.state, 'saved');
  assert.equal(r.message, 'Saved to the shared journal.');
  assert.deepEqual(actions, ['create', 'get']);
  assert.equal(JSON.parse(store['flora.outbox.v1']).length, 0);
  const loaded = await Host.load();
  assert.equal(loaded.rows.flora_care_log[0].id, rec.row.id);
  assert.ok(!actions.includes('update') && !actions.includes('delete'));
});

test('web: photos travel as photo_data, never as a data URL in photo_url', async () => {
  let sent;
  const { Host } = webHost(async (u, o) => { const b = JSON.parse(o.body); if (b.action === 'create') sent = b.data; return reply(400, { error: 'down' }); });
  await Host.insert(Flora.make.photo({ id: 'p1' }, 'data:image/jpeg;base64,AAAA'));
  assert.equal(sent.photo_url, null);
  assert.equal(sent.photo_data, 'data:image/jpeg;base64,AAAA');
});

test('package: card asset hash matches, three append-only tables (Bridgit limit), Plant Care card', () => {
  const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url), 'utf8'));
  const card = readFileSync(new URL('card.html', import.meta.url), 'utf8');
  assert.equal(pkg.assets['card.html'].text, card);
  assert.equal(pkg.assets['card.html'].sha256, createHash('sha256').update(card).digest('hex'));
  assert.deepEqual(pkg.processing.tables.map(t => t.id), ['flora', 'flora_photos', 'flora_care_log']);
  assert.ok(pkg.processing.tables.every(t => Object.keys(t.columns).length <= 16));
  assert.equal(pkg.ui.card.title, 'Plant Care');
  assert.ok(!/<script[^>]+src=/.test(card), 'no external scripts');
  assert.ok(card.includes('Describe all nurturing actions') && card.includes('Add Photo of Current Plant State'));
});

test('bridgit: capture images step down in size until one fits the reply limit', async () => {
  const sizes = [];
  const { Host } = bridgitHost(r => {
    if (r.path.startsWith('/v1/captures/')) { sizes.push(r.query.max_edge_px); return { ok: true, body: r.query.max_edge_px <= 480 ? { data_base64: 'AAAA' } : {} }; }
    return { ok: true, body: {} };
  });
  const src = await Host.src('capture:abc');
  assert.equal(src, 'data:image/jpeg;base64,AAAA');
  assert.deepEqual(sizes, [640, 480]);
});

test('bridgit: a move is stored as a care-log row and loads back as a move', async () => {
  const store = {}; let n = 0;
  const { Host } = bridgitHost(r => {
    const m = r.path.match(/^\/v1\/applet\/tables\/(\w+)\/rows$/);
    if (m && r.method === 'POST') { (store[m[1]] = store[m[1]] || []).push({ id: ++n, ...r.body.row }); return { ok: true, body: {} }; }
    if (m) return { ok: true, body: { items: (store[m[1]] || []).map(row => ({ row })), next: null } };
    return { ok: true, body: {} };
  });
  const mv = Flora.make.move({ id: 'p1', space_id: 'a' }, 'b');
  const res = await Host.insert(mv);
  assert.equal(res.state, 'saved');
  assert.deepEqual(Object.keys(store), ['flora_care_log']);
  assert.equal(store.flora_care_log[0].action, 'moved');
  const { rows } = await Host.load();
  assert.equal(rows.flora_care_log.length, 0);
  assert.equal(rows.flora_location_history.length, 1);
  assert.equal(rows.flora_location_history[0].to_space_id, 'b');
  assert.equal(rows.flora_location_history[0].id, mv.row.id);
});

// A fake cloud record journal (bridgit-cloud architecture 54): scopes with owners and members,
// insert-only push with op_id idempotency and contiguous origin_seq, rows read-back, photos.
// Hooks: refuse(change) -> [status, body] refuses the whole batch (nothing stored); refusePhoto(id) likewise.
function journal({ failPushes = 0, me = 'me@x' } = {}) {
  const st = { scopes: [], members: {}, changes: [], rows: {}, photos: {}, origins: {}, seq: 0, pushes: 0, me, down: false,
    scopePosts: 0, photoPosts: 0, rowQueries: [], refuse: null, refusePhoto: null, refuseScopePost: null, n: 0 };
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const roleOf = s => s.owner === st.me ? 'owner' : (st.members[s.scope_id] || {})[st.me] || null;
  async function fetch(url, init = {}) {
    if (st.down) throw new TypeError('Failed to fetch');
    const u = new URL(url, 'https://bridgit.cc'), p = u.pathname.replace(/^\/v1\/records/, ''), m = init.method || 'GET';
    if (st.unauth) return reply(401, { error: 'unauthenticated' });
    if (p === '/scopes' && m === 'GET') return reply(200, { scopes: st.scopes.filter(roleOf).map(s => ({ scope_id: s.scope_id, applet: s.applet, instance: s.instance, role: roleOf(s), grant_rev: 1 })) });
    if (p === '/scopes' && m === 'POST') {
      st.scopePosts++;
      if (st.refuseScopePost) { const [code, body] = st.refuseScopePost; return reply(code, body); }
      const b = JSON.parse(init.body);
      let s = st.scopes.find(x => x.owner === st.me && x.applet === b.applet && x.instance === b.instance);
      if (!s) { s = { scope_id: st.n++ ? 'rs_test' + st.n : 'rs_test', applet: b.applet, instance: b.instance, tables: b.tables, owner: st.me }; st.scopes.push(s); return reply(201, { scope: { ...s, role: 'owner' } }); }
      s.tables = b.tables; return reply(200, { scope: { ...s, role: 'owner' } });
    }
    let x;
    if ((x = p.match(/^\/(rs_\w+)\/photos$/)) && m === 'POST') {
      st.photoPosts++;
      const id = init.headers['X-Photo-Id'];
      const no = st.refusePhoto && st.refusePhoto(id); if (no) return reply(no[0], no[1]);
      st.photos[id] = init.body; return reply(200, { ok: true });
    }
    if ((x = p.match(/^\/(rs_\w+)\/changes$/)) && m === 'POST') {
      if (st.pushes++ < failPushes) return reply(503, { error: 'unavailable' });
      const scope = st.scopes.find(s => s.scope_id === x[1]);
      if (roleOf(scope) === 'viewer') return reply(403, { error: 'read_only', message: 'You can view this portal but not add to it.' });
      const b = JSON.parse(init.body), key = scope.scope_id + '/' + b.origin + '/' + b.generation, accepted = [], duplicates = [], planned = [];
      let next = (st.origins[key] || 0) + 1;
      for (const c of b.changes) {
        const dup = st.changes.find(o => o.op_id === c.op_id);
        if (dup) { duplicates.push({ op_id: c.op_id, seq: dup.seq }); continue; }
        const no = st.refuse && st.refuse(c); if (no) return reply(no[0], no[1]);
        if (c.origin_seq !== next) return reply(409, { error: 'origin_gap', code: 'origin_gap', expected: next });
        if (c.op !== 'insert') return reply(409, { code: 'insert_only' });
        next++; planned.push(c);
      }
      for (const c of planned) {
        st.origins[key] = c.origin_seq;
        const seq = ++st.seq; st.changes.push({ ...c, seq, scope: scope.scope_id });
        (st.rows[c.table] ||= []).push({ row_id: c.row_id, values: c.values, revision: c.op_id, seq, deleted: 0 });
        accepted.push({ op_id: c.op_id, seq });
      }
      return reply(200, { accepted, duplicates, seq: st.seq });
    }
    if ((x = p.match(/^\/(rs_\w+)\/rows$/)) && m === 'GET') {
      st.rowQueries.push(u.search);
      const t = u.searchParams.get('table'), after = +u.searchParams.get('after'), limit = +(u.searchParams.get('limit') || 100);
      const all = (st.rows[t] || []).filter(r => r.seq > after), page = all.slice(0, limit);
      return reply(200, { rows: page, next: all.length > limit ? page.at(-1).seq : null, seq: st.seq });
    }
    return reply(404, { error: 'not_found' });
  }
  return { st, fetch };
}
function recordsHost(j, storage = {}, cfg = { instance: 'test', setup: true }) {
  const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url), 'utf8'));
  const ls = { getItem: k => storage[k] ?? null, setItem: (k, v) => { storage[k] = String(v); } };
  const ctx = { window: { FLORA_RECORDS: cfg }, localStorage: ls, fetch: (u, i) => j.fetch(u, i), crypto: { randomUUID } , Blob, atob, URL, Object, Error, Promise, JSON, encodeURIComponent, Uint8Array, Math,
    FLORA_TABLES: pkg.processing.tables.map(t => ({ id: t.id, columns: t.columns })) };
  vm.runInNewContext(src('host-records.js') + '\nthis.Host = Host;', ctx);
  return ctx.Host;
}

test('records: first load creates the scope (cloud-first), a save is "saved" only after read-back', async () => {
  const j = journal(), Host = recordsHost(j);
  await Host.load();
  assert.equal(j.st.scopes.length, 1);
  assert.deepEqual(j.st.scopes[0].tables.map(t => t.mode), ['insert_only', 'insert_only', 'insert_only']);
  const rec = Flora.make.log({ id: 'p1' }, 'note', 'Misted');
  const r = await Host.insert(rec);
  assert.equal(r.state, 'saved');
  assert.equal(j.st.changes[0].row_id, rec.row.id);
  assert.equal(j.st.changes[0].origin_seq, 1);
  const { rows } = await Host.load();
  assert.equal(rows.flora_care_log[0].note, 'Misted');
});

test('records: an outage keeps the change on the phone; the retry reuses its op_id and nothing duplicates', async () => {
  const j = journal({ failPushes: 1 }), storage = {}, Host = recordsHost(j, storage);
  await Host.load();
  const r = await Host.insert(Flora.make.log({ id: 'p1' }, 'watered', null));
  assert.equal(r.state, 'device');
  assert.equal(r.message, 'Saved on this device. It will upload when you\u2019re back online.');
  assert.equal(Host.pending(), 1);
  const again = recordsHost(j, storage);
  await again.load();
  assert.equal(again.pending(), 0);
  assert.equal(j.st.changes.length, 1);
});

test('records: a move is a care-log row; a photo uploads first and the row refers to it', async () => {
  const j = journal(), Host = recordsHost(j);
  await Host.load();
  await Host.insert(Flora.make.move({ id: 'p1', space_id: 'a' }, 'b'));
  assert.equal(j.st.changes[0].table, 'flora_care_log');
  assert.equal(j.st.changes[0].values.action, 'moved');
  const ph = Flora.make.photo({ id: 'p1' }, 'data:image/jpeg;base64,AAAA');
  assert.equal((await Host.insert(ph)).state, 'saved');
  const c = j.st.changes[1];
  assert.match(c.values.photo_url, /^photo:/);
  assert.ok(j.st.photos[c.values.photo_url.slice(6)]);
  const { rows } = await Host.load();
  assert.equal(rows.flora_location_history[0].to_space_id, 'b');
  assert.match(Host.src(rows.flora_photos[0].photo_url), /^\/v1\/records\/rs_test\/photos\//);
});

test('records: origin_taken (shared phone, another account) moves to a fresh origin numbered from 1', async () => {
  const j = journal(); let first = true;
  const base = j.fetch;
  j.fetch = async (url, init = {}) => {
    if (first && /\/changes$/.test(url) && init.method === 'POST') { first = false; return { ok: false, status: 409, json: async () => ({ error: 'origin_taken' }) }; }
    return base(url, init);
  };
  const Host = recordsHost(j);
  await Host.load();
  assert.equal((await Host.insert(Flora.make.log({ id: 'p1' }, 'note', 'x'))).state, 'saved');
  assert.equal(j.st.changes[0].origin_seq, 1);
});

test('records: someone not invited gets no private journal; told to ask the owner', async () => {
  const j = journal(), Host = recordsHost(j, {}, { instance: 'test' });
  const posts = []; const base = j.fetch;
  j.fetch = async (url, init = {}) => { if (init.method === 'POST' && /\/scopes$/.test(url)) posts.push(url); return base(url, init); };
  try { await Host.load(); } catch (e) { /* load may surface it */ }
  const r = await Host.insert(Flora.make.log({ id: 'p1' }, 'note', 'x'));
  assert.notEqual(r.state, 'saved');
  assert.match(String(r.message || r.status || ''), /invite/);
  assert.equal(posts.length, 0);
});

// ---- records: sync fixes (shared instance, scope choice, viewers, held refusals, photos, read-back, retry) ----
const note = (plant, text, group) => { const r = Flora.make.log({ id: plant }, 'note', text); if (group) r.group = group; return r; };
const JPEG_URL = 'data:image/jpeg;base64,AAAA';
async function offline(j, Host, recs) { j.st.down = true; const out = []; for (const r of recs) out.push(await Host.insert(r)); j.st.down = false; return out; }
function ownedBy(j, owner, instance = 'test', id = 'rs_other') { const s = { scope_id: id, applet: 'flora', instance, tables: [], owner }; j.st.scopes.push(s); return s; }

test('records page: the web copy uses the same instance as the phone ("default")', () => {
  const html = readFileSync(new URL('../records/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes("var FLORA_RECORDS=window.FLORA_RECORDS||{instance:'default',setup:"));
  assert.ok(!html.includes('alpaca-playhouse'));
});

test('records: a member opening the setup link uses the shared copy, never a new private one', async () => {
  const j = journal(), s = ownedBy(j, 'owner@x');
  j.st.members[s.scope_id] = { 'me@x': 'editor' };
  const Host = recordsHost(j, {}, { instance: 'test', setup: true });
  await Host.load();
  assert.equal(j.st.scopePosts, 0, 'no POST /scopes as a member');
  assert.equal(Host.role(), 'editor');
  assert.equal((await Host.insert(note('p1', 'shared'))).state, 'saved');
  assert.equal(j.st.changes[0].scope, 'rs_other');
});

test('records: shared by two people and owning none, the first is used and a remembered choice wins', async () => {
  const j = journal(), a = ownedBy(j, 'a@x', 'test', 'rs_a'), b = ownedBy(j, 'b@x', 'test', 'rs_b');
  j.st.members.rs_a = { 'me@x': 'viewer' }; j.st.members.rs_b = { 'me@x': 'editor' };
  const storage = {}, Host = recordsHost(j, storage, { instance: 'test' });
  await Host.load();
  assert.deepEqual(JSON.parse(JSON.stringify(Host.scopes())), [{ scope_id: 'rs_a', role: 'viewer' }, { scope_id: 'rs_b', role: 'editor' }]);
  assert.equal(Host.scope(), 'rs_a');
  assert.equal(Host.chooseScope('rs_nope').ok, false);
  assert.equal(Host.chooseScope('rs_b').ok, true);
  assert.equal(storage['flora.records.scope.test'], 'rs_b');
  const again = recordsHost(j, storage, { instance: 'test' });
  await again.load();
  assert.equal(again.scope(), 'rs_b');
  assert.equal(again.role(), 'editor');
  assert.equal(j.st.scopePosts, 0);
  void a; void b;
});

test('records: the owner re-sends the tables on every load (schema merge)', async () => {
  const j = journal(), storage = {};
  await recordsHost(j, storage).load();
  assert.equal(j.st.scopePosts, 1, 'created');
  const H2 = recordsHost(j, storage);
  await H2.load();
  assert.equal(j.st.scopePosts, 2, 'merged on the next load');
  assert.equal(H2.statusLine().text, 'Up to date.');
});

test('records: a newer stored schema (merge refused) never stops load or saves and shows no error', async () => {
  const j = journal(), storage = {};
  await recordsHost(j, storage).load();
  // the cloud copy has a column this page does not know; sending the older tables is refused
  j.st.scopes[0].tables[0].columns.added_later = 'text';
  j.st.refuseScopePost = [409, { error: 'schema_conflict', message: 'A later call cannot remove or retype a column.' }];
  const H = recordsHost(j, storage);
  await H.load();
  assert.equal(j.st.scopePosts, 2, 'tried');
  assert.equal(H.statusLine().text, 'Up to date.');
  assert.equal((await H.insert(note('p1', 'still saves'))).state, 'saved');
  j.st.refuseScopePost = [500, { error: 'internal_error' }];
  const H3 = recordsHost(j, storage);
  await H3.load();
  assert.equal(H3.statusLine().text, 'Up to date.');
});

test('records: a viewer can read but every write is refused without queuing', async () => {
  const j = journal(), s = ownedBy(j, 'owner@x');
  j.st.members[s.scope_id] = { 'me@x': 'viewer' };
  const Host = recordsHost(j, {}, { instance: 'test' });
  await Host.load();
  assert.equal(Host.role(), 'viewer');
  const r = await Host.insert(note('p1', 'nope'));
  assert.deepEqual({ ...r }, { state: 'failed', message: 'You can view Plant Care but not add to it.' });
  assert.equal(Host.pending(), 0);
  assert.equal(Host.statusLine().text, 'You can view Plant Care but not add to it.');
});

test('records: a refused change is held with the rest of its save; the others upload and numbering stays contiguous', async () => {
  const j = journal(), Host = recordsHost(j);
  await Host.load();
  const long = 'x'.repeat(5000);
  j.st.refuse = c => (c.values.note === long ? [413, { error: 'row_too_large', message: 'A row is at most 4096 bytes.' }] : null);
  const plant = Flora.make.plant({}, {}); plant.group = 'gP';
  await offline(j, Host, [note('p1', 'first', 'gA'), note('p2', long, 'gB'), note('p2', 'same save as the long one', 'gB'), plant, note('p3', 'last', 'gC')]);
  // the plant row itself is refused; a later note about that plant (another save) must not upload without it
  j.st.refuse = c => (c.values.note === long ? [413, { error: 'row_too_large' }] : c.table === 'flora' ? [400, { error: 'invalid_values' }] : null);
  j.st.down = true; await Host.insert(note(plant.row.id, 'about the new plant', 'gD')); j.st.down = false;
  await Host.retry();
  assert.deepEqual(j.st.changes.map(c => c.values.note), ['first', 'last']);
  assert.deepEqual(j.st.changes.map(c => c.origin_seq), [1, 2]);
  assert.equal(Host.pending(), 0);
  const held = Host.held().map(h => [h.values.note || h.table, h.reason, !!h.follower]);
  assert.deepEqual(held, [[long, 'row_too_large', false], ['same save as the long one', 'row_too_large', true], ['flora', 'invalid_values', false], ['about the new plant', 'invalid_values', true]]);
  assert.equal(Host.statusLine().text, '1 note is too long to upload. 1 change couldn’t be uploaded. You can discard them.');
  // later saves carry on from the next number
  j.st.refuse = null;
  assert.equal((await Host.insert(note('p1', 'after'))).state, 'saved');
  assert.equal(j.st.changes.at(-1).origin_seq, 3);
  Host.discardHeld();
  assert.equal(Host.statusLine().text, 'Up to date.');
});

test('records: a transient refusal (409 erasure_pending, 5xx, offline) keeps everything queued', async () => {
  const j = journal(), Host = recordsHost(j);
  await Host.load();
  j.st.refuse = () => [409, { error: 'erasure_pending' }];
  const r = await Host.insert(note('p1', 'wait'));
  assert.equal(r.state, 'device');
  assert.equal(Host.pending(), 1);
  assert.equal(Host.held().length, 0);
  assert.equal(Host.statusLine().text, 'Couldn’t reach Bridgit. Your changes are kept on this device. 1 change is waiting on this device.');
  j.st.refuse = null;
  await Host.retry();
  assert.equal(Host.pending(), 0);
  assert.equal(Host.statusLine().text, 'Up to date.');
});

test('records: read_only and scope_deleting hold every waiting change with that reason', async () => {
  for (const [code, text] of [['read_only', '2 notes weren’t sent because you can only view this Plant Care. You can discard them.'],
    ['scope_deleting', '2 notes weren’t sent because the owner is deleting this cloud copy. You can discard them.']]) {
    const j = journal(), Host = recordsHost(j);
    await Host.load();
    await offline(j, Host, [note('p1', 'a', 'g1'), note('p1', 'b', 'g2')]);
    j.st.refuse = () => [code === 'read_only' ? 403 : 409, { error: code }];
    await Host.retry();
    assert.equal(Host.pending(), 0);
    assert.deepEqual(Host.held().map(h => h.reason), [code, code]);
    assert.equal(Host.statusLine().text, code === 'read_only' ? 'You can view Plant Care but not add to it. ' + text : text);
  }
});

test('records: a photo refused for storage quota holds its save; the rest uploads', async () => {
  const j = journal(), Host = recordsHost(j);
  await Host.load();
  j.st.refusePhoto = () => [413, { error: 'quota_exceeded', message: 'Photo storage for this account is full.' }];
  const ph = Flora.make.photo({ id: 'p1' }, JPEG_URL); ph.group = 'g1';
  const lg = Flora.make.log({ id: 'p1' }, 'photo', null, { photo_url: JPEG_URL }); lg.group = 'g1';
  const r = await Host.insert(ph);
  assert.equal(r.state, 'failed');
  assert.equal(r.message, '1 photo couldn’t upload because photo storage for this account is full. You can discard it.');
  await Host.insert(lg);
  assert.equal((await Host.insert(note('p1', 'plain note'))).state, 'saved');
  assert.deepEqual(j.st.changes.map(c => c.values.note), ['plain note']);
  assert.equal(j.st.changes[0].origin_seq, 1);
  assert.equal(Host.statusLine().text, '1 photo couldn’t upload because photo storage for this account is full. You can discard it.');
});

test('records: photo bytes stay until the row is accepted; photo_unavailable re-uploads once', async () => {
  const j = journal(), Host = recordsHost(j);
  await Host.load();
  let lost = true;
  j.st.refuse = c => (c.values.photo_url && lost ? (lost = false, [409, { error: 'photo_unavailable', message: 'Upload the photo again, then save.' }]) : null);
  const r = await Host.insert(Flora.make.photo({ id: 'p1' }, JPEG_URL));
  assert.equal(r.state, 'saved', r.message);
  assert.equal(j.st.photoPosts, 2, 'uploaded again after photo_unavailable');
  assert.equal(Host.pending(), 0);
  // a second loss with no bytes left to send is held, not retried forever
  j.st.refuse = c => (c.values.photo_url ? [409, { error: 'photo_unavailable' }] : null);
  const r2 = await Host.insert(Flora.make.photo({ id: 'p1' }, JPEG_URL));
  assert.equal(r2.state, 'failed');
  assert.equal(Host.held().length, 1);
  assert.equal(j.st.photoPosts, 4);
});

test('records: one upload per picture within one save, online or offline', async () => {
  for (const off of [false, true]) {
    const j = journal(), Host = recordsHost(j);
    await Host.load();
    const ph = Flora.make.photo({ id: 'p1' }, JPEG_URL); ph.group = 'g1';
    const lg = Flora.make.log({ id: 'p1' }, 'photo', null, { photo_url: JPEG_URL }); lg.group = 'g1';
    const other = Flora.make.photo({ id: 'p1' }, JPEG_URL); other.group = 'g2';
    if (off) { await offline(j, Host, [ph, lg, other]); await Host.retry(); }
    else { for (const r of [ph, lg, other]) assert.equal((await Host.insert(r)).state, 'saved'); }
    assert.equal(j.st.photoPosts, 2, 'one per save');
    const urls = j.st.changes.map(c => c.values.photo_url);
    assert.equal(urls[0], urls[1]);
    assert.notEqual(urls[0], urls[2]);
    assert.ok(urls.every(u => /^photo:/.test(u)));
  }
});

test('records: read-back reads the one row at the pushed seq, not the whole table', async () => {
  const j = journal(), Host = recordsHost(j);
  await Host.load();
  for (let i = 0; i < 3; i++) await Host.insert(note('p1', 'n' + i));
  j.st.rowQueries.length = 0;
  assert.equal((await Host.insert(note('p1', 'n3'))).state, 'saved');
  assert.deepEqual(j.st.rowQueries, ['?table=flora_care_log&after=3&limit=1']);
});

test('records: a long outbox is sent in batches until it is empty', async () => {
  const j = journal(), Host = recordsHost(j), recs = [];
  await Host.load();
  for (let i = 0; i < 250; i++) recs.push(note('p1', 'n' + i));
  await offline(j, Host, recs);
  const before = j.st.pushes;
  await Host.retry();
  assert.equal(Host.pending(), 0);
  assert.equal(j.st.changes.length, 250);
  assert.equal(j.st.pushes - before, 2);
});

test('records: signed out shows a short sign-in line and a real sign-in link', async () => {
  const j = journal(); j.st.unauth = true;
  const Host = recordsHost(j, {}, { instance: 'test', setup: true });
  await Host.load();
  assert.equal(Host.needsSignIn(), true);
  assert.equal(Host.statusLine().text, 'Sign in to continue.');
  assert.equal(Host.signInUrl(), '/login/?next=' + encodeURIComponent('/p/plantcare?setup'));
  const r = await Host.insert(note('p1', 'x'));
  assert.equal(r.message, 'Saved on this device. Sign in to continue.');
  assert.equal(recordsHost(j, {}, { instance: 'test' }).signInUrl(), '/login/?next=%2Fp%2Fplantcare');
});

test('records: not invited wording', async () => {
  const j = journal(), Host = recordsHost(j, {}, { instance: 'test' });
  await Host.load();
  assert.equal(Host.statusLine().text, 'This account hasn’t been invited to this Plant Care. Ask the owner to add your email address.');
});

test('records: an owner who is also shared another copy opens their own by default, and the chosen one after a switch', async () => {
  const j = journal(), storage = {};
  await recordsHost(j, storage).load();                       // creates rs_test, owned
  const other = ownedBy(j, 'friend@x'); j.st.members[other.scope_id] = { 'me@x': 'editor' };
  const H = recordsHost(j, storage);
  await H.load();
  assert.equal(H.scope(), 'rs_test');
  assert.equal(H.scopes().length, 2);
  assert.equal(H.chooseScope('rs_other').ok, true);
  const posts = j.st.scopePosts;
  const H2 = recordsHost(j, storage);
  await H2.load();
  assert.equal(H2.scope(), 'rs_other');
  assert.equal(H2.role(), 'editor');
  assert.equal(j.st.scopePosts, posts, 'no POST /scopes when a shared copy is open');
});

test('records: switching copies waits until nothing is queued', async () => {
  const j = journal(), storage = {};
  await recordsHost(j, storage).load();
  const other = ownedBy(j, 'friend@x'); j.st.members[other.scope_id] = { 'me@x': 'editor' };
  const H = recordsHost(j, storage);
  await H.load();
  await offline(j, H, [note('p1', 'queued')]);
  assert.deepEqual({ ...H.chooseScope('rs_other') }, { ok: false, message: 'Wait until your changes have uploaded, then switch.' });
});

test('records: a change queued for one cloud copy is never sent to another', async () => {
  const j = journal(), a = ownedBy(j, 'a@x', 'test', 'rs_a'), storage = {};
  j.st.members.rs_a = { 'me@x': 'editor' };
  const H = recordsHost(j, storage, { instance: 'test' });
  await H.load();
  assert.equal(H.scope(), 'rs_a');
  await offline(j, H, [note('p1', 'for copy A')]);
  assert.equal(JSON.parse(storage['flora.records.test']).outbox[0].scope_id, 'rs_a');
  storage['flora.records.scope.test'] = 'rs_a';
  // copy A disappears (access removed); another copy is shared, so the page now picks B
  j.st.scopes.splice(j.st.scopes.indexOf(a), 1);
  const b = ownedBy(j, 'b@x', 'test', 'rs_b'); j.st.members.rs_b = { 'me@x': 'editor' };
  const H2 = recordsHost(j, storage, { instance: 'test' });
  await H2.load();
  assert.equal(H2.scope(), 'rs_b');
  assert.equal(j.st.changes.length, 0, 'nothing pushed to B');
  assert.equal(H2.pending(), 0);
  assert.deepEqual(H2.held().map(h => h.reason), ['other_copy']);
  assert.equal(H2.statusLine().text, '1 change was written for a different cloud copy and wasn\u2019t sent. You can discard it.');
  // new notes go to B, numbered from the start
  assert.equal((await H2.insert(note('p1', 'for copy B'))).state, 'saved');
  assert.deepEqual(j.st.changes.map(c => [c.scope, c.values.note, c.origin_seq]), [['rs_b', 'for copy B', 1]]);
  void b;
});

test('records: changes queued before a copy is known belong to the first copy opened', async () => {
  const j = journal(), storage = {};
  j.st.down = true;
  const H = recordsHost(j, storage);
  await H.load();
  await H.insert(note('p1', 'before any copy'));
  j.st.down = false;
  assert.equal(JSON.parse(storage['flora.records.test']).outbox[0].scope_id, undefined);
  const H2 = recordsHost(j, storage);
  await H2.load();
  assert.equal(H2.pending(), 0);
  assert.deepEqual(j.st.changes.map(c => [c.scope, c.values.note]), [['rs_test', 'before any copy']]);
});

test('records: row_exists for a row the server already has counts as sent; otherwise it is held', async () => {
  for (const code of ['row_exists', 'op_conflict']) {
    // the server has the row (a lost reply): drop it and renumber the rest
    const j = journal(), Host = recordsHost(j);
    await Host.load();
    const lost = note('p1', 'reply was lost'), after = note('p1', 'after');
    await offline(j, Host, [lost, after]);
    (j.st.rows.flora_care_log ||= []).push({ row_id: lost.row.id, values: { note: lost.row.note }, seq: ++j.st.seq, deleted: 0 });
    j.st.refuse = c => (c.row_id === lost.row.id ? [409, { error: code }] : null);
    await Host.retry();
    assert.equal(Host.pending(), 0, code);
    assert.equal(Host.held().length, 0, code);
    assert.deepEqual(j.st.changes.map(c => [c.values.note, c.origin_seq]), [['after', 1]], code);
    // the server does not have it: held
    const j2 = journal(), H2 = recordsHost(j2);
    await H2.load();
    const odd = note('p1', 'refused');
    await offline(j2, H2, [odd, note('p1', 'fine')]);
    j2.st.refuse = c => (c.row_id === odd.row.id ? [409, { error: code }] : null);
    await H2.retry();
    assert.deepEqual(H2.held().map(h => [h.values.note, h.reason]), [['refused', code]], code);
    assert.deepEqual(j2.st.changes.map(c => [c.values.note, c.origin_seq]), [['fine', 1]], code);
    assert.equal(H2.statusLine().text, '1 change couldn\u2019t be uploaded. You can discard it.');
  }
});
