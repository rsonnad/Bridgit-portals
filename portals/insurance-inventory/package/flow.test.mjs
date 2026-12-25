// Run: node --test portals/insurance-inventory/package/flow.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { pkg as built } from './build.mjs';
import { ORCHESTRATION, SETTINGS, TOPOLOGY } from './src/design.mjs';
import { device, fail } from './reference/flow-host.mjs';

const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url), 'utf8'));
const item = (label, extra = {}) => ({ label, category: 'Appliances', brand: null, model: null, quantity: 1, condition: 'good', new_usd: 100, used_usd: 40,
  insurable: true, insurable_note: 'durable', confidence: 0.8, box: '0,0,1,1', ...extra });
const reads = (items, room = 'office') => async () => ({ items, room, cost_usd: 0.005, model: 'test-model' });
const pieces = pkg.ui.card.pieces, words = JSON.stringify(pieces);

test('applet.json is what build.mjs makes', () => assert.deepEqual(pkg, JSON.parse(JSON.stringify(built))));

test('a room button’s photo keeps its room; its items carry the room, prices and photo', async () => {
  const d = device(pkg, { appraise: reads([item('kettle'), item('jam', { insurable: false, new_usd: 6, used_usd: 1 })], 'pantry') });
  const p = d.shoot('kitchen', 'kept:a1');
  assert.deepEqual(await d.press('create'), { total: 1, done: 1, failed: 0, stop_reason: null });
  assert.deepEqual(d.rows.items.map(i => [i.label, i.room, i.new_usd, i.used_usd, i.insurable, i.note, i.photo]),
    [['kettle', 'kitchen', 100, 40, true, 'durable', 'kept:a1'], ['jam', 'kitchen', 6, 1, false, 'durable', 'kept:a1']]);
  assert.deepEqual([p.status, p.room, p.items, p.cost_usd, p.model], ['done', 'kitchen', 2, 0.005, 'test-model']);
});

test('Take photos: no room uses the room the service saw; the room setting wins over it', async () => {
  for (const [config, room] of [[{}, 'office'], [{ room: 'attic' }, 'attic']]) {
    const d = device(pkg, { config, appraise: reads([item('lamp')]) });
    const p = d.shoot('camera', 'kept:a1');
    await d.press('create');
    assert.deepEqual([p.room, d.rows.items.length, d.rows.items[0].room], [room, 1, room]);
  }
});

test('a photo with nothing in it, or saved by an older edition without a room, is still finished', async () => {
  const d = device(pkg, { appraise: reads([], null) });
  d.rows.photos.push({ id: 'old1', photo: 'kept:old', status: 'new' });
  await d.press('create');
  assert.deepEqual([d.rows.photos[0].status, d.rows.photos[0].items, d.rows.photos[0].room, d.rows.items.length], ['done', 0, null, 0]);
});

test('a failed reading leaves that photo New with its try time, and the next photo is read; a second tap reads only it', async () => {
  let down = true, calls = [];
  const d = device(pkg, { appraise: async ({ photo }) => { calls.push(photo); if (photo === 'kept:a1' && down) throw fail('model_failed'); return reads([item('x')])(); } });
  const [a, b] = ['kept:a1', 'kept:b2'].map(k => d.shoot('garage', k));
  assert.deepEqual(await d.press('create'), { total: 2, done: 1, failed: 1, stop_reason: null });
  assert.deepEqual([a.status, !!a.tried_at, a.items, b.status], ['new', true, undefined, 'done']);
  down = false;
  await d.press('create');
  assert.deepEqual([a.status, calls], ['done', ['kept:a1', 'kept:b2', 'kept:a1']]);
  assert.equal(d.rows.items.length, 2);
});

test('the daily count stops the batch and the rest stay New; so does the budget', async () => {
  const d = device(pkg, { config: { photo_reads_per_day: 1 }, appraise: reads([item('x')]) });
  ['kept:a1', 'kept:b2', 'kept:c3'].forEach(k => d.shoot('bedroom', k));
  assert.equal((await d.press('create')).stop_reason, 'paid_cap');
  assert.deepEqual(d.rows.photos.map(p => [p.status, !!p.tried_at]), [['done', true], ['new', true], ['new', false]]);
  const e = device(pkg, { appraise: async () => { throw fail('applet_budget'); } });
  ['kept:a1', 'kept:b2'].forEach(k => e.shoot('camera', k));
  assert.deepEqual(await e.press('create'), { total: 2, done: 0, failed: 1, stop_reason: 'applet_budget' });
});

test('settings reach the service call, and are recorded once per change', async () => {
  let asked; const appraise = async a => { asked = a.max_items; return reads([item('x')])(); };
  const d = device(pkg, { config: { items_per_photo: 5 }, appraise });
  d.shoot('camera', 'kept:a1'); d.shoot('camera', 'kept:b2');
  await d.press('create');
  assert.equal(asked, 5);
  assert.equal(d.rows.setup.length, 1);
  assert.deepEqual([d.rows.setup[0].items_per_photo, d.rows.setup[0].photo_reads_per_day, d.rows.setup[0].room, d.rows.setup[0].edition], [5, 300, '', pkg.version]);
  d.settings.room = 'attic'; d.shoot('camera', 'kept:c3');
  await d.press('create');
  assert.deepEqual(d.rows.setup.map(s => s.room), ['', 'attic']);
  await d.press('setup');
  assert.equal(d.rows.setup.length, 3, 'Record current settings always writes a row');
});

test('the page shows the inventory, the history, the settings, the flow and every device', () => {
  for (const t of ['items', 'photos', 'setup']) assert(pieces.some(p => p.type === 'table' && p.rows.$source === t), t);
  assert.deepEqual(pieces.filter(p => p.group_by).map(p => p.group_by), ['category', 'room']);
  for (const s of [ORCHESTRATION.trigger, ORCHESTRATION.state, ...ORCHESTRATION.steps, ...ORCHESTRATION.failures]) assert(words.includes(s), s);
  for (const d of TOPOLOGY) assert(words.includes(d.name) && words.includes(d.runs) && words.includes(d.link), d.id);
  const setup = pkg.processing.tables.find(t => t.id === 'setup').columns;
  for (const k of Object.keys(SETTINGS)) assert(setup[k] && pkg.ui.inputs[k].label && pkg.config_schema.properties[k], k + ' is a setting, is explained and is shown');
});

test('limits the phone and the portal enforce', () => {
  assert(pieces.length <= 24 && Buffer.byteLength(JSON.stringify(pkg.ui.card)) <= 16384);
  assert(pkg.processing.tables.length <= 3 && pkg.processing.tables.every(t => t.max_rows <= 1000 && Object.keys(t.columns).length <= 16));
  const ids = pieces.filter(p => p.type === 'buttons').flatMap(p => p.items.map(b => b.id));
  assert.deepEqual(pkg.ui.portal.actions, ids); assert(ids.length <= 8);
  for (const p of pieces.filter(p => p.type === 'table')) assert(p.columns.filter(c => ['number', 'money'].includes(c.format)).length <= 2 && p.columns.length <= 4, 'fits a phone');
  // The website's CSV download ignores a share step's `where`, so a filtered report would export everything there.
  assert(!words.includes('"where"'));
  // The portal hides table empty texts while the applet is empty, so the defaults are in the section's own text.
  const settings = pieces.find(p => p.title === 'Settings').text;
  assert(settings.includes(pkg.defaults.items_per_photo + ' items') && settings.includes(pkg.defaults.photo_reads_per_day + ' photos'));
  // A button pressed on the portal can't read drafts or live sources: camera rows hold fixed values or settings only.
  for (const b of pieces.filter(p => p.type === 'buttons').flatMap(p => p.items).filter(b => b.do.camera)) assert(!JSON.stringify(b.do.camera.row).match(/\$draft|\$source/), b.id);
});
