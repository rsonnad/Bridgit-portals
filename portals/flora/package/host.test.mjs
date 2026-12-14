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
  assert.match(r.message, /Saved on this phone ✓ · not synced to the shared backend/);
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
  assert.match(r.message, /Kept on this phone only — not saved to the shared backend \(Unknown resource: flora_care_log\)/);
  assert.equal(JSON.parse(store['flora.outbox.v1']).length, 1);
  assert.match(Host.statusLine().text, /Shared backend unavailable/);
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
  assert.equal(r.message, 'Saved to the shared backend ✓');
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

// A fake cloud record journal (bridgit-cloud architecture 54): scopes, insert-only push with
// op_id idempotency and contiguous origin_seq, rows read-back, photos.
function journal({ failPushes = 0 } = {}) {
  const st = { scopes: [], changes: [], rows: {}, photos: {}, origins: {}, seq: 0, pushes: 0 };
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  async function fetch(url, init = {}) {
    const u = new URL(url, 'https://bridgit.cc'), p = u.pathname.replace(/^\/v1\/records/, ''), m = init.method || 'GET';
    if (p === '/scopes' && m === 'GET') return reply(200, { scopes: st.scopes.map(s => ({ ...s, role: 'owner' })) });
    if (p === '/scopes' && m === 'POST') { const b = JSON.parse(init.body); const s = { scope_id: 'rs_test', applet: b.applet, instance: b.instance, tables: b.tables }; st.scopes.push(s); return reply(200, { scope: s }); }
    let x;
    if ((x = p.match(/^\/(rs_\w+)\/photos$/)) && m === 'POST') { st.photos[init.headers['X-Photo-Id']] = init.body; return reply(200, { ok: true }); }
    if ((x = p.match(/^\/(rs_\w+)\/changes$/)) && m === 'POST') {
      if (st.pushes++ < failPushes) return reply(503, { error: 'unavailable' });
      const b = JSON.parse(init.body), key = b.origin + '/' + b.generation, accepted = [], duplicates = [];
      for (const c of b.changes) {
        const dup = st.changes.find(o => o.op_id === c.op_id);
        if (dup) { duplicates.push({ op_id: c.op_id, seq: dup.seq }); continue; }
        const expected = (st.origins[key] || 0) + 1;
        if (c.origin_seq !== expected) return reply(409, { error: 'origin_gap', code: 'origin_gap', expected });
        if (c.op !== 'insert') return reply(409, { code: 'insert_only' });
        st.origins[key] = c.origin_seq;
        const seq = ++st.seq; st.changes.push({ ...c, seq });
        (st.rows[c.table] ||= []).push({ row_id: c.row_id, values: c.values, revision: c.op_id, seq, deleted: 0 });
        accepted.push({ op_id: c.op_id, seq });
      }
      return reply(200, { accepted, duplicates, seq: st.seq });
    }
    if ((x = p.match(/^\/(rs_\w+)\/rows$/)) && m === 'GET') {
      const t = u.searchParams.get('table'), after = +u.searchParams.get('after');
      return reply(200, { rows: (st.rows[t] || []).filter(r => r.seq > after), next: null, seq: st.seq });
    }
    return reply(404, { error: 'not_found' });
  }
  return { st, fetch };
}
function recordsHost(j, storage = {}, cfg = { instance: 'test', setup: true }) {
  const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url), 'utf8'));
  const ls = { getItem: k => storage[k] ?? null, setItem: (k, v) => { storage[k] = String(v); } };
  const ctx = { window: { FLORA_RECORDS: cfg }, localStorage: ls, fetch: j.fetch, crypto: { randomUUID } , Blob, atob, URL, Object, Error, Promise, JSON, encodeURIComponent, Uint8Array, Math,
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
  assert.match(r.message, /Kept on this phone only/);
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
