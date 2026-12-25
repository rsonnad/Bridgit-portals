// The applet and the agent command line against the real bridgit-feedback Worker (Miniflare, its own D1 migrations):
// an owner session, two attested devices that sign their requests, and a Linux service.
// Run: TMPDIR=~/tmp BRIDGIT_CLOUD_DIR=<backend checkout with the shared applet backend> node --test portals/event-registry/package/e2e.test.mjs
// (needs `npm ci --prefix feedback` and `node tools/build-info.mjs` in that checkout). Skips without it or without the shared-board portal.
// D1_CACHE=<folder> keeps the migrated, empty database there, so later runs start in seconds.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { run } from '../agent/registry.mjs';

const require = createRequire(import.meta.url), { Registry } = globalThis;
const Applet = require('./src/applet.js'), WebHost = require('./src/host-web.js'), PhoneHost = require('./src/host-bridgit.js');
const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url))), page = JSON.parse(readFileSync(new URL('page.json', import.meta.url)));
const CLOUD = process.env.BRIDGIT_CLOUD_DIR && resolve(process.env.BRIDGIT_CLOUD_DIR);
const PROXY = new URL('../../shared-board/package/reference/phone-shared-proxy.mjs', import.meta.url);
const ready = CLOUD && existsSync(PROXY) && ['node_modules/miniflare', 'src/build-info.mjs', 'src/applet-shared.mjs', 'src/orchestration.mjs'].every(p => existsSync(join(CLOUD, 'feedback', p)));
const from = p => import(pathToFileURL(join(CLOUD, 'feedback', p)));

test('Event Registry on the real backend', { skip: !ready && 'needs the shared-board portal, and BRIDGIT_CLOUD_DIR set to a backend checkout with the shared applet backend' }, async t => {
  const { sharedProxy } = await import(PROXY);
  const { Miniflare } = createRequire(join(CLOUD, 'feedback/package.json'))('miniflare');
  const { installIdFor, signingText, sha256Hex } = await from('src/worker.mjs');
  const { client3Package, client3Signer } = await from('src/watch-device-read.mjs');
  const { applyMigrations } = await from('test/support/d1.mjs');
  process.chdir(CLOUD);
  const cache = process.env.D1_CACHE && resolve(process.env.D1_CACHE), d1Persist = mkdtempSync(join(tmpdir(), 'er-d1-')), warm = cache && existsSync(cache);
  if (warm) cpSync(cache, d1Persist, { recursive: true });
  const worker = () => new Miniflare({ d1Persist, modules: true, scriptPath: join(CLOUD, 'feedback/src/worker.mjs'), modulesRules: [{ type: 'ESModule', include: ['**/*.mjs'] }], compatibilityDate: '2026-08-01', d1Databases: ['DB'] });
  let mf = worker();
  t.after(async () => { await mf.dispose(); rmSync(d1Persist, { recursive: true, force: true }); });
  if (!warm) {
    await applyMigrations(await mf.getD1Database('DB'));
    if (cache) { await mf.dispose(); const part = cache + '.part'; cpSync(d1Persist, part, { recursive: true }); renameSync(part, cache); mf = worker(); }
  }
  const db = await mf.getD1Database('DB');
  const BASE = 'https://fb.test', sub = crypto.randomUUID(), token = 'bws_' + crypto.randomUUID();
  await db.prepare('INSERT INTO watch_sessions VALUES(?,?,?,?,?)').bind(await sha256Hex(token), sub, 'owner@example.org', Date.now(), Date.now() + 3600000).run();
  const api = (extra = {}) => Applet.create(WebHost.create({ registry: BASE, shared: BASE, session: () => token, fetch: (u, i) => mf.dispatchFetch(u, { method: i.method, headers: i.headers, body: i.body }), ...extra }));
  const agent = (...args) => run(args, { session: token, api: BASE, fetch: (u, i) => mf.dispatchFetch(u, { method: i.method, headers: i.headers, body: i.body }) });
  async function device(name, service = false) {
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']), spki = await crypto.subtle.exportKey('spki', keys.publicKey);
    const id = await installIdFor(spki), epoch = crypto.randomUUID();
    await db.prepare(`INSERT INTO installs(install_id,key_hash,created_at,last_seen_at,app_version,public_key,trust,trust_reason,attested_package,attested_signer) VALUES(?,'',0,0,'4.0.1',?,?,?,?,?)`)
      .bind(id, Buffer.from(spki).toString('base64'), service ? 'unverified' : 'client3_attested', service ? 'client3_service' : null, service ? null : client3Package, service ? null : client3Signer).run();
    await db.prepare('INSERT INTO watch_links(install_id,google_sub,email,linked_at,phone_name,account_read_epoch) VALUES(?,?,?,0,?,?)').bind(id, sub, 'owner@example.org', name, epoch).run();
    const call = async (method, path, data) => {
      const at = Date.now(), nonce = crypto.randomUUID(), text = data === undefined ? '' : JSON.stringify(data);
      const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(signingText(id, method, path, at, nonce, await sha256Hex(text))));
      return mf.dispatchFetch(BASE + path, { method, body: text || undefined, headers: { 'content-type': 'application/json', 'x-bridgit-install': id, 'x-bridgit-signature': `at=${at},nonce=${nonce},sig=${Buffer.from(sig).toString('base64')}` } });
    };
    const post = async (op, data) => { const r = await call('POST', '/v1/orchestration/' + op, data), b = await r.json(); assert.equal(r.status, 200, op + ' ' + JSON.stringify(b)); return b; };
    return { id, epoch, call, post };
  }
  const hall = await device('Hall phone'), den = await device('Den tablet'), pc = await device('Studio PC', true);

  await t.test('the real validators accept the package and the page', async () => {
    const { checkDefinition } = await from('src/template-schema.mjs'), { checkPage } = await from('src/page-format.mjs');
    await checkDefinition(structuredClone(pkg)); checkPage(page);
  });

  await t.test('before shared mode: the registry works and nothing pretends to be saved', async () => {
    const a = api(); await a.check();
    assert.equal(a.state.registry.revision, 0); assert.equal(a.state.shared.ok, false); assert.equal(a.summary().state, 'empty');
    assert.deepEqual(a.state.devices.map(d => d.name).sort(), ['Den tablet', 'Hall phone', 'Studio PC']);
    await assert.rejects(agent('propose', 'delete', 'types', 'x@1'), /cannot be saved/);
  });

  const proxy = sharedProxy({ applet: 'pkg.event-registry', definition: pkg, call: hall.call });
  const on = await proxy.enable('Event Registry'); assert.equal(on.status, 200, await on.clone().text());
  const make = async (a, kind, id, value) => { const r = await a.propose({ op: 'put', kind, id, value }); return a.approve(r.change.uid, r.seen); };

  await t.test('the owner registers types, endpoints and a subscription; a second reader sees them', async () => {
    const a = api(); await a.check();
    await make(a, 'types', 'door.opened@1', { fields: { room: 'string' }, example: { room: 'hall' } });
    await make(a, 'types', 'music.on@1', { fields: { room: 'string', loud: 'boolean' }, example: { room: 'den', loud: false } });
    await make(a, 'groups', 'evening@1', { types: ['door.opened@1', 'music.on@1'] });
    await make(a, 'endpoints', 'hall', { device: hall.id, publish: ['door.opened@1'], receive: [] });
    await make(a, 'endpoints', 'den', { device: den.id, publish: [], receive: ['door.opened@1', 'music.on@1'] });
    await make(a, 'endpoints', 'studio', { device: pc.id, softwareKey: true, publish: ['music.on@1'], receive: [] });
    await make(a, 'subscriptions', 'greet', { receiver: 'den', types: [], groups: ['evening@1'], mode: 'immediate', where: { room: 'hall' } });
    const b = api(); await b.check();
    assert.equal(b.state.registry.revision, 7); assert.ok(b.state.changes.every(c => c.state === 'applied')); assert.equal(b.state.changes.length, 7);
    assert.deepEqual(b.state.problems.filter(p => p.level === 'problem').map(p => p.code), ['service_not_named']);
  });

  await t.test('real events: the routes shown are the ones delivered, and activity follows', async () => {
    const a = api(); await a.check(); const e = a.state.registry.endpoints;
    const event = (endpoint, type, payload) => ({ endpoint, binding: e[endpoint].binding, occurrence: crypto.randomUUID(), type, occurred: Date.now(), expires: Date.now() + 900000, payload });
    await hall.post('publish', event('hall', 'door.opened@1', { room: 'hall' }));
    await pc.post('publish', event('studio', 'music.on@1', { room: 'hall', loud: true }));
    const got = (await den.post('pull', { endpoint: 'den', binding: e.den.binding })).events;
    assert.deepEqual(got.map(x => x.type), ['door.opened@1'], 'the unnamed service is not heard, as the page says');
    assert.deepEqual(Registry.routes(a.state.registry).map(r => r.from + ':' + r.type), ['hall:door.opened@1']);
    await a.check(); let list = Registry.activity(a.state.history, a.state.registry, Date.now()).events;
    assert.deepEqual(Object.fromEntries(list.map(x => [x.from, x.state])), { hall: 'waiting', studio: 'unheard' });
    await den.post('ack', { endpoint: 'den', binding: e.den.binding, event: got[0].id });
    await a.check(); list = Registry.activity(a.state.history, a.state.registry, Date.now()).events;
    assert.equal(list.find(x => x.from === 'hall').state, 'received');
  });

  await t.test('an agent proposes; only the matching code applies it; the service agrees with the plan', async () => {
    const value = JSON.stringify({ receiver: 'den', types: ['music.on@1'], groups: [], mode: 'immediate', publisher: 'studio' });
    const p = await agent('propose', 'put', 'subscriptions', 'studio-music', value, '--reason', 'Hear the studio');
    assert.deepEqual(p.plan.routes_added, ['studio → den · music.on@1']);
    assert.equal((await agent('status')).waiting.length, 1);
    await assert.rejects(agent('approve', p.change.uid, '--code', '0'.repeat(16)), /code does not match/);
    const shown = await agent('show', p.change.uid), done = await agent('approve', p.change.uid, '--code', shown.code);
    assert.equal(done.change.state, 'applied'); assert.equal(done.revision, 8);
    assert.deepEqual((await agent('routes')).map(r => r.from), ['hall', 'studio']);
    assert.deepEqual((await agent('set', 'activity_rows', '25')).settings.activity_rows, 25); assert.equal((await agent('settings')).settings.activity_rows, 25);
  });

  await t.test('plan and service agree, accepted or refused', async () => {
    const read = async () => (await mf.dispatchFetch(BASE + '/v1/orchestration', { headers: { authorization: 'Bearer ' + token } })).json(); let config = await read(); const wrong = []; const long = Object.fromEntries(Array.from({ length: 25 }, (_, i) => ['f' + i, 'string']));
    const raw = (method, path, body) => mf.dispatchFetch(BASE + '/v1/orchestration/' + path, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const sub1 = { receiver: 'den', types: ['door.opened@1'], groups: [], mode: 'immediate' };
    for (const [op, kind, id, value] of [
      ['put', 'types', 'Bad', { fields: {}, example: {} }], ['put', 'types', 'x@1', { fields: { password: 'string' }, example: { password: 'a' } }], ['put', 'types', 'x@1', { fields: long, example: long }],
      ['put', 'types', 'x@1', { fields: { n: 'number' }, example: { n: 1.5 } }], ['put', 'types', 'x@1', { fields: { n: 'number' }, example: {} }], ['put', 'types', 'door.opened@1', { fields: {}, example: {} }],
      ['put', 'groups', 'g@1', { types: [] }], ['put', 'groups', 'g@1', { types: ['none@1'] }], ['put', 'endpoints', 'e', { device: hall.id, publish: [], receive: [] }],
      ['put', 'endpoints', 'e', { device: hall.id, publish: ['door.opened@1'], receive: [], extra: 1 }], ['put', 'subscriptions', 's', { ...sub1, receiver: 'hall' }], ['put', 'subscriptions', 's', { ...sub1, mode: 'later' }],
      ['put', 'subscriptions', 's', { ...sub1, where: { nope: 'x' } }], ['put', 'subscriptions', 's', { ...sub1, where: { room: 3 } }], ['put', 'subscriptions', 's', { ...sub1, publisher: 'nobody' }],
      ['delete', 'types', 'door.opened@1'], ['delete', 'groups', 'evening@1'], ['delete', 'subscriptions', 'missing'],
      ['put', 'types', 'none.needed@1', { fields: {}, example: {} }], ['put', 'subscriptions', 's', { ...sub1, where: { room: 'hall' }, device: hall.id }], ['delete', 'types', 'none.needed@1'], ['put', 'types', 'none.needed@1', { fields: {}, example: {} }],
      ['put', 'endpoints', 'den', { device: den.id, publish: [], receive: ['door.opened@1'] }], ['delete', 'endpoints', 'den'],
    ]) {
      const p = Registry.plan({ op, kind, id, value }, config), before = config, subs = Object.keys(before.subscriptions);
      const r = await raw(op === 'put' ? 'PUT' : 'DELETE', kind + '/' + id, { revision: before.revision, ...(op === 'put' ? { value } : {}) });
      const label = `${op} ${kind}/${id} ${JSON.stringify(value)?.slice(0, 90)}`;
      if (p.ok !== r.ok) wrong.push(label + ' plan ' + JSON.stringify(p.errors) + ' service ' + r.status + ' ' + await r.text());
      config = await read(); const gone = subs.filter(s => !config.subscriptions[s]).map(s => 'subscriptions/' + s).sort(), expected = p.removes.slice().sort().concat(op === 'delete' && kind === 'subscriptions' && p.ok && !p.noop ? [kind + '/' + id] : []);
      if (String(gone) !== String(expected)) wrong.push(label + ' removed ' + gone + ', expected ' + expected);
      if (p.ok && p.noop !== (config.revision === before.revision)) wrong.push(label + ' revision ' + config.revision + ', noop ' + p.noop);
    }
    assert.deepEqual(wrong, []);
  });

  await t.test('the phone card reads the same records, can decline, and cannot apply', async () => {
    const p = await agent('propose', 'put', 'types', 'lamp.on@1', '{"fields":{},"example":{}}');
    const phone = PhoneHost.create({ act: q => proxy.act(q) });
    const row = (await phone.rows('registry_changes')).find(r => r.uid === p.change.uid);
    assert.equal(row.state, 'waiting'); assert.equal(phone.write, undefined); assert.ok((await phone.rows('registry_checks')).length);
    await phone.decline(row, new Date().toISOString());
    const shown = (await agent('changes')).changes.find(c => c.uid === p.change.uid); assert.equal(shown.state, 'declined');
    await assert.rejects(agent('approve', p.change.uid, '--code', p.code), /not waiting|does not match/);
  });

  await t.test('another account and an ended session see nothing', async () => {
    const other = 'bws_' + crypto.randomUUID();
    await db.prepare('INSERT INTO watch_sessions VALUES(?,?,?,?,?)').bind(await sha256Hex(other), 'someone-else', 'owner@example.org', Date.now(), Date.now() + 60000).run();
    const b = api({ session: () => other }); await b.check(); assert.equal(b.state.registry.revision, 0); assert.deepEqual(b.state.devices, []);
    const c = api({ session: () => 'bws_gone' }); await c.check(); assert.equal(c.state.signed_out, true); assert.equal(c.state.registry, null);
  });
});
