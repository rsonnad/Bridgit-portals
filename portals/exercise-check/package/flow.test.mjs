// Checks the built package: the measuring engine on synthetic bodies, the verdict rules, and the whole check flow
// against a simulated phone (tables, body tracking, judge, portal) on a virtual clock. Run: node --test flow.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url), 'utf8'));
const html = pkg.assets['card.html'].text;
const [engine, page] = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const tables = Object.fromEntries(pkg.processing.tables.map(t => [t.id, t]));
const plain = v => JSON.parse(JSON.stringify(v));

// The phone fills {"$input": "x"} and writes the data between the two markers, with "<" escaped.
function fill(script, config = {}) {
  const values = { ...pkg.defaults, ...config };
  const walk = v => Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? ('$input' in v ? values[v.$input] : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))) : v;
  return script.replace(/\/\*RECIPE\*\/\{\}\/\*END RECIPE\*\//, () => JSON.stringify(walk(pkg.ui.card.data)).replace(/</g, '\\u003c'));
}
// Runs scripts as one function: a vm's global variables are slow to read. The result reads any of their variables by name.
function run(context, ...scripts) {
  const peek = vm.runInContext(`(function(){${scripts.join('\n;\n')}\n;return n=>eval(n)})()`, context);
  return new Proxy({}, { get: (_, name) => typeof name === 'string' && name !== 'then' ? peek(name) : undefined });
}
const engineOnly = () => run(vm.createContext({ console }), fill(engine));

// ---- a synthetic body: 33 points as fractions of a 480x640 picture, torso 160 px
function body(o = {}) {
  const p = new Array(99).fill(0).map((_, i) => i % 3 === 2 ? 0.95 : 0.5);
  const put = (k, x, y, v = 0.95) => { p[k * 3] = x / 480; p[k * 3 + 1] = y / 640; p[k * 3 + 2] = v; };
  if (o.plank) { // shoulders and hips level; o.low px lowers the body while the hands stay put, which bends the elbows
    const low = o.low ?? 0, out = Math.sqrt(3600 - ((120 - low) / 2) ** 2);
    put(0, 60, 300 + low); put(11, 120, 300 + low); put(12, 120, 300 + low); put(23, 280, 306 + low * 0.8); put(24, 280, 312 + low * 0.8);
    for (const [e, w] of [[13, 15], [14, 16]]) { put(e, 120 + out, 360 + low / 2); put(w, 120, 420); }
    put(25, 350, 312 + low / 2); put(26, 350, 316 + low / 2); put(27, 420, 318); put(28, 420, 322); return p;
  }
  const drop = o.drop ?? 0, spread = o.spread ?? 40, arm = o.arm ?? 0, lift = o.lift ?? 0; // px
  put(0, 240, 110 + drop); put(11, 205, 160 + drop); put(12, 275, 160 + drop); put(23, 220, 320 + drop); put(24, 260, 320 + drop);
  for (const [e, w, s] of [[13, 15, -1], [14, 16, 1]]) { put(e, 240 + s * 60, 220 + drop - arm / 2); put(w, 240 + s * 65, 280 + drop - arm); }
  const out = drop * 0.75; // knees go sideways as the hips come down
  put(25, 220 - out, 410 + drop / 2); put(26, 260 + out, 410 + drop / 2 - lift);
  put(27, 240 - spread / 2, 500); put(28, 240 + spread / 2, 500 - lift); return p;
}
const wave = (t, period) => (1 - Math.cos(2 * Math.PI * t / period)) / 2; // 0..1..0
const poses = {
  stand: () => body(),
  squat: t => body({ drop: 80 * wave(t, 2500) }),
  shallow: t => body({ drop: 42 * wave(t, 2500) }),
  jacks: t => { const u = wave(t, 1000); return body({ spread: 40 + 160 * u, arm: 200 * u }); },
  balance: () => body({ lift: 80 }),
  plank: () => body({ plank: true }),
  pushup: t => body({ plank: true, low: 60 * wave(t, 2000) }),
  slowPushup: t => body({ plank: true, low: 60 * wave(t, 4000) }),
  shakyPlank: t => body({ plank: true, low: 5 + 5 * Math.sin(t / 90) }),
  hidden: () => body().map((v, i) => i % 3 === 2 ? 0.1 : v),
};
const clip = (fn, ms, every = 60) => Array.from({ length: Math.floor(ms / every) + 1 }, (_, i) => ({ i, t: i * every, p: fn(i * every) }));

test('counts squats, push-ups and jacks, and times holds', () => {
  const e = engineOnly(), one = (fn, ms) => e.analyse(clip(fn, ms), 0, ms), sum = (an, m, k) => an.segs.filter(g => g.m === m).reduce((s, g) => s + g[k], 0);
  assert.equal(sum(one(poses.squat, 20000), 'squat', 'reps'), 8);
  assert.equal(sum(one(poses.pushup, 20000), 'pushup', 'reps'), 10);
  assert.equal(sum(one(poses.slowPushup, 20000), 'pushup', 'reps'), 5, 'slow push-ups are not a plank');
  assert.equal(sum(one(poses.shakyPlank, 20000), 'plank', 's'), 20, 'a shaky plank is not push-ups');
  assert.equal(sum(one(poses.jacks, 20000), 'jacks', 'reps'), 20);
  assert.equal(sum(one(poses.plank, 20000), 'plank', 's'), 20);
  assert.equal(sum(one(poses.balance, 20000), 'balance', 's'), 20);
  assert.equal(sum(one(poses.stand, 20000), 'rest', 's'), 20);
});

test('verdicts: met, partly met, nothing seen, too little in view, and depth', () => {
  const e = engineOnly(), v = (fn, goals, ms = 20000) => e.verify(e.analyse(clip(fn, ms), 0, ms), goals, 60);
  assert.equal(v(poses.squat, [{ move: 'squat', reps: 8 }]).verdict, 'verified');
  const part = v(poses.squat, [{ move: 'squat', reps: 12 }]);
  assert.equal(part.verdict, 'partial'); assert.equal(part.goals[0].got, 8); assert.equal(part.goals[0].from_s, 0);
  assert.equal(v(poses.squat, [{ move: 'squat', reps: 8 }, { move: 'plank', seconds: 10 }]).verdict, 'partial');
  assert.equal(v(poses.stand, [{ move: 'squat', reps: 8 }]).verdict, 'not_verified');
  assert.equal(v(poses.hidden, [{ move: 'squat', reps: 8 }]).verdict, 'unclear', 'not seeing you is never a no');
  assert.equal(v(poses.squat, [{ move: 'squat', reps: 8, depth_deg: 40 }]).verdict, 'partial', 'enough reps, not deep enough');
  assert.equal(v(poses.jacks, []).verdict, 'verified'); assert.equal(v(poses.stand, []).verdict, 'not_verified');
});

test('settings: newest row wins, bad values are named and not used, bad routines are never checked', () => {
  const e = engineOnly();
  const s = plain(e.settingsFrom([{ id: 'a', kind: 'settings', seconds: 30 }, { id: 'b', kind: 'settings', seconds: 500, weight_kg: 82, judge: false },
    { id: 'r1', kind: 'routine', name: 'Good', active: true, seconds: 30, goals: [{ move: 'squat', reps: 10 }] },
    { id: 'r2', kind: 'routine', name: 'Bad', active: true, goals: [{ move: 'plank', reps: 3 }, { move: 'cartwheel', reps: 1 }] }]));
  assert.equal(s.cfg.seconds, 45); assert.equal(s.cfg.weight_kg, 82); assert.equal(s.cfg.judge, false); assert.equal(s.problems.length, 1);
  assert.equal(s.active.id, 'r1', 'a newer routine with problems is skipped'); assert.equal(s.routines[1].problems.length, 2);
  for (const goals of [null, [], 'x', [{ move: 'squat', reps: 0 }], [{ move: 'squat', reps: 2.5 }], [{ move: 'plank', seconds: 20, depth_deg: 90 }], [null], [{ move: 'constructor', reps: 1 }]])
    assert.ok(e.goalsFrom(goals).problems.length, JSON.stringify(goals));
});

// ---- the simulated phone ----
const settle = async () => { for (let k = 0; k < 60; k++) await null; };
class Clock {
  constructor() { this.now = 0; this.q = []; this.id = 0; }
  at(ms, fn) { this.q.push({ t: this.now + Math.max(0, ms), id: ++this.id, fn }); return this.id; }
  async until(done, max = 200000) {
    for (let i = 0; i < 60000 && this.now < max; i++) {
      await settle(); // every reply already on its way arrives before time moves on
      if (done()) return true;
      this.q.sort((a, b) => a.t - b.t || a.id - b.id); const n = this.q.shift(); if (!n) break;
      this.now = Math.max(this.now, n.t); n.fn();
    }
    await settle();
    return done();
  }
}
const TYPES = { text: v => typeof v === 'string' && v.length <= 1024, integer: Number.isInteger, boolean: v => typeof v === 'boolean', time: v => typeof v === 'string' && !Number.isNaN(Date.parse(v)), json: v => v && typeof v === 'object' };
function phone(clock, opt = {}) {
  const db = { workouts: [], checks: [], settings: [], ...(opt.rows || {}) }, calls = [], records = []; let n = 0, session = null;
  const bad = (status, error, message) => ({ ok: false, status, body: { error, message: message || error } }), ok = b => ({ ok: true, status: 200, body: plain(b) });
  function checked(table, row) { // the phone's own rules: declared columns, types, 4096 bytes a row
    for (const [k, v] of Object.entries(row)) { const c = tables[table].columns[k]; assert.ok(c, `${table}.${k} is declared`); if (v != null) assert.ok(c.type === 'choice' ? c.options.includes(v) : TYPES[c.type](v), `${table}.${k} takes ${JSON.stringify(v)}`); }
    assert.ok(Buffer.byteLength(JSON.stringify(row)) <= 4096, `${table} row is ${Buffer.byteLength(JSON.stringify(row))} bytes`);
  }
  const act = async raw => {
    const r = plain(raw); calls.push(r); await null;
    const over = opt.act?.(r, clock); if (over) return over;
    const t = r.path.match(/^\/v1\/applet\/tables\/(\w+)\/rows(?:\/(\w+))?$/);
    if (t) {
      const [, name, id] = t, rows = db[name], row = rows.find(x => x.id === id);
      if (r.method === 'GET') { const from = r.query.since ? rows.findIndex(x => x.id === r.query.since) + 1 : 0, items = rows.slice(from, from + 3); return ok({ items, next: from + 3 < rows.length ? items.at(-1).id : null }); }
      if (r.method === 'POST') { checked(name, r.body.row); const x = { id: 'row' + ++n, at: Date.now(), by: { type: 'card' }, ...r.body.row }; rows.push(x); return ok(x); }
      if (!row) return bad(404, 'row_not_found');
      if (r.method === 'DELETE') { rows.splice(rows.indexOf(row), 1); return ok({ deleted: id }); }
      Object.assign(row, r.body.set); const { id: _i, at: _a, by: _b, ...cols } = row; checked(name, cols); return ok(row);
    }
    if (r.path === '/v1/camera/pose/start') { if (opt.start) return opt.start; session = { id: 'pose' + ++n, t0: clock.now, max: r.body.seconds * 1000, end: null }; return ok({ session_id: session.id, state: 'starting', camera: r.body.camera, mirror: true }); }
    if (r.path.startsWith('/v1/camera/pose/')) {
      if (r.path.endsWith('/stop')) { session.end ??= clock.now; return ok({}); }
      if (r.path.endsWith('/picture')) return bad(404, 'not_found');
      const last = Math.min(session.max, (session.end ?? clock.now) - session.t0), since = r.query.since ?? 0, frames = [];
      for (let i = since; i * 60 <= last && frames.length < (r.query.limit || 40); i++) frames.push({ i, t: i * 60, p: opt.pose(i * 60) });
      await new Promise(z => clock.at(session.end == null ? 200 : 1, z));
      return ok({ session_id: session.id, state: session.end != null ? 'stopped' : last >= session.max ? 'done' : 'running', width_px: 480, height_px: 640, elapsed_ms: last, frames, next: since + frames.length, fps: 16.7, frames_total: since + frames.length });
    }
    if (r.path === '/v1/judgment') return ok({ model: 'jev', cost_usd: 0.00002, answers: { difficulty: { choice: 'moderate', confidence: 0.8 }, focus: { choice: 'strength', confidence: 0.9 }, effort: { choice: 'all_out', confidence: 0.7 }, consistency: { noul: 0.9 }, beginner_friendly: { noul: 0.4 } } });
    if (r.path === '/v1/applet/portal/record') { records.push(r.body); const x = { id: 'w' + ++n, result: r.body }; db.workouts.push(x); return ok({ portal: opt.portal || 'off', row_id: x.id }); }
    if (r.path === '/v1/speaker/say') return ok({}); if (r.path === '/v1/capabilities') return bad(403, 'capability_disabled');
    throw Error('unexpected call ' + r.method + ' ' + r.path);
  };
  return { act, db, calls, records, camera: () => session && session.end == null };
}
function open(opt = {}) {
  const clock = new Clock(), ph = phone(clock, opt), nodes = new Map(), state = [];
  const ctx2d = new Proxy({}, { get: (_, k) => k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => {}, set: () => true });
  const node = id => { if (!nodes.has(id)) nodes.set(id, { id, style: { setProperty() {} }, dataset: {}, children: [], value: '', hidden: false, textContent: '', innerHTML: '', getContext: () => ctx2d, getBoundingClientRect: () => ({ width: 300, height: 400 }), contains: () => false, scrollIntoView() {}, setAttribute() {}, blur() {} }); return nodes.get(id); };
  const document = { hidden: false, activeElement: null, getElementById: node };
  let agentCall; const context = vm.createContext({ console, document, performance: { now: () => clock.now }, setTimeout: (f, ms) => clock.at(ms, f), setInterval: () => 0, requestAnimationFrame: f => clock.at(200, () => f(clock.now)), Image: class {},
    window: { devicePixelRatio: 1, scrollTo() {}, Bridgit: { act: ph.act, portal: { available: true, setState: s => state.push(plain(s)), expose() {}, on(_, f) { agentCall = f; } } } } });
  const c = run(context, fill(engine, opt.config), page);
  return { c, clock, agentCall: (...a) => agentCall(...a), node, state, ...ph, ready: () => clock.until(() => c.loaded !== 'loading'), row: () => ph.db.checks.at(-1), finished: () => clock.until(() => c.phase === 'done' && ['ok', 'fail'].includes(c.run?.log.find(l => l.id === 'share')?.s) && !Object.keys(c.run.pending).length) };
}
const routineRow = (goals, more) => ({ id: 'rt1', at: 1, kind: 'routine', name: 'Morning', seconds: 20, active: true, goals, ...more });
const logOf = row => Object.fromEntries(row.steps.map(s => [s.id, s.s]));

test('a whole check: requested by an agent, tracked, verified, saved before the judge, then shared', async () => {
  const a = open({ pose: t => t < 5000 ? poses.stand() : poses.squat(t), portal: 'on', rows: { settings: [routineRow([{ move: 'squat', reps: 6 }])], checks: [{ id: 'ask1', at: 1, by: { type: 'agent' }, state: 'requested', routine: 'rt1', note: 'Before lunch? <img src=x onerror=alert(1)>' }] } });
  await a.ready();
  assert.match(a.node('ask').innerHTML, /Before lunch\? &lt;img/); assert.equal(a.calls.some(c => c.path.includes('/camera/')), false, 'a request never opens the camera');
  a.node('start').onclick(); assert.ok(await a.finished());
  const row = a.db.checks[0]; assert.equal(a.db.checks.length, 1, 'the request itself became the check');
  assert.equal(row.state, 'done'); assert.equal(row.verdict, 'verified'); assert.equal(row.routine_name, 'Morning');
  assert.deepEqual(row.steps.map(s => s.id), pkg.ui.card.data.steps.map(s => s.id), 'the log follows the declared flow'); assert.ok(row.steps.every(s => s.s === 'ok'), JSON.stringify(row.steps.filter(s => s.s !== 'ok')));
  assert.ok(row.evidence.goals[0].got >= 6 && row.evidence.seen_pct >= 90); assert.equal(row.evidence.judge.focus, 'strength'); assert.equal(row.workout, a.db.workouts[0].id);
  const saved = a.calls.findIndex(c => c.method === 'PATCH' && c.body.set.verdict), asked = a.calls.findIndex(c => c.path === '/v1/judgment'); assert.ok(saved > 0 && saved < asked);
  assert.doesNotMatch(JSON.stringify([a.calls[asked].body, a.records, a.db]), /data_base64|jpeg|"p":/, 'no picture or body point leaves memory');
  assert.equal(a.camera(), false); assert.equal(a.state.at(-1).verdict, 'verified'); assert.equal(plain(a.agentCall('get_state')).settings.seconds, 45); assert.throws(() => a.agentCall('start'));
});

test('the portal record keeps to the phone’s rules: words and numbers, at most 16 metrics and 8 answers', async () => {
  const a = open({ pose: t => t < 5000 ? poses.stand() : poses.jacks(t), config: { seconds: 20 } }); await a.ready(); a.node('start').onclick(); assert.ok(await a.finished());
  const r = a.records[0]; assert.match(r.label, /^[a-z0-9_-]{1,40}$/); assert.ok(Object.keys(r.metrics).length <= 16 && Object.values(r.metrics).every(Number.isFinite)); assert.ok(Object.keys(r.answers).length <= 8);
  for (const i of r.items) { assert.match(i.label, /^[a-z0-9_-]{1,40}$/); assert.ok(Number.isInteger(i.count) && Number.isInteger(i.seconds)); } assert.equal(r.answers.verdict.value, 'verified');
});

test('the judge failing or being off changes nothing about the verdict', async () => {
  const pose = t => t < 5000 ? poses.stand() : poses.squat(t), rows = () => ({ settings: [routineRow([{ move: 'squat', reps: 6 }])] });
  const down = open({ pose, rows: rows(), act: r => r.path === '/v1/judgment' && { ok: false, status: 502, body: { error: 'upstream_failed', message: 'Down' } } }); await down.ready(); down.node('start').onclick(); assert.ok(await down.finished());
  assert.equal(down.row().verdict, 'verified'); assert.equal(logOf(down.row()).judge, 'fail'); assert.equal(logOf(down.row()).share, 'ok');
  const silent = open({ pose, rows: rows(), act: r => r.path === '/v1/judgment' && new Promise(() => {}) }); await silent.ready(); silent.node('start').onclick(); assert.ok(await silent.finished(), 'gives up on a silent judge'); assert.equal(silent.row().verdict, 'verified');
  const off = open({ pose, rows: { settings: [...rows().settings, { id: 's1', at: 2, kind: 'settings', judge: false }] } }); await off.ready(); off.node('start').onclick(); assert.ok(await off.finished());
  assert.equal(logOf(off.row()).judge, 'skip'); assert.equal(off.calls.some(c => c.path === '/v1/judgment'), false);
});

test('camera refused: nothing is claimed, and a self-log is never verified', async () => {
  const a = open({ start: { ok: false, status: 409, body: { error: 'viewfinder_required', message: 'x' } }, rows: { settings: [routineRow([{ move: 'squat', reps: 6 }])] } }); await a.ready(); a.node('start').onclick();
  assert.ok(await a.clock.until(() => a.row()?.state === 'failed')); assert.equal(a.row().verdict, undefined); assert.equal(logOf(a.row()).camera, 'fail'); assert.equal(a.node('self').hidden, false);
  a.node('self').onclick(); assert.ok(await a.clock.until(() => a.row().state === 'done')); assert.equal(a.row().verdict, 'self_reported'); assert.equal(a.row().evidence.source, 'self'); assert.equal(a.row().evidence.goals[0].ok, false);
  assert.equal(a.db.checks.length, 1); assert.equal(a.records.length, 0, 'a self-log is not sent as a workout'); assert.equal(a.calls.some(c => c.path === '/v1/judgment'), false);
});

test('losing the phone mid-set: bounded retries, one stop, a failed check, and a second try works', async () => {
  let lost = false; const a = open({ pose: t => t < 5000 ? poses.stand() : poses.squat(t), config: { seconds: 20 }, act: r => { if (lost && r.method === 'GET' && r.path.startsWith('/v1/camera/pose/')) throw Error('offline'); } });
  await a.ready(); a.node('start').onclick(); assert.ok(await a.clock.until(() => a.c.phase === 'go')); lost = true; const before = a.calls.length;
  assert.ok(await a.clock.until(() => a.row().state === 'failed')); assert.equal(a.calls.slice(before).filter(c => c.method === 'GET' && c.path.startsWith('/v1/camera/pose/')).length, 5); assert.equal(a.calls.filter(c => c.path.endsWith('/stop')).length, 1);
  assert.equal(a.node('err').textContent, 'The phone stopped answering.'); assert.equal(a.calls.some(c => c.path === '/v1/judgment'), false); assert.equal(a.node('start').disabled, false);
  lost = false; a.node('start').onclick(); assert.ok(await a.finished()); assert.equal(a.db.checks.length, 2); assert.equal(a.row().state, 'done');
});

test('Stop before the set cancels; never in view ends the check without a verdict', async () => {
  const a = open({ pose: poses.hidden }); await a.ready(); a.node('start').onclick(); assert.ok(await a.clock.until(() => a.c.phase === 'frame' && a.c.F.length > 20)); a.node('stop').onclick();
  assert.ok(await a.clock.until(() => a.row().state === 'cancelled')); assert.equal(a.camera(), false);
  const b = open({ pose: poses.hidden, config: { seconds: 20 } }); await b.ready(); b.node('start').onclick(); assert.ok(await b.clock.until(() => b.row()?.state === 'failed')); assert.equal(b.row().verdict, undefined); assert.equal(logOf(b.row()).frame, 'fail');
});

test('a failed save says so, keeps the result, and Save again writes the whole check', async () => {
  let full = true; const a = open({ pose: t => t < 5000 ? poses.stand() : poses.jacks(t), config: { seconds: 20 }, act: r => full && r.path.startsWith('/v1/applet/tables/checks') && r.method !== 'GET' && { ok: false, status: 507, body: { error: 'quota_exceeded', message: 'Storage is full.' } } });
  await a.ready(); a.node('start').onclick(); assert.ok(await a.clock.until(() => a.c.phase === 'done' && a.c.run.log.some(l => l.id === 'share' && l.s !== 'run')));
  assert.equal(a.db.checks.length, 0); assert.match(a.node('saved').innerHTML, /Not saved: Storage is full/); assert.equal(a.node('resave').hidden, false); assert.match(a.node('verdict').innerHTML, /Verified/);
  full = false; a.node('resave').onclick(); assert.ok(await a.clock.until(() => a.db.checks.length === 1)); assert.equal(a.row().verdict, 'verified'); assert.ok(a.row().evidence.frames > 100); assert.ok(a.row().routine_name);
});

test('opening the card tidies old rows and survives malformed ones', async () => {
  const old = new Date(Date.now() - 3600e3).toISOString(), evil = '<img src=x onerror=alert(1)>';
  const a = open({ rows: { checks: [{ id: 'late', at: 1, state: 'requested', due_at: old }, { id: 'stuck', at: 2, state: 'running', started_at: old },
    { id: 'odd', at: 3, state: 'done', verdict: 'verified', finished_at: old, score: 5, reps: 1, routine_name: evil, steps: { a: 1 }, evidence: { source: 'pose', seconds: evil, goals: [null, { move: evil, want: evil, got: evil, depth_want: evil, depth: evil }] } }] } });
  await a.ready(); assert.equal(a.c.loaded, 'ready', a.c.loadErr); assert.ok(await a.clock.until(() => a.db.checks[1].state !== 'running')); assert.equal(a.db.checks[0].state, 'expired'); assert.equal(a.db.checks[1].state, 'failed'); assert.equal(a.c.request, null);
  assert.match(a.node('hist').innerHTML, /&lt;img/); assert.doesNotMatch([...['hist', 'last', 'ask', 'plan', 'routines', 'form']].map(i => a.node(i).innerHTML).join(''), /<img/);
});

test('owner edits in Setup use the same rows an agent uses; out-of-range input is refused', async () => {
  const a = open(); await a.ready(); const f = a.node('form'), type = (id, value) => f.onchange({ target: { id: 'c_' + id, type: 'number', value, blur() {} } });
  await type('seconds', '500'); assert.equal(a.db.settings.length, 0); assert.match(a.node('cmsg').innerHTML, /20 to 60/);
  await type('seconds', '30'); await type('weight_kg', '80'); assert.equal(a.db.settings.length, 1); assert.equal(a.db.settings[0].seconds, 30); assert.equal(a.db.settings[0].weight_kg, 80); assert.equal(a.c.set.cfg.seconds, 30);
});

test('package: caps, hashes, compatible workouts table, declared flow and devices', () => {
  const source = readFileSync(new URL('src/card.html', import.meta.url), 'utf8');
  assert.ok(Buffer.byteLength(html) <= 49152); assert.ok(Buffer.byteLength(JSON.stringify(pkg)) <= 131072); assert.equal(pkg.assets['card.html'].sha256, createHash('sha256').update(html).digest('hex'));
  assert.ok(source.includes('/*RECIPE*/{}/*END RECIPE*/') && html.includes('/*RECIPE*/{}/*END RECIPE*/')); assert.doesNotMatch(html, /https?:\/\//, 'the card loads nothing from the network');
  assert.deepEqual(Object.keys(tables.workouts.columns), ['result']); assert.equal(tables.workouts.keep_days, 365); assert.equal(tables.workouts.max_rows, 1000); assert.ok(pkg.processing.tables.length <= 3 && pkg.processing.tables.every(t => Object.keys(t.columns).length <= 16));
  const d = pkg.ui.card.data; for (const s of d.steps) assert.ok(s.does && s.needs && s.fails && s.keeps, s.id); assert.ok(d.devices.filter(x => x.required).length === 1 && d.devices.every(x => x.role && x.runs));
  assert.deepEqual(tables.checks.columns.verdict.options, Object.keys(d.verdicts)); assert.deepEqual(tables.checks.columns.state.options, Object.keys(d.states)); assert.ok(d.fields.every(([k]) => tables.settings.columns[k] && k in pkg.defaults));
  assert.equal(pkg.permissions.required.join(), 'camera,interactions,judgment,speaker,applet_data', 'no new permission');
});
