// Unit checks of the host-agnostic data layer. Run: node --test portals/flora/package/
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const Flora = require('./src/store.js'), Rx = require('./src/prescription.js'), Diagrams = require('./src/diagrams.js');
const seed = JSON.parse(readFileSync(new URL('../data/plants.json', import.meta.url)));
const spaces = JSON.parse(readFileSync(new URL('../data/spaces.json', import.meta.url)));

test('seed: 12 plants, 5-8 word headlines, full Learn More content, known diagrams', () => {
  assert.equal(seed.plants.length, 12);
  for (const p of seed.plants) {
    const n = p.headline.split(/\s+/).length;
    assert.ok(n >= 5 && n <= 8, p.name + ': ' + p.headline);
    assert.ok(p.origin && p.facts.length >= 3 && p.threats.length >= 3 && p.classification.family, p.name);
    assert.ok(Diagrams.kinds.includes(p.diagram), p.diagram);
  }
});
test('rows are insert-only records with device UUIDs', () => {
  const p = { id: seed.plants[0].id, space_id: null };
  const a = Flora.make.log(p, 'note', 'x'), b = Flora.make.log(p, 'note', 'x');
  assert.notEqual(a.row.id, b.row.id);
  assert.match(a.row.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(a.row.flora_id, p.id);
});
test('fold: ledger drives current state; old prescription kept in history', () => {
  const pid = seed.plants[0].id, P = { id: pid, space_id: null };
  const rows = { flora_care_log: [
    { ...Flora.make.log(P, 'watered').row, created_at: '2026-12-10T10:00:00Z' },
    { ...Flora.make.log(P, 'prescription', null, { details: { text: 'A', previous: 'base' } }).row, created_at: '2026-12-11T10:00:00Z' },
    { ...Flora.make.log(P, 'prescription', null, { details: { text: 'B' } }).row, created_at: '2026-12-12T10:00:00Z' },
    { ...Flora.make.log(P, 'problem', 'spots', { problem_flag: true }).row, created_at: '2026-12-12T11:00:00Z' }],
    flora_location_history: [{ ...Flora.make.move(P, spaces.spaces[2].id).row, moved_at: '2026-12-12T09:00:00Z' }] };
  const p = Flora.fold(seed, rows, spaces).byId[pid];
  assert.equal(p.prescription, 'B');
  assert.deepEqual(p.rx_history.map(h => h.text), ['base', 'A']);
  assert.equal(p.last_watered_on, '2026-12-10');
  assert.equal(p.next_water_due_on, '2026-12-17'); // weekly
  assert.equal(p.space_id, spaces.spaces[2].id);
  assert.equal(p.symptoms.at(-1).note, 'spots');
});
test('fold: plants sorted by the room order (Dining, Living, Kitchen, …, unassigned last)', () => {
  const names = Flora.fold(seed, {}, spaces).plants.map(p => p.space_id);
  const dining = spaces.spaces[0].id, living = spaces.spaces[1].id;
  assert.equal(names[0], dining); assert.equal(names.at(-1), null);
  assert.ok(names.lastIndexOf(dining) < names.indexOf(living));
});
test('prescription: specific to light note and photo findings', () => {
  const p = { seed: seed.plants[9], identified: true, light_note: 'On the living-room windowsill, direct sun' };
  const t = Rx.compose(p, 'Living Room', Rx.findingsFromLabels(['drooping leaves', 'dry soil']));
  assert.match(t, /scorched/); assert.match(t, /Drooping seen/); assert.match(t, /water today/);
  assert.equal(Rx.compose({ identified: false }, '', []), 'Waiting for identification from the photo.');
});
test('fold: cloud copies of the seed (old ids, seed photo, seed symptoms) do not duplicate', () => {
  const s = seed.plants[0];
  const rows = { flora: [{ id: '11111111-1111-4111-8111-111111111111', source_photo: s.source_photo, name: s.name, created_at: '2026-12-13T00:00:00Z' }],
    flora_photos: [{ id: 'x', flora_id: '11111111-1111-4111-8111-111111111111', photo_url: '/flora/plantcare/img/' + s.source_photo, taken_at: '2026-12-13T18:00:00Z' }],
    flora_care_log: [{ id: 'y', flora_id: s.id, action: 'problem', note: s.symptoms[0].note, created_at: '2026-12-13T18:00:00Z' }] };
  const st = Flora.fold(seed, rows, spaces);
  assert.equal(st.plants.length, 12);
  assert.equal(st.byId[s.id].photos.length, 1);
  assert.equal(st.byId[s.id].symptoms.length, 1);
});
test('prescription: an identified new plant (no seed, no light note) still gets base care', () => {
  const t = Rx.compose({ identified: true, light_note: '' }, '', []);
  assert.ok(t.length > 20, t);
  assert.match(t, /indirect light/);
});
