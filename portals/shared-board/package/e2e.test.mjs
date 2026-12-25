// End to end against the real service: the board's own code (page host and agent API) and a linked Android device,
// on the Bridgit feedback Worker run locally in Miniflare with its real migrations and production settings.
// Every write is read back somewhere else: the other person, the device, or a fresh Worker process.
// Run: BRIDGIT_CLOUD_DIR=<cloud service checkout> node --test portals/shared-board/package/e2e.test.mjs
// (that checkout needs `npm ci --prefix feedback` and feedback/src/build-info.mjs). Skipped without it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openBoard } from '../agent/board.mjs';
import { memoryStore } from './test/journal.mjs';

const CLOUD = process.env.BRIDGIT_CLOUD_DIR;
const ready = CLOUD && existsSync(join(CLOUD, 'feedback/node_modules/miniflare')) && existsSync(join(CLOUD, 'feedback/src/build-info.mjs')) && existsSync(join(CLOUD, 'feedback/src/record-journal.mjs'));
const opt = { skip: !ready && 'set BRIDGIT_CLOUD_DIR to a cloud service checkout with feedback dependencies' };
const json = p => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const t0 = Date.now(), step = s => process.env.E2E_DEBUG && console.error(((Date.now() - t0) / 1000).toFixed(1) + ' s  ' + s);
const cloud = p => import(pathToFileURL(join(CLOUD, 'feedback', p)));
const ORIGIN = 'https://bridgit.cc', CLIENT_ID = '1234-test.apps.googleusercontent.com';

test('the library accepts the package and the activity page', opt, async () => {
  const { checkDefinition, packageRequires } = await cloud('src/template-schema.mjs'), { checkPage } = await cloud('src/page-format.mjs');
  const pkg = json('applet.json'); await checkDefinition(pkg); assert.deepEqual(packageRequires(pkg), ['file_columns']);
  const { page, warnings } = checkPage(json('../agent/page.json'), { applet: 'shared-board', id: 'shared-board' }); assert.equal(page.id, 'shared-board'); assert.deepEqual(warnings, []);
});

test('one board for two people, an agent and an Android device, through the real journal', opt, async () => {
  const { Miniflare } = createRequire(join(CLOUD, 'feedback/package.json'))('miniflare');
  const { installIdFor, signingText } = await cloud('src/worker.mjs'), { applyMigrations } = await cloud('test/support/d1.mjs');
  const enc = new TextEncoder(), b64 = b => Buffer.from(b).toString('base64'), b64url = v => Buffer.from(JSON.stringify(v)).toString('base64url');
  const sha = async b => Buffer.from(await crypto.subtle.digest('SHA-256', b)).toString('hex');
  const google = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const JWKS = JSON.stringify({ keys: [{ ...(await crypto.subtle.exportKey('jwk', google.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
  const persist = mkdtempSync(join(tmpdir(), 'shared-board-'));
  const worker = () => new Miniflare({
    modules: true, scriptPath: join(CLOUD, 'feedback/src/worker.mjs'), modulesRules: [{ type: 'ESModule', include: ['**/*.mjs'] }],
    compatibilityDate: '2026-08-01', d1Databases: ['DB'], d1Persist: join(persist, 'd1'), r2Buckets: ['APPLET_ASSETS'], r2Persist: join(persist, 'r2'),
    bindings: { GOOGLE_CLIENT_ID: CLIENT_ID, WATCH_ORIGINS: ORIGIN },
    outboundService: async req => new Response(new URL(req.url).hostname === 'www.googleapis.com' ? JWKS : '{}', { headers: { 'content-type': 'application/json' } })
  });
  const cwd = process.cwd(); process.chdir(CLOUD); // workerd resolves the Worker's modules from here
  let mf = worker();
  try {
    await applyMigrations(await mf.getD1Database('DB'));
    step('migrated');
    const send = (method, path, body, headers = {}) => mf.dispatchFetch('https://fb.test' + path, { method, body, headers: { 'content-type': 'application/json', ...headers } });
    async function signIn(email) {
      const now = Math.floor(Date.now() / 1000), head = `${b64url({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b64url({ iss: 'https://accounts.google.com', aud: CLIENT_ID, email_verified: true, iat: now, exp: now + 3600, sub: 'sub-' + email, email })}`;
      const id_token = `${head}.${Buffer.from(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', google.privateKey, enc.encode(head)))).toString('base64url')}`;
      const r = await (await send('POST', '/v1/watch/session', JSON.stringify({ id_token }), { origin: ORIGIN })).json(); assert(r.session, JSON.stringify(r)); return r.session;
    }
    const open = (token, store = memoryStore()) => openBoard({ token, base: 'https://fb.test', store, fetch: (u, i) => mf.dispatchFetch(u, i) });
    const ownerToken = await signIn('owner@example.org'), agentToken = await signIn('agent@example.org');

    step('signed in');
    // the owner starts the board and invites the managing agent's own account as an editor
    const owner = await open(ownerToken); assert.equal(owner.loadError.code, 'no_board'); assert.equal((await owner.turnOn()).state, 'saved');
    assert.equal((await open(agentToken)).loadError.code, 'no_board', 'a stranger sees nothing');
    await owner.host.setMember('agent@example.org', 'editor');
    const agent = await open(agentToken); assert.equal(agent.describe().status.role, 'editor');
    const n1 = await owner.addNote({ title: 'Load-in', body: 'Truck at 4pm' }), n2 = await owner.addNote({ title: 'Doors', body: '漢'.repeat(1000) });
    assert.deepEqual([n1.state, n2.state], ['saved', 'saved'], n2.message);
    await agent.open(); const base = agent.state.byUid[n1.uid].last;
    assert.equal((await agent.editNote(n1.uid, { body: 'Truck at 3:30pm' }, { base })).state, 'saved');
    assert.equal((await agent.configure({ refresh_s: 60, board_name: 'Crew board' })).state, 'saved');
    const late = await owner.editNote(n1.uid, { body: 'Truck at 5pm' }, { base }); assert.equal(late.code, 'revision_conflict');
    assert.deepEqual([owner.state.byUid[n1.uid].body, owner.state.byUid[n1.uid].changed_by, owner.value('board_name')], ['Truck at 3:30pm', 'agent@example.org', 'Crew board']);
    assert.equal((await owner.removeNote(n2.uid)).state, 'saved'); await agent.open(); assert.equal(agent.state.notes.length, 1);
    await assert.rejects(agent.host.members(), e => e.status === 403, 'only the owner manages people');

    step('two people done');
    // a linked Android device: rows signed with its own key, as its Cloud copy sends them
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']), spki = new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey)), id = await installIdFor(spki), ip = { 'cf-connecting-ip': '203.0.113.7' };
    const device = async (method, path, body, headers = {}) => {
      const bytes = body === undefined ? new Uint8Array() : body instanceof Uint8Array ? body : enc.encode(JSON.stringify(body)), at = Date.now(), nonce = crypto.randomUUID();
      const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, enc.encode(signingText(id, method, path, at, nonce, await sha(bytes)))));
      const r = await send(method, path, bytes.length ? bytes : undefined, { ...ip, 'x-bridgit-install': id, 'x-bridgit-signature': `at=${at},nonce=${nonce},sig=${b64(sig)}`, ...headers });
      const j = await r.json(); assert(r.ok, path + ' ' + JSON.stringify(j)); return j;
    };
    const { challenge } = await (await send('POST', '/v1/install/challenge', '{}', ip)).json();
    await device('POST', '/v1/install/register', { public_key: b64(spki), attestation_chain: [], challenge, app_version: '4.0.0' });
    const { code } = await device('POST', '/v1/watch/link-code', { phone_name: 'Tablet' });
    assert.equal((await send('POST', '/v1/watch/link', JSON.stringify({ code }), { origin: ORIGIN, authorization: 'Bearer ' + ownerToken })).status, 201);
    const scope = (await device('GET', '/v1/records/scopes')).scopes[0]; assert.equal(scope.scope_id, owner.describe().status.scope);
    assert.equal((await device('GET', `/v1/records/${scope.scope_id}/rows?table=board_notes`)).rows.length, 2, 'the device reads the notes');
    const fileId = crypto.randomUUID(); await device('POST', `/v1/records/${scope.scope_id}/files`, new Uint8Array([0x49, 0x44, 0x33, 4]), { 'content-type': 'audio/mpeg', 'x-file-id': fileId });
    await device('POST', `/v1/records/${scope.scope_id}/changes`, { origin: crypto.randomUUID(), generation: 1, grant_rev: 1, changes: [{ op_id: crypto.randomUUID(), origin_seq: 1, table: 'board_media', row_id: 'file-' + fileId, op: 'insert', values: { name: 'voice.mp3', file: 'file:' + fileId } }] });
    await agent.open(); assert.deepEqual(agent.state.loose.map(m => [m.name, m.media_type, m.size_bytes, m.gone, m.author]), [['voice.mp3', 'audio/mpeg', 4, false, id]]);

    step('device done');
    // a 30 MB video: the same bytes for the other person; removing it deletes the bytes
    const video = new Uint8Array(30 * 1024 * 1024); for (let i = 0; i < video.length; i += 997) video[i] = i & 255;
    const up = await owner.attach(n1.uid, { name: 'walk.mp4', media_type: 'video/mp4', size: video.length, bytes: video }); assert.equal(up.state, 'saved', up.message);
    await agent.open(); const m = agent.state.byUid[n1.uid].media[0]; assert.equal(await sha((await agent.host.readFile(m.file)).bytes), await sha(video));
    assert.match((await agent.detach(m.uid)).message, /still stored/, 'an editor hides it; only the owner or uploader deletes it');
    await owner.host.deleteFile(m.file); await assert.rejects(agent.host.readFile(m.file), e => e.status === 404);

    step('30 MB file done');
    // a fresh Worker process on the same storage, and a new session of the owner
    await mf.dispose(); mf = worker();
    const fresh = await open(ownerToken);
    assert.deepEqual(fresh.state.notes.map(n => [n.title, n.body]), [['Load-in', 'Truck at 3:30pm']]); assert.equal(fresh.value('refresh_s'), 60);
    assert.deepEqual(fresh.state.history.map(h => h.op), ['remove', 'attach', 'attach', 'remove', 'configure', 'edit', 'add', 'add']);
    assert.equal((await fresh.restoreNote(n2.uid)).state, 'saved');
    await fresh.host.deleteBoard(); assert.equal((await open(ownerToken)).loadError.code, 'no_board');
  } finally { process.chdir(cwd); await mf.dispose(); rmSync(persist, { recursive: true, force: true }); }
});
