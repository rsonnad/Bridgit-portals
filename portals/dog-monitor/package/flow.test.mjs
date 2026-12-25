// The package: counts survive the update, every path does what "How it works" says, on both kinds of host.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { run } from './test-host.mjs';
import { fill, restarted } from './src/definition.mjs';
import { SETTINGS, defaults, problems } from './src/settings.mjs';
import { PATH_ROWS } from './src/card.mjs';
import { orchestration } from './src/orchestration.mjs';

const json = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const pkg = json('applet.json'), before = json('editions/2.0.3/applet.json');
const DOG = { dog_present: 0.95, activity: 'resting', mood: 'relaxed', bowl: 'eaten' };
const HOSTS = ['android', 'apple'];

test('the generated files are current', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('build.mjs', import.meta.url)), '--check']);
});

test('an update from 2.0.3 keeps both watches’ counts, with default or changed settings', () => {
  assert.deepEqual(restarted(before, before.defaults, pkg.defaults, pkg), []);
  const own = { ...before.defaults, interval_s: 60, max_paid_per_hour: 3, monitor_camera: 'lan:1', additional_cameras: ['front'], microphones: ['lan:1'] };
  assert.deepEqual(restarted(before, own, { ...pkg.defaults, ...own }, pkg), []);
});

test('an Apple host accepts the update: existing tables only gain columns', () => {
  // LocalAppletLibrary.swift: attributes equal, every existing column equal, migration.from the installed version, no rules.
  for (const old of before.processing.tables) {
    const { columns, ...rest } = old, { columns: next, ...now } = pkg.processing.tables.find(t => t.id === old.id);
    assert.deepEqual(now, rest);
    for (const [k, c] of Object.entries(columns)) assert.deepEqual(next[k], c, k);
  }
  assert.equal(pkg.migration.from, before.version); assert.deepEqual(pkg.migration.rules, []);
});

test('each setting restarts exactly the counts it says it does', () => {
  const other = { monitor_camera: 'front', additional_cameras: ['front'], bowl_camera: 'front', camera: 'front', microphones: [], meal_deadline: '19:30', change_sensitivity: 'low', sound_sensitivity: 'loud', min_confidence: 0.6, history_days: 7 };
  for (const s of SETTINGS) {
    const value = other[s.key] ?? (typeof s.value === 'boolean' ? !s.value : s.value === s.schema.maximum ? s.value - 1 : s.value + 1);
    const next = { ...defaults(), [s.key]: value };
    assert.deepEqual(problems(next), [], s.key);
    assert.deepEqual(restarted(pkg, defaults(), next), s.watches, s.key);
    assert.ok(JSON.stringify(pkg.processing).includes(JSON.stringify({ $input: s.key })), `${s.key} does something`);
  }
});

test('settings the phone would refuse are caught first', () => {
  const bad = patch => problems({ ...defaults(), ...patch }).length > 0;
  for (const p of [{ meal_deadline: '25:00' }, { meal_deadline: '6 pm' }, { monitor_camera: 'kitchen' }, { additional_cameras: ['rear'] }, { microphones: ['front'] }, { microphones: ['builtin', 'builtin'] }, { interval_s: 5 }, { interval_s: 10.5 }, { min_confidence: 1.1 }, { camera: 'lan:1' }, { nope: 1 }, { keep_photos: 'yes' }, { microphones: undefined }]) assert.ok(bad(p), JSON.stringify(p));
  assert.ok(!bad({ monitor_camera: 'lan:ab-1', additional_cameras: ['rear'], bowl_camera: 'lan:ab-1', microphones: ['builtin', 'lan:ab-1'] }));
});

for (const host of HOSTS) {
  test(`${host}: a finished check is one finished row and one notice, and keeps no photo by default`, () => {
    const b = run(pkg, 'dinner', { host, answers: DOG });
    assert.equal(b.tables.checks.length, 1);
    assert.deepEqual([b.tables.checks[0].kind, b.tables.checks[0].outcome, b.tables.checks[0].bowl], ['bowl', 'done', 'eaten']);
    assert.deepEqual(b.notices, ['Bowl looks eaten from']);
    assert.deepEqual(b.tables.photos, []);
    assert.equal(b.shots[0].keep, false, 'an Apple host writes a kept photo at once, so the switch must reach the photo step');
    assert.equal(b.shots[0].view, 'bowl');
    const a = run(pkg, 'review', { host, answers: DOG });
    const { activity, mood, dog_present, activity_confidence, outcome } = a.tables.checks[0];
    assert.deepEqual({ activity, mood, dog_present, activity_confidence, outcome }, { activity: 'resting', mood: 'relaxed', dog_present: 0.95, activity_confidence: 0.9, outcome: 'done' });
    assert.deepEqual(a.notices, ['Pet activity']);
  });
  test(`${host}: a failed camera or model is recorded as that, asks nothing more and guesses nothing`, () => {
    for (const flow of ['dinner', 'review']) {
      const c = run(pkg, flow, { host, camera: false, answers: DOG });
      assert.equal(c.tables.checks[0].outcome, 'camera_failed');
      assert.equal(c.asked.length, 0, 'no paid call without a photo');
      const m = run(pkg, flow, { host, answers: null, config: { keep_photos: true } });
      assert.equal(m.tables.checks[0].outcome, 'model_failed');
      assert.equal(m.asked.length, 1, 'no paid retry');
      for (const r of [c, m]) {
        assert.equal(r.notices.length, 1); assert.match(r.notices[0], /did not finish/);
        assert.equal(r.tables.checks[0].bowl ?? r.tables.checks[0].activity, undefined);
      }
    }
  });
  test(`${host}: notice and photo switches`, () => {
    for (const answers of [DOG, null]) {
      assert.deepEqual(run(pkg, 'dinner', { host, answers, config: { meal_notices: false } }).notices, []);
      assert.deepEqual(run(pkg, 'review', { host, answers, config: { activity_notices: false } }).notices, []);
    }
    const kept = run(pkg, 'review', { host, answers: DOG, config: { keep_photos: true } });
    assert.equal(kept.tables.photos[0].check, kept.tables.checks[0].id);
    const full = run(pkg, 'review', { host, answers: DOG, config: { keep_photos: true }, storageFull: true });
    assert.equal(full.tables.checks[0].outcome, 'done', 'a full phone loses the photo, not the answer');
  });
}

test('2.0.3 could never notify on an Apple host; this edition does', () => {
  assert.deepEqual(run({ ...before }, 'review', { host: 'apple', answers: DOG }).notices, []);
  assert.deepEqual(run({ ...before }, 'review', { host: 'android', answers: DOG }).notices, ['Pet activity']);
  assert.deepEqual(run(pkg, 'review', { host: 'apple', answers: DOG }).notices, ['Pet activity']);
});

test('the row says who or what started the check', () => {
  const by = trigger => { const { started_by, rule } = run(pkg, 'dinner', { answers: DOG, trigger }).tables.checks[0]; return [started_by, rule]; };
  assert.deepEqual(by({ caller: 'button' }), ['button', undefined]);
  assert.deepEqual(by({ caller: 'rule', rule: 'check-bowl-after-eating' }), ['rule', 'check-bowl-after-eating']);
});

test('moments are off by default, and keep a photo only when a dog is clear', () => {
  assert.equal(run(pkg, 'moment', { answers: DOG }).ran, false);
  assert.equal(run(pkg, 'moment', { host: 'apple', answers: DOG, config: { keep_moments: true } }).ran, false);
  const on = p => run(pkg, 'moment', { config: { keep_moments: true }, answers: { ...DOG, dog_present: p } });
  assert.equal(on(0.75).tables.photos.length, 1);
  assert.equal(on(0.74).tables.photos.length, 0);
  assert.equal(on(0.74).tables.moments[0].started_by, 'schedule');
  assert.deepEqual(on(0.95).tables.checks, [], 'moments never push out the owner’s checks');
  assert.deepEqual(on(0.95).notices, []);
});

test('nothing unattended starts without the owner', () => {
  const [main, audio] = fill(pkg.processing.watches, pkg.defaults);
  assert.equal(main.request.start_paused, true); assert.equal(audio.request.start_paused, true);
  assert.equal(pkg.defaults.keep_moments, false);
  for (const b of pkg.ui.card.pieces.filter(p => p.type === 'buttons').flatMap(p => p.items)) if (b.do.body?.paused === false) assert.ok(b.confirm, b.label);
});

test('how it works covers every watch, rule and flow, and both views list the same paths', () => {
  const paths = orchestration(pkg.defaults);
  assert.deepEqual(paths.map(p => p.id), PATH_ROWS.map(p => p.id));
  assert.deepEqual([...new Set(paths.map(p => p.watch).filter(Boolean))].sort(), pkg.processing.watches.map(w => w.id).sort());
  assert.deepEqual([...new Set(paths.map(p => p.flow).filter(Boolean))].sort(), pkg.processing.flows.map(f => f.id).sort());
  for (const w of pkg.processing.watches) for (const r of w.request.rules) assert.ok(paths.some(p => p.watch === w.id && p.flow === r.do.flow.$flow), r.id);
});

test('the card shows every setting: values in Setup, lists under Devices', () => {
  const card = JSON.stringify(pkg.ui.card);
  for (const s of SETTINGS) assert.ok(Array.isArray(s.value) ? /additional_cameras|sound\.sources/.test(card) : card.includes(`{"$input":"${s.key}"}`), s.key);
  assert.ok(Buffer.byteLength(card) <= 16 * 1024);
});
