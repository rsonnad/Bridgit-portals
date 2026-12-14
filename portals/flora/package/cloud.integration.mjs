// Plant Care's real host-records.js adapter against the real Feedback Worker (Miniflare, local D1 + R2).
// Run from a bridgit-cloud checkout that has the record journal: BRIDGIT_CLOUD_FEEDBACK=$PWD/feedback node --test --test-force-exit <path to this file>
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';

const CLOUD = process.env.BRIDGIT_CLOUD_FEEDBACK || new URL('../../../../bridgit-cloud/feedback', import.meta.url).pathname;
const PORTAL = new URL('.', import.meta.url).pathname.replace(/\/$/, '');
const { Miniflare } = await import(`${CLOUD}/node_modules/miniflare/dist/src/index.js`);
const { applyMigrations } = await import(`${CLOUD}/test/support/d1.mjs`);
const Flora = (await import(`${PORTAL}/src/store.js`)).default;

const CLIENT_ID = '1234-test.apps.googleusercontent.com';
const ORIGIN = 'https://bridgit.cc';
const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const google = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const JWKS = JSON.stringify({ keys: [{ ...(await crypto.subtle.exportKey('jwk', google.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
async function idToken(claims) {
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64url({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b64url({ iss: 'https://accounts.google.com', aud: CLIENT_ID, email_verified: true, iat: now, exp: now + 3600, ...claims })}`;
  return `${head}.${Buffer.from(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', google.privateKey, new TextEncoder().encode(head)))).toString('base64url')}`;
}
// a real decodable JPEG, taken from the journal's own tests
const testSrc = readFileSync(`${CLOUD}/test/record-journal.test.mjs`, 'utf8');
const hex = (name) => testSrc.match(new RegExp(`const ${name} = Buffer.from\\('([0-9a-f]+)'`))[1];
const JPEG = Buffer.concat([Buffer.from(hex('JPEG_APP0'), 'hex'), Buffer.from('fffe000a0101010101010101', 'hex'), Buffer.from(hex('JPEG_SUFFIX'), 'hex')]);

let mf;
before(async () => {
  mf = new Miniflare({
    modules: true,
    rootPath: new URL('..', `file://${CLOUD}/`).pathname,
    scriptPath: `${CLOUD}/src/worker.mjs`,
    modulesRules: [{ type: 'ESModule', include: ['**/*.mjs'] }],
    compatibilityDate: '2026-08-01',
    d1Databases: ['DB'],
    r2Buckets: ['APPLET_ASSETS'],
    bindings: { GOOGLE_CLIENT_ID: CLIENT_ID, WATCH_ORIGINS: ORIGIN },
    outboundService: async (req) => new URL(req.url).hostname === 'www.googleapis.com'
      ? new Response(JWKS, { headers: { 'content-type': 'application/json' } }) : Response.json({}),
  });
  await applyMigrations(await mf.getD1Database('DB'));
});
after(() => mf?.dispose());

async function signIn(label) {
  const email = `${label}.${randomUUID().slice(0, 8)}@gmail.com`;
  const r = await mf.dispatchFetch('https://fb.test/v1/watch/session', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ id_token: await idToken({ sub: `pc-${label}-${randomUUID()}`, email }) }) });
  const body = await r.json();
  assert.equal(r.status, 201, JSON.stringify(body));
  return { email, token: body.session };
}
// the page's fetch: same paths the bridgit.cc proxy forwards, with this person's session
function pageFetch(token, net = { online: true }) {
  return async (url, init = {}) => {
    if (!net.online) throw new TypeError('Failed to fetch');
    const h = new Headers(init.headers || {});
    h.set('authorization', `Bearer ${token}`); h.set('origin', ORIGIN);
    let body = init.body;
    if (body && typeof body.arrayBuffer === 'function') body = new Uint8Array(await body.arrayBuffer());
    const res = await mf.dispatchFetch(new URL(url, 'https://fb.test').href, { method: init.method || 'GET', headers: h, body });
    const buf = new Uint8Array(await res.arrayBuffer());
    return new Response(buf.length ? buf : null, { status: res.status, headers: res.headers });
  };
}
function host(token, cfg, storage = {}, net) {
  const pkg = JSON.parse(readFileSync(`${PORTAL}/applet.json`, 'utf8'));
  const ls = { getItem: (k) => storage[k] ?? null, setItem: (k, v) => { storage[k] = String(v); } };
  const ctx = { window: { FLORA_RECORDS: { base: 'https://fb.test', instance: 'real-' + cfg.instance, setup: !!cfg.setup } }, localStorage: ls, fetch: pageFetch(token, net),
    crypto: { randomUUID }, Blob, atob, URL, Object, Error, Promise, JSON, encodeURIComponent, Uint8Array, Math, Response, Headers,
    FLORA_TABLES: pkg.processing.tables.map((t) => ({ id: t.id, columns: t.columns })) };
  vm.runInNewContext(readFileSync(`${PORTAL}/src/host-records.js`, 'utf8') + '\nthis.Host = Host;', ctx);
  return ctx.Host;
}
const call = (token, method, path, body) => mf.dispatchFetch(`https://fb.test${path}`, { method, headers: { authorization: `Bearer ${token}`, origin: ORIGIN, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });

test('owner setup link starts the cloud copy; a care note is saved only after read-back, and survives a fresh page', async () => {
  const owner = await signIn('owner');
  const H = host(owner.token, { instance: 'a', setup: true });
  await H.load();
  const r = await H.insert(Flora.make.log({ id: 'plant-1' }, 'note', 'Watered, rotated a quarter turn'));
  assert.equal(r.state, 'saved', r.message);
  const fresh = await host(owner.token, { instance: 'a' }).load();
  assert.ok(fresh.rows.flora_care_log.some((x) => x.note === 'Watered, rotated a quarter turn'));
});

test('a photo note uploads the photo first and the row points at a readable photo', async () => {
  const owner = await signIn('photo');
  const H = host(owner.token, { instance: 'b', setup: true });
  await H.load();
  const rec = Flora.make.log({ id: 'plant-2' }, 'note', 'Yellow leaf');
  rec.row.photo_url = 'data:image/jpeg;base64,' + JPEG.toString('base64');
  const r = await H.insert(rec);
  assert.equal(r.state, 'saved', r.message);
  const rows = (await host(owner.token, { instance: 'b' }).load()).rows.flora_care_log;
  const row = rows.find((x) => x.note === 'Yellow leaf');
  assert.ok(row && /^photo:/.test(row.photo_url), JSON.stringify(row));
  const scopes = await (await call(owner.token, 'GET', '/v1/records/scopes')).json();
  const scope = scopes.scopes.find((s) => s.instance === 'real-b').scope_id;
  const img = await call(owner.token, 'GET', `/v1/records/${scope}/photos/${row.photo_url.slice(6)}`);
  assert.equal(img.status, 200);
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), JPEG);
});

test('someone not invited gets no private journal and is told to ask the owner; once invited they can save', async () => {
  const owner = await signIn('own2'), guest = await signIn('guest');
  await host(owner.token, { instance: 'c', setup: true }).load();
  const G = host(guest.token, { instance: 'c' });
  await G.load();
  const r = await G.insert(Flora.make.log({ id: 'plant-3' }, 'note', 'hi'));
  assert.notEqual(r.state, 'saved');
  assert.match(r.message, /invite/);
  assert.equal((await (await call(guest.token, 'GET', '/v1/records/scopes')).json()).scopes.length, 0);
  const scope = (await (await call(owner.token, 'GET', '/v1/records/scopes')).json()).scopes.find((s) => s.instance === 'real-c').scope_id;
  assert.equal((await call(owner.token, 'PUT', `/v1/records/${scope}/members`, { email: guest.email, role: 'editor' })).status, 200);
  const G2 = host(guest.token, { instance: 'c' });
  await G2.load();
  const r2 = await G2.insert(Flora.make.log({ id: 'plant-3' }, 'note', 'invited now'));
  assert.equal(r2.state, 'saved', r2.message);
});

test('a note written offline before access changed is held, not sent; new notes still save', async () => {
  const owner = await signIn('own3'), ed = await signIn('ed');
  await host(owner.token, { instance: 'd', setup: true }).load();
  const scope = (await (await call(owner.token, 'GET', '/v1/records/scopes')).json()).scopes.find((s) => s.instance === 'real-d').scope_id;
  assert.equal((await call(owner.token, 'PUT', `/v1/records/${scope}/members`, { email: ed.email, role: 'editor' })).status, 200);
  const storage = {}, net = { online: true };
  const E = host(ed.token, { instance: 'd' }, storage, net);
  await E.load();                                     // online: learns the current grant
  net.online = false;
  const off = await E.insert(Flora.make.log({ id: 'plant-4' }, 'note', 'offline'));
  assert.equal(off.state, 'device', off.message);     // kept on the phone, not claimed as saved
  assert.equal((await call(owner.token, 'DELETE', `/v1/records/${scope}/members?email=${encodeURIComponent(ed.email)}`)).status, 200);
  assert.equal((await call(owner.token, 'PUT', `/v1/records/${scope}/members`, { email: ed.email, role: 'editor' })).status, 200);
  net.online = true;
  const E2 = host(ed.token, { instance: 'd' }, storage, net);   // a later page load, back online
  await E2.load();
  assert.equal(E2.pending(), 0, 'old note left the outbox');
  assert.equal(E2.held().length, 1, 'old note held for the person');
  assert.match(E2.statusLine().text, /stayed on this device because your access to Plant Care changed/);
  const rows = (await host(owner.token, { instance: 'd' }).load()).rows.flora_care_log;
  assert.ok(!rows.some((x) => x.note === 'offline'), 'old note not stored');
  const r = await E2.insert(Flora.make.log({ id: 'plant-4' }, 'note', 'after reinvite'));
  assert.equal(r.state, 'saved', r.message);
  E2.discardHeld();
  assert.equal(E2.held().length, 0);
});

test('an invited editor opening the setup link uses the shared copy and gets no private one', async () => {
  const owner = await signIn('own4'), ed = await signIn('ed4');
  await host(owner.token, { instance: 'e', setup: true }).load();
  const scope = (await (await call(owner.token, 'GET', '/v1/records/scopes')).json()).scopes.find((s) => s.instance === 'real-e').scope_id;
  assert.equal((await call(owner.token, 'PUT', `/v1/records/${scope}/members`, { email: ed.email, role: 'editor' })).status, 200);
  const E = host(ed.token, { instance: 'e', setup: true });
  await E.load();
  assert.equal(E.role(), 'editor');
  const r = await E.insert(Flora.make.log({ id: 'plant-5' }, 'note', 'shared note'));
  assert.equal(r.state, 'saved', r.message);
  const mine = (await (await call(ed.token, 'GET', '/v1/records/scopes')).json()).scopes.filter((s) => s.instance === 'real-e');
  assert.deepEqual(mine.map((s) => [s.scope_id, s.role]), [[scope, 'editor']]);
});

test('an invited viewer reads but cannot add, and nothing is pushed', async () => {
  const owner = await signIn('own5'), vw = await signIn('vw5');
  const O = host(owner.token, { instance: 'f', setup: true });
  await O.load();
  assert.equal((await O.insert(Flora.make.log({ id: 'plant-6' }, 'note', 'by owner'))).state, 'saved');
  const scope = (await (await call(owner.token, 'GET', '/v1/records/scopes')).json()).scopes.find((s) => s.instance === 'real-f').scope_id;
  assert.equal((await call(owner.token, 'PUT', `/v1/records/${scope}/members`, { email: vw.email, role: 'viewer' })).status, 200);
  const V = host(vw.token, { instance: 'f' });
  const { rows } = await V.load();
  assert.ok(rows.flora_care_log.some((x) => x.note === 'by owner'));
  assert.equal(V.role(), 'viewer');
  const r = await V.insert(Flora.make.log({ id: 'plant-6' }, 'note', 'by viewer'));
  assert.equal(r.state, 'failed');
  assert.equal(r.message, 'You can view Plant Care but not add to it.');
  assert.equal(V.pending(), 0);
  const after = (await host(owner.token, { instance: 'f' }).load()).rows.flora_care_log;
  assert.ok(!after.some((x) => x.note === 'by viewer'));
});
