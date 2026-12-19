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
test('fold: ledger drives current state; old care-plan text kept in history', () => {
  const pid = seed.plants[0].id, P = { id: pid, space_id: null };
  const rows = { flora_care_log: [
    { ...Flora.make.log(P, 'watered').row, created_at: '2026-12-10T10:00:00Z' },
    { ...Flora.make.log(P, 'ongoing_care', null, { details: { text: 'A', previous: 'seed now' } }).row, created_at: '2026-12-11T10:00:00Z' },
    { ...Flora.make.log(P, 'ongoing_care', null, { details: { text: 'B' } }).row, created_at: '2026-12-12T10:00:00Z' },
    { ...Flora.make.log(P, 'problem', 'spots', { problem_flag: true }).row, created_at: '2026-12-12T11:00:00Z' }],
    flora_location_history: [{ ...Flora.make.move(P, spaces.spaces[2].id).row, moved_at: '2026-12-12T09:00:00Z' }] };
  const p = Flora.fold(seed, rows, spaces).byId[pid];
  assert.equal(p.ongoing_care, 'B');
  assert.deepEqual(p.oc_history.map(h => h.text), ['seed now', 'A']);
  assert.equal(p.general_notes, seed.plants[0].general_notes);
  assert.equal(p.last_watered_on, '2026-12-10');
  assert.equal(p.next_water_due_on, '2026-12-17'); // weekly
  assert.equal(p.space_id, spaces.spaces[2].id);
  assert.equal(p.symptoms.at(-1).note, 'spots');
});

// ---- (a) room grouping, standard order, A–Z within a room --------------------
const spaceName = id => (spaces.spaces.find(s => s.id === id) || {}).name || 'Unassigned';
const STANDARD = ['Dining Room', 'Living Room', 'Kitchen', 'Master Pasture Suite', 'Master Bathroom', 'Skyloft', 'Skyloft Balcony'];
const roomsOf = list => Flora.groups(list).map(g => spaceName(g.key));
test('(a) plants grouped by room: Dining, Living, Kitchen, Master, Skyloft, others A–Z, Unassigned last; A–Z within a room', () => {
  const byName = n => spaces.spaces.find(s => s.name === n).id;
  const others = spaces.spaces.filter(s => !STANDARD.includes(s.name)).map(s => s.name).sort((a, b) => a.localeCompare(b));
  const un = seed.plants.filter(p => !p.space_id);
  // move five unassigned seed plants (via the ledger) so the full order is exercised; one stays Unassigned
  const moves = [['Skyloft', un[0]], ['Kitchen', un[1]], ['Master Pasture Suite', un[2]], [others[1], un[3]], [others[0], un[4]]]
    .map(([room, p], i) => ({ ...Flora.make.move({ id: p.id, space_id: null }, byName(room)).row, moved_at: '2026-12-14T0' + i + ':00:00Z' }));
  const st = Flora.fold(seed, { flora_location_history: moves }, spaces);
  assert.deepEqual(roomsOf(st.plants), ['Dining Room', 'Living Room', 'Kitchen', 'Master Pasture Suite', 'Skyloft', others[0], others[1], 'Unassigned']);
  for (const g of Flora.groups(st.plants)) {
    const names = g.plants.map(p => p.name);
    assert.deepEqual(names, names.slice().sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })), spaceName(g.key));
  }
  // the seed as shipped
  const plain = Flora.fold(seed, {}, spaces).plants;
  assert.deepEqual(roomsOf(plain), ['Dining Room', 'Living Room', 'Unassigned']);
  assert.deepEqual(plain.map(p => p.name), ['Norfolk Island pine', 'Succulents — tray',
    'Monstera', 'Palm', 'Rubber plant', 'Succulents — pencil cactus mix',
    'Bromeliad', 'Calathea', 'Christmas cactus', 'Curly spider plant', 'Golden pothos', 'Money tree']);
});

// ---- (b) last-interacted room first, per person ------------------------------
test('(b) last-interacted room leads for that person only; others and no-history people get the standard order', () => {
  const living = seed.plants.find(p => p.name === 'Monstera'), unassigned = seed.plants.find(p => p.name === 'Calathea');
  const dining = seed.plants.find(p => p.name === 'Norfolk Island pine');
  const rows = { flora_care_log: [
    { ...Flora.make.log(dining, 'note', 'misted', null, { by: 'Amber' }).row, created_at: '2026-12-15T09:00:00Z' },
    { ...Flora.make.log(unassigned, 'selected', null, { details: { space_id: null } }, { by: 'Amber' }).row, created_at: '2026-12-16T09:00:00Z' },
    { ...Flora.make.log(living, 'photo', 'Photo of current plant state', null, { by: 'Rahul' }).row, created_at: '2026-12-16T10:00:00Z' },
    { ...Flora.make.log(living, 'checked', 'x', null, { by: 'Amber' }).row, created_at: '2026-12-17T10:00:00Z' } // not an interaction
  ] };
  const base = Flora.fold(seed, rows, spaces);
  const a = Flora.lastRoom(rows, 'Amber', base), b = Flora.lastRoom(rows, 'Rahul', base), c = Flora.lastRoom(rows, 'Nobody', base);
  assert.deepEqual([a.space_id, a.plant_id, a.action], ['', unassigned.id, 'selected']); // Amber: Unassigned (Calathea)
  assert.deepEqual([b.space_id, b.action], [living.space_id, 'photo']);              // Rahul: Living Room
  assert.equal(c, null);                                                               // no history
  assert.equal(Flora.lastRoom(rows, null, base), null);
  assert.deepEqual(roomsOf(Flora.fold(seed, rows, spaces, { firstRoom: a.space_id }).plants), ['Unassigned', 'Dining Room', 'Living Room']);
  assert.deepEqual(roomsOf(Flora.fold(seed, rows, spaces, { firstRoom: b.space_id }).plants), ['Living Room', 'Dining Room', 'Unassigned']);
  assert.deepEqual(roomsOf(Flora.fold(seed, rows, spaces, { firstRoom: null }).plants), ['Dining Room', 'Living Room', 'Unassigned']);
  // a later interaction by Amber in Dining replaces her last room; Rahul unaffected
  rows.flora_care_log.push({ ...Flora.make.log(dining, 'watered', 'Watered', null, { by: 'Amber' }).row, created_at: '2026-12-18T09:00:00Z' });
  assert.equal(Flora.lastRoom(rows, 'Amber', base).space_id, dining.space_id);
  assert.equal(Flora.lastRoom(rows, 'Rahul', base).space_id, living.space_id);
});

// ---- (c)/(d) care plan split ---------------------------------------------------
test('(d) every seed plant has non-empty, distinct General notes and Ongoing care after migration', () => {
  const st = Flora.fold(seed, {}, spaces);
  for (const s of seed.plants) {
    assert.equal(s.prescription, undefined, s.name + ': old single field removed');
    const p = st.byId[s.id], sp = p.space_id ? spaceName(p.space_id) : '';
    const g = Rx.general(p), o = Rx.ongoing(p, sp, p.last_findings, p.checked);
    assert.ok(g.length > 40 && o.length > 20, s.name);
    assert.notEqual(g, o);
    assert.ok(!/photo/i.test(g), s.name + ': General notes are not about a photo');
    assert.match(o, /Latest photo/, s.name + ': Ongoing care comes from the latest photo');
  }
});
test('(c) a new photo reassesses Ongoing care and leaves General notes byte-identical', () => {
  const s = seed.plants.find(p => p.name === 'Rubber plant'), P = { id: s.id, space_id: s.space_id };
  const before = Flora.fold(seed, {}, spaces).byId[s.id];
  const g0 = Rx.general(before), o0 = Rx.ongoing(before, 'Living Room', before.last_findings, before.checked);
  const rows = { flora_photos: [{ ...Flora.make.photo(P, 'data:image/jpeg;base64,xx').row, taken_at: '2026-12-18T10:00:00Z' }],
    flora_care_log: [{ ...Flora.make.log(P, 'checked', 'Photo check: yellow leaves', { details: { health: 'watch', findings: ['yellowing'] } }).row, created_at: '2026-12-18T10:00:01Z' }] };
  const mid = Flora.fold(seed, rows, spaces).byId[s.id];
  const o1 = Rx.ongoing(mid, 'Living Room', mid.last_findings, mid.checked);
  assert.notEqual(o1, o0); assert.match(o1, /Yellowing leaves seen/);
  rows.flora_care_log.push({ ...Flora.make.log(P, 'ongoing_care', null, { details: { text: o1, previous: o0, reason: 'new photo' } }).row, created_at: '2026-12-18T10:00:02Z' });
  const after = Flora.fold(seed, rows, spaces).byId[s.id];
  assert.equal(after.ongoing_care, o1);
  assert.ok(Buffer.from(Rx.general(after)).equals(Buffer.from(g0)), 'General notes byte-identical');
  // General notes change only by their own record (manual edit / re-identification)
  rows.flora_care_log.push({ ...Flora.make.log(P, 'general_notes', 'General notes edited', { details: { text: 'Edited.', previous: g0, reason: 'edited' } }).row, created_at: '2026-12-18T11:00:00Z' });
  const edited = Flora.fold(seed, rows, spaces).byId[s.id];
  assert.equal(Rx.general(edited), 'Edited.'); assert.equal(edited.ongoing_care, o1);
  assert.deepEqual(edited.gn_history.map(h => h.text), [g0]);
});
test('legacy single prescription rows go to history; both current sections stay filled', () => {
  const s = seed.plants[0], P = { id: s.id, space_id: null };
  const rows = { flora_care_log: [{ ...Flora.make.log(P, 'prescription', null, { details: { text: 'old combined text' } }).row, created_at: '2026-12-14T00:00:00Z' }] };
  const p = Flora.fold(seed, rows, spaces).byId[s.id];
  assert.equal(p.oc_history[0].text, 'old combined text');
  assert.equal(Rx.general(p), s.general_notes);
  assert.equal(Rx.ongoing(p, '', p.last_findings, p.checked), s.ongoing_care);
});

// ---- (e) last watered: recorded waterings only -------------------------------
test('(e) last watered comes only from recorded waterings', () => {
  const s = seed.plants.find(p => p.name === 'Monstera'), P = { id: s.id, space_id: s.space_id };
  const t = seed.plants.find(p => p.name === 'Palm');
  for (const p of Flora.fold(seed, {}, spaces).plants) assert.equal(p.last_watered_on, null, p.name + ' starts not known');
  const rows = { flora_care_log: [
    { ...Flora.make.log(P, 'watered', 'Watered').row, created_at: '2026-12-15T15:00:00Z' },
    { ...Flora.make.log(t, 'note', 'Watered and misted').row, created_at: '2026-12-16T15:00:00Z' } // words in a note are not a watering
  ] };
  let st = Flora.fold(seed, rows, spaces);
  assert.equal(st.byId[s.id].last_watered_on, '2026-12-15');
  assert.equal(st.byId[t.id].last_watered_on, null);
  // a photo (and its photo log / ongoing-care rows) does not touch it
  rows.flora_photos = [{ ...Flora.make.photo(P, 'x').row, taken_at: '2026-12-17T10:00:00Z' }];
  rows.flora_care_log.push({ ...Flora.make.log(P, 'photo', 'Photo of current plant state').row, created_at: '2026-12-17T10:00:00Z' },
    { ...Flora.make.log(P, 'ongoing_care', null, { details: { text: 'Soil looks dry: water today.' } }).row, created_at: '2026-12-17T10:00:01Z' });
  st = Flora.fold(seed, rows, spaces);
  assert.equal(st.byId[s.id].last_watered_on, '2026-12-15');
  // a new recorded watering updates it
  rows.flora_care_log.push({ ...Flora.make.log(P, 'watered', 'Watered').row, created_at: '2026-12-18T09:00:00Z' });
  st = Flora.fold(seed, rows, spaces);
  assert.equal(st.byId[s.id].last_watered_on, '2026-12-18');
  assert.equal(st.byId[s.id].next_water_due_on, '2027-01-01'); // every 2 weeks
});
test('Ongoing care: specific to light note and photo findings', () => {
  const p = { seed: seed.plants[9], identified: true, light_note: 'On the living-room windowsill, direct sun' };
  const t = Rx.ongoing(p, 'Living Room', Rx.findingsFromLabels(['drooping leaves', 'dry soil']), true);
  assert.match(t, /scorched/); assert.match(t, /Drooping seen/); assert.match(t, /water today/);
  assert.equal(Rx.general({ identified: false }), 'Waiting for identification from the photo.');
  assert.equal(Rx.ongoing({ identified: false }, '', [], false), 'Waiting for identification from the photo.');
  assert.match(Rx.ongoing(p, 'Living Room', [], true), /nothing wrong seen/);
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
// ---- room from the card, room labels, Ongoing care "Completed" -----------------
test('room assignment: a move from Unassigned regroups the plant and logs a moved entry (from null)', () => {
  const s = seed.plants.find(p => p.name === 'Bromeliad'), kitchen = spaces.spaces.find(x => x.name === 'Kitchen').id;
  assert.equal(s.space_id, null);
  const mv = Flora.make.move({ id: s.id, space_id: null }, kitchen, { by: 'Amber' });
  assert.deepEqual([mv.table, mv.row.from_space_id, mv.row.to_space_id, mv.row.moved_by], ['flora_location_history', null, kitchen, 'Amber']);
  const st = Flora.fold(seed, { flora_location_history: [{ ...mv.row, moved_at: '2026-12-19T10:00:00Z' }] }, spaces);
  assert.equal(st.byId[s.id].space_id, kitchen);
  assert.deepEqual(roomsOf(st.plants), ['Dining Room', 'Living Room', 'Kitchen', 'Unassigned']);
  assert.deepEqual(Flora.groups(st.plants).find(g => g.key === kitchen).plants.map(p => p.name), ['Bromeliad']);
  const l = st.byId[s.id].log.at(-1);
  assert.deepEqual([l.action, l.from, l.to, l.by], ['moved', null, kitchen, 'Amber']);
  // and back to Unassigned
  const back = { ...Flora.make.move(st.byId[s.id], null).row, moved_at: '2026-12-19T11:00:00Z' };
  assert.equal(back.from_space_id, kitchen);
  assert.equal(Flora.fold(seed, { flora_location_history: [{ ...mv.row, moved_at: '2026-12-19T10:00:00Z' }, back] }, spaces).byId[s.id].space_id, null);
});
test('Ongoing care Completed: only an ongoing_completed row sets it; a newer photo or Ongoing care clears it', () => {
  const s = seed.plants.find(p => p.name === 'Monstera'), P = { id: s.id, space_id: s.space_id };
  const at = (r, t) => ({ ...r.row, created_at: t }), rows = { flora_care_log: [], flora_photos: [] };
  const done = () => Flora.fold(seed, rows, spaces).byId[s.id].ongoing_done;
  for (const p of Flora.fold(seed, {}, spaces).plants) assert.equal(p.ongoing_done, null, p.name);
  // notes, waterings never imply a completion
  rows.flora_care_log.push(at(Flora.make.log(P, 'note', 'Did everything in Ongoing care, completed'), '2026-12-19T09:00:00Z'), at(Flora.make.log(P, 'watered', 'Watered'), '2026-12-19T09:01:00Z'));
  assert.equal(done(), null);
  const c = Flora.make.completed(P, '2026-12-19', { by: 'Amber' });
  assert.deepEqual([c.table, c.row.action, c.row.details], ['flora_care_log', 'ongoing_completed', { completed_on: '2026-12-19' }]);
  rows.flora_care_log.push(at(c, '2026-12-20T04:31:00Z')); // saved 22:31 Chicago: the recorded day is the tick day, not the UTC day
  assert.deepEqual(done(), { on: '2026-12-19', at: '2026-12-20T04:31:00Z', by: 'Amber' });
  rows.flora_care_log.push(at(Flora.make.log(P, 'note', 'misted'), '2026-12-20T05:00:00Z'), at(Flora.make.log(P, 'watered', 'Watered'), '2026-12-20T05:01:00Z'));
  assert.equal(done().on, '2026-12-19', 'later notes/waterings keep it');
  // a newer photo = new Ongoing care: cleared
  rows.flora_photos.push({ ...Flora.make.photo(P, 'x').row, taken_at: '2026-12-20T06:00:00Z' });
  assert.equal(done(), null);
  // completed again after that photo, then a newer Ongoing care record (e.g. re-tuned after a move): cleared
  rows.flora_care_log.push(at(Flora.make.completed(P, '2026-12-20'), '2026-12-20T07:00:00Z'));
  assert.equal(done().on, '2026-12-20');
  rows.flora_care_log.push(at(Flora.make.log(P, 'ongoing_care', null, { details: { text: 'new' } }), '2026-12-20T08:00:00Z'));
  assert.equal(done(), null);
  // a completion older than the current Ongoing care does not count
  rows.flora_care_log.push(at(Flora.make.completed(P, '2026-12-18'), '2026-12-18T07:00:00Z'));
  assert.equal(done(), null);
});
test("local day: an evening tick stays on the person's calendar day", () => {
  const tz = process.env.TZ;
  try {
    process.env.TZ = 'America/Chicago';
    assert.equal(Flora.localDay('2026-12-20T04:30:00Z'), '2026-12-19'); // 22:30 Dec 19 in Chicago
    const real = Flora.now; Flora.now = () => '2026-12-20T04:30:00.000Z';
    try { assert.equal(Flora.today(), '2026-12-19'); } finally { Flora.now = real; }
    process.env.TZ = 'Asia/Tokyo';
    assert.equal(Flora.localDay('2026-12-19T16:00:00Z'), '2026-12-20'); // 01:00 Dec 20 in Tokyo
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
});
test('device SQLite store: new actions accepted, append-only kept, per-person last room read back by SQL', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../sql/flora-device.sql', import.meta.url), 'utf8'));
  const ins = db.prepare('INSERT INTO flora (id, name, space_id, created_at) VALUES (?, ?, ?, ?)');
  const monstera = seed.plants.find(p => p.name === 'Monstera'), calathea = seed.plants.find(p => p.name === 'Calathea');
  for (const p of [monstera, calathea]) ins.run(p.id, p.name, p.space_id, p.photographed_at);
  const log = db.prepare('INSERT INTO flora_care_log (id, flora_id, action, note, details, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const rows = [
    Flora.make.log(calathea, 'selected', null, { details: { space_id: null } }, { by: 'Amber' }),
    Flora.make.log(calathea, 'watered', 'Watered', null, { by: 'Rahul' }),
    Flora.make.log(monstera, 'ongoing_care', null, { details: { text: 'x' } }, { by: 'Amber' }),
    Flora.make.log(monstera, 'general_notes', null, { details: { text: 'y' } }, { by: 'Amber' }),
    Flora.make.log(monstera, 'note', 'Wiped leaves', null, { by: 'Rahul' }),
    Flora.make.completed(monstera, '2026-12-18', { by: 'Amber' })
  ].map((r, i) => ({ ...r.row, created_at: '2026-12-18T1' + i + ':00:00Z' }));
  for (const r of rows) log.run(r.id, r.flora_id, r.action, r.note, JSON.stringify(r.details), r.created_by, r.created_at);
  assert.throws(() => db.exec("UPDATE flora_care_log SET note = 'x'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM flora_care_log'), /append-only/);
  // same rule as Flora.lastRoom / the cloud view flora_user_last_room
  const q = db.prepare(`SELECT l.created_by AS user_key, COALESCE(f.space_id, '') AS space_id, l.flora_id, l.action FROM flora_care_log l JOIN flora f ON f.id = l.flora_id
    WHERE l.created_by = ? AND l.action IN ('selected','note','photo','watered') ORDER BY l.created_at DESC LIMIT 1`);
  const a = q.get('Amber'), r = q.get('Rahul'), n = q.get('Nobody');
  assert.deepEqual({ ...a }, { user_key: 'Amber', space_id: '', flora_id: calathea.id, action: 'selected' }); // ongoing/general rows are not interactions
  assert.deepEqual({ ...r }, { user_key: 'Rahul', space_id: monstera.space_id, flora_id: monstera.id, action: 'note' }); // Living Room
  assert.equal(n, undefined);
  // and the JS fold reads the same rows back to the same answer
  const back = { flora_care_log: db.prepare('SELECT * FROM flora_care_log').all().map(x => ({ ...x, details: JSON.parse(x.details) })) };
  const st = Flora.fold(seed, back, spaces);
  assert.equal(Flora.lastRoom(back, 'Amber', st).plant_id, calathea.id);
  assert.equal(Flora.lastRoom(back, 'Rahul', st).space_id, monstera.space_id);
  assert.equal(st.byId[calathea.id].last_watered_on, Flora.localDay('2026-12-18T11:00:00Z'));
  assert.equal(st.byId[monstera.id].last_watered_on, null);
  assert.equal(st.byId[monstera.id].ongoing_done.on, '2026-12-18'); // ongoing_completed accepted and read back (it is after the ongoing_care row)
  assert.equal(Flora.lastRoom(back, 'Amber', st).plant_id, calathea.id); // a completion is not a last-room interaction (same rule as the cloud view)
  console.log('    SQLite last-room readback:', JSON.stringify({ Amber: { ...a }, Rahul: { ...r }, Nobody: n ?? null }));
});
