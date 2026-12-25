// Rules, orchestration and package checks. No network. Run: node --test portals/event-registry/package/flow.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const Registry = globalThis.Registry = require('./src/registry.js'), Flow = globalThis.Flow = require('./src/flow.js'), Applet = require('./src/applet.js');
const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url)));

const config = () => ({ revision: 5,
  types: { 'door.opened@1': { fields: { room: 'string' }, example: { room: 'hall' } }, 'music.on@1': { fields: { room: 'string' }, example: { room: 'den' } }, 'old@1': null },
  groups: { 'evening@1': { types: ['door.opened@1', 'music.on@1'] } },
  endpoints: { hall: { device: 'A', publish: ['door.opened@1'], receive: [], binding: 'b1' }, den: { device: 'B', publish: [], receive: ['door.opened@1'], binding: 'b2' } },
  subscriptions: { greet: { receiver: 'den', types: ['door.opened@1'], groups: [], mode: 'immediate', resolved: ['door.opened@1'], binding: 'b3' } } });
const put = (kind, id, value) => ({ op: 'put', kind, id, value }), del = (kind, id) => ({ op: 'delete', kind, id });

// A host in memory with the service's revision rule.
function memory(start = config()) {
  const h = { config: start, tables: { registry_changes: new Map(), registry_checks: new Map(), registry_settings: new Map() }, writes: 0, before: null, shared: true, after: null };
  const down = () => { if (!h.shared) throw new Error('Shared mode is off'); };
  Object.assign(h, {
    readRegistry: async () => { if (h.readFail) throw h.readFail; return structuredClone(h.config); }, readHistory: async () => [], readDevices: async () => [{ id: 'A', name: 'Hall phone' }, { id: 'B', name: 'Den tablet' }],
    write: async (op, kind, id, revision, value) => {
      h.before?.(); h.writes++;
      if (h.writeFail) throw h.writeFail;
      if (revision !== h.config.revision) throw Object.assign(new Error('stale revision'), { status: 409, code: 'stale_revision' });
      if (op === 'put') h.config[kind][id] = { ...value, binding: 'n' + h.writes, ...(kind === 'subscriptions' ? { resolved: value.types } : {}) }; else delete h.config[kind][id];
      h.config.revision++; h.after?.();
    },
    rows: async t => { down(); return [...h.tables[t].values()].map(r => ({ ...r })); },
    insert: async (t, r) => { down(); if (!h.tables[t].has(r.uid)) h.tables[t].set(r.uid, { ...r, revision: 1, created_by: 'web:owner' }); return { ...h.tables[t].get(r.uid) }; },
    update: async (t, uid, set, rev) => { down(); const r = h.tables[t].get(uid); if (rev != null && rev !== r.revision) throw Object.assign(new Error('changed'), { status: 409, code: 'revision_conflict' }); Object.assign(r, set); r.revision++; return { ...r }; }
  });
  return h;
}
const mute = () => put('subscriptions', 'greet', { receiver: 'den', types: ['door.opened@1'], groups: [], mode: 'scheduled' });

test('routes follow the service: self, unnamed services, publisher and device', () => {
  const c = config();
  assert.deepEqual(Registry.routes(c).map(r => [r.from, r.to, r.path]), [['hall', 'den', 'cloud']]);
  c.endpoints.den.publish = ['door.opened@1'];
  c.endpoints.pc = { device: 'C', softwareKey: true, publish: ['door.opened@1'], receive: [] };
  c.endpoints.hall2 = { device: 'B', publish: ['door.opened@1'], receive: [] };
  assert.deepEqual(Registry.routes(c).map(r => [r.from, r.path]), [['hall', 'cloud'], ['hall2', 'device']]);
  c.subscriptions.greet.publisher = 'pc';
  assert.deepEqual(Registry.routes(c).map(r => r.from), ['pc']);
});

test('problems name the cause and offer a fix that is itself valid', () => {
  const c = config(); assert.deepEqual(Registry.problems(c, { devices: [{ id: 'A' }, { id: 'B' }] }), []);
  c.endpoints.hall.softwareKey = true;
  let p = Registry.problems(c, {}).find(x => x.code === 'service_not_named');
  assert.equal(p.level, 'problem'); assert.equal(p.fix.value.publisher, 'hall'); assert.ok(Registry.plan(p.fix, c).ok);
  delete c.subscriptions.greet; delete c.endpoints.hall.softwareKey;
  c.endpoints.den.flow = { id: 'f', sha256: 'a'.repeat(64), starts: ['door.opened@1'], firstAt: 0, intervalMs: 900000 };
  p = Registry.problems(c, {}).find(x => x.code === 'flow_never_starts');
  assert.deepEqual(Registry.plan(p.fix, c).routes_added, ['hall → den · door.opened@1']);
  assert.ok(Registry.problems(c, { devices: [{ id: 'A' }] }).some(x => x.code === 'device_unlinked' && x.id === 'den'));
  assert.ok(!Registry.problems(c, { devices: null }).some(x => x.code === 'device_unlinked'), 'an unread device list proves nothing');
});

test('a plan states side effects; versions are immutable and in-use items stay', () => {
  const c = config();
  const gone = Registry.plan(del('endpoints', 'hall'), c);
  assert.deepEqual([gone.ok, gone.routes_removed], [true, ['hall → den · door.opened@1']]);
  assert.deepEqual(Registry.plan(del('endpoints', 'den'), c).removes, ['subscriptions/greet']);
  assert.match(Registry.plan(del('types', 'door.opened@1'), c).errors[0].message, /still used by groups\/evening@1, .*subscriptions\/greet/);
  assert.match(Registry.plan(put('types', 'door.opened@1', { fields: {}, example: {} }), c).errors[0].message, /Register door\.opened@2/);
  assert.match(Registry.plan(put('types', 'old@1', { fields: {}, example: {} }), c).errors[0].message, /old@2/);
  assert.equal(Registry.plan(put('subscriptions', 'greet', { mode: 'immediate', groups: [], types: ['door.opened@1'], receiver: 'den' }), c).noop, true);
  assert.match(Registry.plan(put('types', 'x@1', { fields: { api_key: 'string' }, example: { api_key: 'x' } }), c).errors[0].message, /looks like a secret/);
  assert.equal(Registry.plan(del('types', 'constructor'), c).noop, true);
});

test('activity: received only when every possible receiver stored it; quiet only with a full window', () => {
  const now = 1e12, h = (action, subject, more = {}) => ({ at: now - 1000, action, subject, type: null, origin: null, ...more });
  const ev = { type: 'door.opened@1', origin: '{"endpoint":"hall","device":"A"}', expires: now + 1000 };
  const a = Registry.activity([h('stored', 'e1', ev), h('published', 'e1', ev), h('published', 'e2', ev), h('published', 'e3', { ...ev, expires: now - 1 }), h('published', 'e4'), h('PUT', 'types/x@1')], config(), now);
  assert.deepEqual(Object.fromEntries(a.events.map(e => [e.id, e.state])), { e1: 'received', e2: 'waiting', e3: 'expired', e4: 'expired' });
  assert.deepEqual(a.changes.map(c => c.item), ['types/x@1']);
  assert.equal(Registry.seen([h('published', 'e4')], 72, now).complete, false);
  assert.equal(Registry.seen(Array(100).fill(h('PUT', 'x')), 72, now).complete, false);
  assert.equal(Registry.seen([h('published', 'e1', ev)], 72, now).complete, true);
});

test('every declared step has code, in the declared order, and the packaged definition is what runs', async () => {
  const api = Applet.create(memory()); await api.check('test');
  assert.deepEqual(api.state.traces.check.steps.map(s => [s.id, s.state]), Flow.def('check').steps.map(s => [s.id, 'done']));
  const r = await api.propose(mute()); await api.approve(r.change.uid, r.seen);
  assert.deepEqual(api.state.traces.change.steps.map(s => [s.id, s.state]), Flow.def('change').steps.filter(s => !['validate', 'propose'].includes(s.id)).map(s => [s.id, 'done']));
  const packed = JSON.parse(pkg.assets['orchestration.json'].text);
  assert.deepEqual([packed.flows, packed.topology], [Flow.DEFS, Flow.TOPOLOGY]);
  const ids = Flow.TOPOLOGY.nodes.map(n => n.id); Flow.TOPOLOGY.links.forEach(l => assert.ok(ids.includes(l.from) && ids.includes(l.to)));
});

test('propose, approve, apply and read back; the record says so', async () => {
  const h = memory(), api = Applet.create(h); await api.check();
  const r = await api.propose({ ...mute(), reason: 'Quieter' });
  assert.equal(h.writes, 0, 'proposing changes nothing');
  const done = await api.approve(r.change.uid, r.seen);
  assert.deepEqual([done.state, done.result_revision, h.config.subscriptions.greet.mode, h.writes], ['applied', 6, 'scheduled', 1]);
  assert.equal(h.tables.registry_changes.get(r.change.uid).state, 'applied');
  await assert.rejects(api.approve(r.change.uid, r.seen), /not waiting/); assert.equal(h.writes, 1);
});

test('removing something already gone', async () => {
  const h = memory(), api = Applet.create(h); await api.check();
  await assert.rejects(api.propose(del('subscriptions', 'typo')), /There is no subscription typo/); assert.equal(h.tables.registry_changes.size, 0);
  const r = await api.propose(del('subscriptions', 'greet')); delete h.config.subscriptions.greet; h.config.revision++;
  assert.equal((await api.approve(r.change.uid, r.seen)).state, 'applied'); assert.equal(h.writes, 0, 'someone else removed it first');
});

test('an approval covers only what was shown', async () => {
  const h = memory(), api = Applet.create(h); await api.check();
  const r = await api.propose(put('endpoints', 'den', { device: 'B', publish: [], receive: ['music.on@1'] }));
  await assert.rejects(api.approve(r.change.uid, 'something else'), { code: 'look_again' });
  // The stored proposal is edited after it was shown.
  const row = h.tables.registry_changes.get(r.change.uid); row.value = { device: 'A', publish: [], receive: ['music.on@1'] }; row.revision++;
  await assert.rejects(api.approve(r.change.uid, r.seen), { code: 'look_again' });
  assert.equal(h.writes, 0);
  // The registry moves so that the effect grows.
  const h2 = memory(), b = Applet.create(h2); await b.check();
  const q = await b.propose(del('endpoints', 'hall'));
  h2.config.endpoints.den2 = { device: 'B', publish: [], receive: ['door.opened@1'] }; h2.config.subscriptions.more = { receiver: 'den2', types: ['door.opened@1'], groups: [], mode: 'immediate', resolved: ['door.opened@1'] }; h2.config.revision++;
  await assert.rejects(b.approve(q.change.uid, q.seen), { code: 'look_again' });
  assert.equal(h2.writes, 0); assert.equal(b.state.changes[0].state, 'waiting');
  await b.approve(q.change.uid, b.seen(q.change.uid)); assert.equal(h2.config.endpoints.hall, undefined);
});

test('a race is never forced, a lost answer is read back, an unread one settles later', async () => {
  let h = memory(), api = Applet.create(h); await api.check();
  let r = await api.propose(mute()); h.before = () => { h.config.revision++; h.before = null; };
  await assert.rejects(api.approve(r.change.uid, r.seen), { code: 'look_again' });
  assert.equal(h.config.subscriptions.greet.mode, 'immediate'); assert.equal(api.state.changes[0].state, 'waiting');
  // The write lands but the answer is lost.
  h.after = () => { h.after = null; throw new Error('connection lost'); };
  assert.equal((await api.approve(r.change.uid, api.seen(r.change.uid))).state, 'applied');
  // The write lands, and reading back fails too.
  r = await api.propose(put('subscriptions', 'greet', { ...mute().value, mode: 'immediate' }));
  h.after = () => { h.readFail = new Error('offline'); };
  await assert.rejects(api.approve(r.change.uid, r.seen), { code: 'unconfirmed' });
  assert.equal(api.state.changes.find(c => c.uid === r.change.uid).state, 'unconfirmed');
  h.readFail = null; h.after = null; await api.check();
  assert.equal(api.state.changes.find(c => c.uid === r.change.uid).state, 'applied'); assert.equal(h.writes, 3);
});

test('without shared mode the registry still works, and the page says what is not saved', async () => {
  const h = memory(); h.shared = false; const api = Applet.create(h); await api.check();
  assert.equal(api.state.registry.revision, 5); assert.equal(api.state.shared.ok, false); assert.equal(api.state.traces.check.state, 'done');
  const r = await api.propose(mute()); assert.equal(r.change.local, true);
  await api.approve(r.change.uid, r.seen); assert.equal(h.config.subscriptions.greet.mode, 'scheduled');
  await assert.rejects(api.set('refresh_seconds', 30), /Shared mode is off/); assert.equal(api.state.settings.refresh_seconds, 60);
});

test('a failed refresh keeps the old result; signing out removes it', async () => {
  const h = memory(), api = Applet.create(h); await api.check();
  h.readFail = new Error('offline'); await api.check(); assert.equal(api.state.old, true); assert.ok(api.state.registry);
  h.readFail = Object.assign(new Error('signed out'), { status: 401 }); await api.check();
  assert.deepEqual([api.state.signed_out, api.state.registry, api.state.changes.length, api.state.history], [true, null, 0, null]);
});

test('settings follow config_schema; a check is saved only when something changed', async () => {
  const h = memory(), api = Applet.create(h); await api.check(); await api.check();
  assert.equal(h.tables.registry_checks.size, 1);
  await assert.rejects(api.set('activity_rows', 500), { code: 'invalid_setting' }); await assert.rejects(api.set('constructor', 1), /no setting/);
  await api.set('activity_rows', 20); await api.set('activity_rows', 30);
  const again = Applet.create(h); await again.check(); assert.equal(again.state.settings.activity_rows, 30);
  h.config.revision++; await api.check(); assert.equal(h.tables.registry_checks.size, 2);
  assert.deepEqual(pkg.defaults, Applet.defaults());
});

test('the built files are current', () => { execFileSync(process.execPath, [fileURLToPath(new URL('build.mjs', import.meta.url)), '--check'], { stdio: 'pipe' }); });
