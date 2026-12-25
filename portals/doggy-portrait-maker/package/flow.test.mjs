// The phone package: the flow's order and stops, the row the studio reads, and the limits that must not slip.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
const read = f => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'));
const d = read('applet.json'), page = read('page.json'), flow = d.processing.flows[0], table = d.processing.tables[0], card = d.ui.card;

test('one flow, started only by a tap, capped a day', () => {
  assert.equal(d.processing.flows.length, 1); assert.equal(flow.trigger.type, 'called'); assert.equal(flow.max_paid_per_day, 5);
  assert.ok(!d.processing.watches && !d.processing.schedule); assert.deepEqual(d.budget, { day_usd: 0.5, month_usd: 5 });
});
test('photo, check, then a notice and a stop without a dog, before anything is saved', () => {
  assert.deepEqual(flow.steps.map(s => s.type), ['photo', 'ask_model', 'notice', 'stop', 'record', 'event', 'notice']);
  const [shot, , tell, stop, rec] = flow.steps; assert.equal(shot.keep, true); assert.deepEqual(stop.only_if, tell.only_if); assert.equal(tell.on_error, 'skip');
  assert.equal(rec.row.status, 'to_paint'); for (const k of Object.keys(rec.row)) assert.ok(table.columns[k], k);
});
test('every answer the check can give fits its column', () => {
  const q = flow.steps[1].questions; for (const k of ['coat', 'coat_length', 'ears', 'pose']) assert.deepEqual(Object.keys(q[k].criteria), table.columns[k].options, k);
  assert.ok(Object.keys(q).length <= 10 && Object.keys(table.columns).length <= 16);
});
test('buttons send a style the table knows; every status has words on the card and the page', () => {
  const buttons = card.pieces.find(p => p.type === 'buttons').items; assert.deepEqual(buttons.map(b => b.do.with.style), table.columns.style.options); assert.deepEqual(buttons.map(b => b.id), d.ui.portal.actions);
  for (const list of [card.pieces, page.blocks]) assert.deepEqual(Object.keys(list.find(p => p.type === 'table').columns.find(c => c.key === 'status').words), table.columns.status.options);
});
test('the gallery shows photos that exist; the consent line names the model', () => {
  for (const list of [card.pieces, page.blocks]) assert.equal(list.find(p => p.type === 'gallery').photo, 'source');
  for (const line of d.permissions.remote) assert.match(line, /cloud AI model \(Clef\)/); assert.equal(d.ui.inputs.camera.label, 'Camera');
});
