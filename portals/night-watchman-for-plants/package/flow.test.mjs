// Runs the flows of the built applet.json step by step on a small stand-in for the phone's flow engine (conditions,
// references, on_error, tables), and checks that the card and page say what the package does.
// node --test portals/night-watchman-for-plants/package/flow.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CARD, DEFAULTS, FLOWS, ORCHESTRATION, PACKAGE, SETTINGS, TOPOLOGY, pageFor } from './build.mjs';

const built = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const pkg = built('applet.json');
const HOUR = 3_600_000;

const isRef = (v, key) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && key in v;
const fill = (v, config) => isRef(v, '$input') ? config[v.$input] : Array.isArray(v) ? v.map(x => fill(x, config))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, config)])) : v;
const at = (root, path) => path.split('.').reduce((o, k) => o?.[k] ?? null, root);

/** A phone with the applet installed. `world` says what the camera, Clef, the ringer and notices do. */
function phone(config = {}, world = {}) {
  const settings = { ...DEFAULTS, ...config };
  const p = {
    now: Date.UTC(2026, 0, 10, 12, 0), tables: { care: [], threats: [], settings: [] }, notices: [], rings: 0, asked: 0,
    world: { answer: 'healthy', camera: true, model: true, ring: true, notice: true, storage: true, ...world }, ids: 0
  };
  const same = (a, b) => a !== null && a !== undefined && String(a) === String(b);
  function holds(c, results, trig) {
    if (c.all) return c.all.every(x => holds(x, results, trig));
    if (c.any) return c.any.some(x => holds(x, results, trig));
    if (c.time) {
      const [from, to] = c.time.between, t = new Date(p.now).toISOString().slice(11, 16);
      return from < to ? t >= from && t < to : t >= from || t < to;
    }
    const v = c.count ? p.tables[c.count.table].filter(r => (!c.count.hours || r.at >= p.now - c.count.hours * HOUR) && (!c.count.where || same(r[c.count.where.column], c.count.where.is))).length
      : 'step' in c ? at(results, c.step) : at(trig, c.trigger);
    if ('exists' in c) return (v !== null) === c.exists;
    if ('is' in c) return same(v, c.is);
    if ('in' in c) return c.in.some(x => same(v, x));
    if ('at_least' in c) return v !== null && v >= c.at_least;
    if ('below' in c) return v !== null && v < c.below;
    throw new Error('unknown test ' + JSON.stringify(c));
  }
  const value = (v, results, trig) => isRef(v, '$step') ? at(results, v.$step) : isRef(v, '$trigger') ? at(trig, v.$trigger) : v;
  const values = (o, results, trig, table) => Object.fromEntries(Object.entries(o).map(([k, v]) => {
    const column = pkg.processing.tables.find(t => t.id === table).columns[k];
    assert(column, `${table} has no column ${k}`);
    const x = value(v, results, trig);
    if (column.type === 'choice' && x !== null) assert(column.options.includes(x), `${k}: ${x} is not an option`);
    return [k, x];
  }));
  const run1 = {
    photo: () => { if (!p.world.camera) throw new Error('camera_unavailable'); return { photo: `kept:p${++p.ids}`, taken_at: p.now + 1, camera: settings.camera }; },
    ask_model: () => { p.asked++; if (!p.world.model) throw new Error('budget_reached'); return { answers: { plants: p.world.answer } }; },
    record: (s, r, t) => {
      if (!p.world.storage) throw new Error('storage_full');
      const table = p.tables[s.table], id = `r${++p.ids}`;
      table.unshift({ id, at: p.now, ...values(s.row, r, t, s.table) });
      table.splice(pkg.processing.tables.find(x => x.id === s.table).max_rows);
      return { row_id: id };
    },
    update: (s, r, t) => {
      const found = p.tables[s.table].find(x => x.id === value(s.row, r, t));
      if (!found) throw new Error('row_not_found');
      Object.assign(found, values(s.set, r, t, s.table));
      return { row_id: found.id };
    },
    notice: (s, r, t) => { if (!p.world.notice) throw new Error('interactions_off'); p.notices.push(s.title); return { interaction_id: `i${++p.ids}` }; },
    ring: () => { p.ringTries = (p.ringTries ?? 0) + 1; if (!p.world.ring) throw new Error('ring_failed'); p.rings++; return {}; }
  };
  p.run = (id, given) => {
    const flow = fill(pkg.processing.flows.find(f => f.id === id), settings);
    const trig = { at: p.now, with: given ?? {} }, results = {}, log = {};
    if (flow.only_if && !holds(flow.only_if, results, trig)) return { status: 'skipped', log };
    for (const s of flow.steps) {
      if (s.only_if && !holds(s.only_if, results, trig)) { log[s.id] = 'skipped'; continue; }
      let tries = s.on_error === 'retry' ? 1 + (s.retries ?? 1) : 1, error;
      while (tries-- > 0) { try { results[s.id] = run1[s.type](s, results, trig); error = null; break; } catch (e) { error = e; } }
      log[s.id] = error ? 'failed' : 'ok';
      if (error && s.on_error !== 'skip') return { status: 'failed', log, error: error.message };
    }
    return { status: 'completed', log };
  };
  p.later = hours => { p.now += hours * HOUR; };
  return p;
}

test('a healthy check saves the answer with its photo and stays silent', () => {
  const p = phone();
  assert.equal(p.run('care').status, 'completed');
  const [row] = p.tables.care;
  assert.deepEqual([row.state, row.origin, row.camera, row.failed, row.told], ['healthy', 'schedule', 'rear', false, undefined]);
  assert.match(row.photo, /^kept:/);
  assert.equal(p.tables.care.length, 1);
  assert.deepEqual([p.notices, p.rings], [[], 0]);
});

test('dry plants give one silent notice per gap, and never a sound', () => {
  const p = phone({ notice_gap_h: 6 }, { answer: 'dry' });
  for (let i = 0; i < 12; i++) { p.run('care'); p.later(0.5); }
  assert.deepEqual(p.notices, ['The plants need something']);
  p.later(1); p.run('care');
  assert.equal(p.notices.length, 2);
  assert.equal(p.rings, 0);
  const off = phone({ plant_notices: false }, { answer: 'wilting' });
  off.run('care');
  assert.equal(off.notices.length, 0);
});

test('darkness and an unclear picture are logged without a notice', () => {
  for (const answer of ['too_dark', 'unclear']) {
    const p = phone({}, { answer });
    p.run('care');
    assert.equal(p.tables.care[0].state, answer);
    assert.equal(p.notices.length, 0);
  }
});

test('a camera failure is logged, costs nothing, and is announced once a day after three', () => {
  const p = phone({}, { camera: false });
  p.run('care'); p.later(1); p.run('care');
  assert.equal(p.notices.length, 0);
  p.later(1); p.run('care'); p.later(1); p.run('care');
  assert.deepEqual(p.notices, ['Plant checks are failing']);
  assert.equal(p.asked, 0);
  assert(p.tables.care.every(r => r.state === 'no_photo' && r.failed === true));
  p.later(24); p.run('care'); p.later(1); p.run('care'); p.later(1); p.run('care');
  assert.equal(p.notices.length, 2);
  const quiet = phone({ trouble_notices: false }, { camera: false });
  for (let i = 0; i < 4; i++) quiet.run('care');
  assert.equal(quiet.notices.length, 0);
});

test('no answer from the model keeps the photo and is never shown as healthy', () => {
  const p = phone({}, { model: false });
  assert.equal(p.run('care').status, 'completed');
  const [row] = p.tables.care;
  assert.deepEqual([row.state, row.failed], ['no_answer', true]);
  assert.match(row.photo, /^kept:/);
});

test('an answer outside the known states leaves the row unfinished', () => {
  const p = phone({}, { answer: 'purple' });
  assert.equal(p.run('care').status, 'failed');
  assert.equal(p.tables.care[0].state, 'started');
});

test('a failed plant notice is tried again at the next check', () => {
  const p = phone({}, { answer: 'dry', notice: false });
  p.run('care');
  assert.equal(p.tables.care[0].told, undefined);
  p.world.notice = true; p.later(0.5); p.run('care');
  assert.equal(p.notices.length, 1);
});

test('hours, across midnight too, and the live switch hold scheduled checks back but not Check now', () => {
  const p = phone({ check_from: '19:00', check_to: '07:00' });
  assert.equal(p.run('care').status, 'skipped');
  p.later(8); assert.equal(p.run('care').status, 'completed');
  p.later(9); assert.equal(p.run('care').status, 'completed');
  p.later(2); assert.equal(p.run('care').status, 'skipped');
  assert.equal(p.run('check').status, 'completed');
  assert.equal(p.tables.care[0].origin, 'manual');
  const off = phone();
  off.tables.settings.push({ id: 's', at: off.now, care: false, sound: true });
  assert.equal(off.run('care').status, 'skipped');
  assert.equal(off.asked, 0);
  assert.equal(off.run('check').status, 'completed');
});

test('Check now never sends a notice', () => {
  for (const world of [{ answer: 'dry' }, { camera: false }]) {
    const p = phone({}, world);
    for (let i = 0; i < 4; i++) p.run('check');
    assert.equal(p.notices.length, 0);
  }
});

test('an animal gets the sound, a logged visit with a photo, and a notice', () => {
  const p = phone();
  assert.equal(p.run('scare', { animal: 'rabbit' }).status, 'completed');
  const [row] = p.tables.threats;
  assert.deepEqual([row.animal, row.sound, p.rings, p.notices], ['rabbit', 'Loud ring', 1, ['An animal came to the plants']]);
  assert.match(row.photo, /^kept:/);
});

test('the sound plays even when the log, the notice and the camera all fail', () => {
  const p = phone({}, { storage: false, notice: false, camera: false });
  assert.equal(p.run('scare', { animal: 'rabbit' }).status, 'completed');
  assert.equal(p.rings, 1);
});

test('a muted visit is logged as muted; a sound that fails is never logged as played', () => {
  const muted = phone();
  muted.tables.settings.push({ id: 's', at: muted.now, care: true, sound: false });
  muted.run('scare', { animal: 'other_animal' });
  assert.deepEqual([muted.rings, muted.tables.threats[0].sound, muted.notices.length], [0, 'Muted', 1]);
  const broken = phone({}, { ring: false });
  assert.equal(broken.run('scare', { animal: 'rabbit' }).status, 'failed');
  assert.deepEqual([broken.ringTries, broken.tables.threats[0].sound, broken.notices.length], [3, 'Not confirmed', 1]);
});

test('the built files match the design, and the log fits its limits', () => {
  assert.deepEqual(pkg, JSON.parse(JSON.stringify(PACKAGE)), 'run build.mjs');
  assert.deepEqual(built('page.json'), JSON.parse(JSON.stringify(pageFor())), 'run build.mjs');
  assert.equal(pkg.processing.tables.find(t => t.id === 'settings').max_rows, 1);
  assert(Buffer.byteLength(JSON.stringify(CARD)) <= 16384 && CARD.pieces.length <= 24);
});

test('the card and page show every step, device and setting', () => {
  for (const f of FLOWS) {
    const rows = ORCHESTRATION.filter(r => r.flow === f.title);
    assert.equal(rows[0].step, 'Starts');
    if (f.id === 'check') assert.equal(rows[1].step, `1-${f.steps.length}`);
    else assert.deepEqual(rows.slice(1).map(r => r.step), f.steps.map((_, i) => String(i + 1)));
    for (const [step, , , fails] of f.steps) {
      const says = fails.startsWith('Stops') ? 'stop' : fails.startsWith('Two retries') ? 'retry' : 'skip';
      assert.equal(step.on_error ?? 'stop', says, `${f.id}.${step.id}: "${fails}"`);
    }
  }
  const [care, check] = ['care', 'check'].map(id => FLOWS.find(f => f.id === id).steps);
  assert.deepEqual(care.slice(0, 6).map(s => s[0].type), check.map(s => s[0].type));
  const ids = TOPOLOGY.nodes.map(n => n.id);
  for (const l of TOPOLOGY.links) assert(ids.includes(l.from) && ids.includes(l.to));
  for (const id of ids) assert(TOPOLOGY.links.some(l => l.from === id || l.to === id), id + ' is not connected');
  for (const blocks of [CARD.pieces, pageFor().blocks]) {
    const tables = blocks.filter(b => b.type === 'table' && Array.isArray(b.rows)).map(b => b.rows);
    assert.deepEqual(tables.map(t => t.length), [ORCHESTRATION.length, TOPOLOGY.nodes.length, Object.keys(SETTINGS).length]);
  }
  const used = JSON.stringify(pkg.processing);
  for (const k of Object.keys(SETTINGS)) assert(used.includes(`{"$input":"${k}"}`), k + ' changes nothing');
});

test('an update from 1.1.2 keeps the settings and the animal watch', () => {
  for (const k of ['camera', 'interval_s', 'max_paid_per_hour', 'scare_seconds', 'plant_notices', 'animal_notices']) assert(k in pkg.config_schema.properties, k);
  // The phone replaces a watch, and drops its counts, when its request changes: this is the SHA-256 of the 1.1.2 watch.
  const sorted = o => Array.isArray(o) ? `[${o.map(sorted)}]` : o && typeof o === 'object' ? `{${Object.keys(o).sort().map(k => `${JSON.stringify(k)}:${sorted(o[k])}`)}}` : JSON.stringify(o);
  assert.equal(createHash('sha256').update(sorted(pkg.processing.watches)).digest('hex'), '45bc33cfcc718589c5969d7ef7b7a148bc82296a7ff4c138a1f0d04f3ff59ca4');
});

test('the page for one install shows that install’s values and refuses unknown ones', () => {
  const table = pageFor({ camera: 'lan:garden', notice_gap_h: 12 }).blocks.filter(b => b.type === 'table').find(b => b.columns[1].label === 'Value');
  assert.equal(table.rows.find(r => r.setting === SETTINGS.camera[2]).value, 'lan:garden');
  assert.equal(table.rows.find(r => r.setting === SETTINGS.notice_gap_h[2]).value, 12);
  assert.throws(() => pageFor({ cameras: 'rear' }));
});
