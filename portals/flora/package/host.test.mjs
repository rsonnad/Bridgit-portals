// Host adapter checks: a save is reported only after the row is read back,
// writes are insert-only, and the built package embeds the card it declares.
// Run: node --test portals/flora/package/
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';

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
