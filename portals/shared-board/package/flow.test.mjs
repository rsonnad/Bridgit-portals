// Shared Board: the declared flows, the data layer, the agent API and the package, against an in-memory journal.
// Run: node --test portals/shared-board/package/
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { journal, memoryStore } from './test/journal.mjs';
import { openBoard, run as cli } from '../agent/board.mjs';
const require = createRequire(import.meta.url);
const Board = require('./src/store.js'), Flows = require('./src/flows.js'), Settings = require('./src/settings.js'), Topology = require('./src/topology.js');
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8'), pkg = JSON.parse(read('applet.json'));

const as = (j, who, store = memoryStore()) => openBoard({ token: 't', base: '', store, fetch: j.fetchAs(who) });
async function started() { const j = journal(), a = await as(j, 'a@example.org'); assert.equal((await a.turnOn()).state, 'saved'); return { j, a, b: await as(j, 'a@example.org') }; }
const titles = b => b.state.notes.map(n => n.title);

test('a new account is told there is no board; starting one twice gives the same board', async () => {
  const j = journal(), a = await as(j, 'a@example.org');
  assert.equal(a.loadError.code, 'no_board'); assert.equal(a.loaded, false);
  assert.equal((await a.addNote({ title: 'x' })).state, 'stopped'); assert.equal(a.host.waiting().length, 0, 'nothing is kept for a board that does not exist');
  await a.turnOn(); await a.turnOn(); assert.equal(j.scopes.length, 1); assert.equal(a.loadError, null);
});

test('notes are added, corrected, moved, removed and brought back; the other device sees each and the history keeps all', async () => {
  const { a, b } = await started();
  const one = await a.addNote({ title: 'Load-in', body: '4pm' }), two = await a.addNote({ title: 'Doors' }), three = await a.addNote({ title: 'Close' });
  assert.deepEqual([one.state, one.run.steps.map(s => s.state).join()], ['saved', 'done,done,done,done,done']);
  await b.open(); assert.deepEqual(titles(b), ['Load-in', 'Doors', 'Close']);
  await b.editNote(one.uid, { body: '3:30pm' }); await b.moveNote(three.uid, -1); await b.moveNote(three.uid, -1); await b.removeNote(two.uid);
  await a.open(); assert.deepEqual(titles(a), ['Close', 'Load-in']); assert.equal(a.state.byUid[one.uid].body, '3:30pm');
  assert.equal(a.state.byUid[one.uid].author, 'a@example.org');
  assert.equal((await a.moveNote(three.uid, -1)).message, 'It is already first.');
  await a.restoreNote(two.uid); assert.deepEqual(titles(a), ['Close', 'Load-in', 'Doors']);
  assert.deepEqual(a.state.history.map(h => h.op), ['restore', 'remove', 'move', 'move', 'edit', 'add', 'add', 'add']);
  assert.deepEqual(a.state.byUid[one.uid].versions.map(v => v.body), ['4pm', '3:30pm']);
});

test('notes added at once share a place: moving one numbers the list again', async () => {
  const { a } = await started();
  for (const t of ['A', 'B', 'C']) await a.addNote({ title: t, position: 1 });
  const before = titles(a), last = a.state.notes[2];
  assert.equal((await a.moveNote(last.uid, -1)).state, 'saved');
  assert.deepEqual(titles(a), [before[0], before[2], before[1]]);
});

test('a stale edit is stopped with the other text; edits of different fields both stay', async () => {
  const { a, b } = await started(), n = await a.addNote({ title: 'T', body: 'one' }); await b.open();
  const base = b.state.byUid[n.uid].last;
  await a.editNote(n.uid, { body: 'from a' }, { base });
  const r = await b.editNote(n.uid, { body: 'from b' }, { base });
  assert.deepEqual([r.state, r.code, r.error.theirs.body], ['stopped', 'revision_conflict', 'from a']);
  assert.equal((await b.editNote(n.uid, { title: 'T2' }, { base })).state, 'saved', 'another field is no clash');
  assert.equal((await b.editNote(n.uid, { body: 'from b' }, { base, force: true })).state, 'saved');
  await a.open(); assert.deepEqual([a.state.byUid[n.uid].title, a.state.byUid[n.uid].body], ['T2', 'from b']);
  assert.deepEqual(a.state.byUid[n.uid].conflicts, {}, 'the writer had seen both versions');
});

test('two people edit while apart: both devices show the same text, offer the other, and one choice settles it', async () => {
  const { j, a, b } = await started(), n = await a.addNote({ body: 'start' }); await b.open();
  j.offline = true;
  const x = await a.editNote(n.uid, { body: 'A' }), y = await b.editNote(n.uid, { body: 'B' });
  assert.deepEqual([x.state, y.state, x.run.steps[1].state], ['waiting', 'waiting', 'skipped']); assert.match(x.message, /kept on this device/);
  j.offline = false; await a.open(); await b.open(); await a.open();
  const na = a.state.byUid[n.uid], nb = b.state.byUid[n.uid];
  assert.equal(na.body, nb.body); assert.equal(new Set([na.body, na.conflicts.body.other.value]).size, 2);
  await b.editNote(n.uid, { body: na.conflicts.body.other.value }, { base: nb.last }); await a.open();
  assert.deepEqual(a.state.byUid[n.uid].conflicts, {}); assert.equal(a.state.byUid[n.uid].body, na.conflicts.body.other.value);
});

test('offline and lost replies: nothing is called saved, nothing is lost, nothing is added twice', async () => {
  const { j, a } = await started();
  j.offline = true; const w = await a.addNote({ title: 'offline' });
  assert.equal(w.state, 'waiting'); assert.equal(a.state.notes[0].waiting, true); assert.equal(a.describe().status.waiting, 1);
  j.offline = false; j.loseReply = 1; await a.open(); await a.open();
  assert.equal(j.scopes[0].changes.length, 1); assert.equal(a.state.notes[0].waiting, false); assert.equal(a.describe().status.waiting, 0);
  j.loseReply = 1; const r = await a.addNote({ title: 'reply lost' }); assert.equal(r.state, 'waiting');
  await a.addNote({ title: 'next' }); assert.deepEqual(titles(a), ['offline', 'reply lost', 'next']); assert.equal(j.scopes[0].changes.length, 3);
});

test('sent but not read back: still shown and kept as waiting; a change thought refused but stored is not reported', async () => {
  const { j, a } = await started(), push = a.host.push; let off = false;
  j.dropReads = () => off; a.host.push = async () => { await push(); off = true; };
  const r = await a.addNote({ title: 'half way' }); assert.deepEqual([r.state, titles(a), a.host.waiting().length, j.scopes[0].changes.length], ['waiting', ['half way'], 1, 1]);
  off = false; a.host.push = push; await a.open(); assert.deepEqual([a.host.waiting().length, a.state.notes[0].waiting], [0, false]);
  assert.equal((await a.addNote({ title: 'after' })).state, 'saved'); assert.equal(j.scopes[0].changes.length, 2);
});

test('a failed load is not an empty board, and later failures keep the notes', async () => {
  const { j, a } = await started(); await a.addNote({ title: 'kept' });
  j.offline = true; const cold = await as(j, 'a@example.org');
  assert.deepEqual([cold.loaded, cold.loadError.code, cold.describe().status.state], [false, 'offline', 'unavailable']);
  await a.open(); assert.equal(a.loaded, true); assert.deepEqual(titles(a), ['kept']);
  assert.equal((await as(journal(), null)).loadError.code, 'signed_out');
});

test('refused changes are held with a reason and never block the others', async () => {
  const { j, a } = await started();
  j.offline = true; await a.addNote({ title: 'good 1' }); const bad = a.host.keep('board_notes', Board.uuid(), { nope: 1 }); await a.addNote({ title: 'good 2' });
  j.offline = false; await a.open();
  assert.deepEqual(titles(a), ['good 1', 'good 2']); assert.equal(a.host.held().length, 1); assert.match(a.host.status(bad).message, /^Not saved/);
  a.host.discardHeld(); assert.equal(a.describe().status.held, 0);
});

test('people: an editor can change the board, a viewer cannot, and a removed person loses it', async () => {
  const { j, a } = await started(); await a.addNote({ title: 'hello' });
  await a.host.setMember('b@example.org', 'editor'); await a.host.setMember('c@example.org', 'viewer');
  const b = await as(j, 'b@example.org'), c = await as(j, 'c@example.org');
  await b.addNote({ title: 'from b' }); await a.open(); assert.deepEqual(a.state.notes.map(n => n.author), ['a@example.org', 'b@example.org']);
  await c.open(); const r = await c.addNote({ title: 'no' }); assert.deepEqual([r.state, r.code, c.host.waiting().length], ['stopped', 'read_only', 0]); assert.equal(c.state.notes.length, 2);
  j.offline = true; await b.addNote({ title: 'written before' }); j.offline = false;
  await a.host.setMember('b@example.org', 'editor'); await b.open();
  assert.equal(b.host.held()[0].reason, 'grant_changed', 'a change written under an old invitation is not sent under a new one');
  await b.turnOn(); assert.deepEqual(b.describe().status.boards.map(x => x.role), ['owner']);
  const store = memoryStore(), both = await as(j, 'b@example.org', store); assert.deepEqual([both.describe().status.role, both.describe().status.boards.length, both.state.notes.length], ['owner', 2, 0], 'your own board opens first');
  both.host.choose(j.scopes[0].id); const chosen = await as(j, 'b@example.org', store); assert.deepEqual([chosen.describe().status.role, chosen.state.notes.length], ['editor', 2]);
  await a.host.removeMember('b@example.org'); await chosen.open(); assert.equal(chosen.loadError.code, 'access_ended');
  const wrong = await chosen.addNote({ title: 'for the shared board' }); assert.deepEqual([wrong.state, j.scopes[1].changes.length], ['stopped', 0], 'nothing goes to another board');
  chosen.host.choose(null); await chosen.open(); assert.equal(chosen.describe().status.role, 'owner');
});

test('files: checked, stored, removed with their bytes; a file that is gone says so', async () => {
  const { j, a, b } = await started(), n = await a.addNote({ title: 'Cue' }), f = (o = {}) => ({ name: 'cue.mp3', media_type: 'audio/mpeg', size: 3, bytes: new Uint8Array([1, 2, 3]), ...o });
  for (const [bad, code] of [[f({ media_type: 'image/png' }), 'invalid_media_type'], [f({ size: 0 }), 'empty_file'], [f({ size: 31 * 1048576 }), 'file_too_large']]) assert.equal((await a.attach(n.uid, bad)).code, code);
  assert.equal(Object.keys(j.scopes[0].files).length, 0);
  assert.equal((await a.attach(n.uid, f())).state, 'saved'); await b.open();
  const m = b.state.byUid[n.uid].media[0]; assert.deepEqual([m.name, m.size_bytes, m.gone], ['cue.mp3', 3, false]);
  assert.equal((await b.detach(m.uid)).state, 'saved'); assert.equal(Object.keys(j.scopes[0].files).length, 0); assert.equal(b.state.byUid[n.uid].media.length, 0);
  // the Android app deletes the bytes and leaves the row; a file added there names no note
  await a.attach(null, f()); await b.open(); const id = b.state.loose[0].file; delete j.scopes[0].files[id]; await b.open(); assert.equal(b.state.loose[0].gone, true);
  // an editor may hide a file someone else added, and is told it is still stored
  await a.attach(n.uid, f()); await a.host.setMember('b@example.org', 'editor'); const e = await as(j, 'b@example.org');
  const r = await e.detach(e.state.byUid[n.uid].media[0].uid); assert.equal(r.state, 'saved'); assert.match(r.message, /still stored/);
  // a web address that doesn't forward files yet
  j.noFiles = true; await b.open(); assert.equal(b.describe().status.files_available, false); assert.equal((await b.attach(n.uid, f())).state, 'stopped');
});

test('settings: board-wide, checked, with their source; null goes back to the default', async () => {
  const { a, b } = await started();
  assert.equal((await a.configure({ refresh_s: 60, board_name: 'Kitchen' })).state, 'saved'); await b.open();
  assert.deepEqual(b.settings.filter(s => s.source === 'board').map(s => [s.key, s.value]), [['board_name', 'Kitchen'], ['refresh_s', 60]]);
  for (const bad of [{ refresh_s: 5 }, { refresh_s: '60' }, { nope: 1 }, { nope: null }, {}, { sort: 'x' }, { attachments: 'yes' }, { board_name: ' ' }]) assert.equal((await a.configure(bad)).state, 'stopped', JSON.stringify(bad));
  await b.configure({ refresh_s: null, attachments: false }); await a.open(); assert.equal(a.value('refresh_s'), 30);
  assert.equal((await a.attach(null, { name: 'x', media_type: 'audio/mpeg', size: 1, bytes: new Uint8Array(1) })).code, 'attachments_off');
});

test('limits: an empty note, long text, and text that is small in letters but too big to store', async () => {
  const { a } = await started();
  assert.equal((await a.addNote({ title: ' ', body: '' })).code, 'empty'); assert.equal((await a.addNote({ body: 'x'.repeat(2001) })).code, 'too_long');
  assert.equal((await a.addNote({ body: 'x'.repeat(2000) })).state, 'saved');
  assert.equal((await a.addNote({ body: '漢'.repeat(2000) })).code, 'row_too_large'); assert.equal(a.host.waiting().length, 0);
});

test('orchestration: the runner follows the definition, and every declared step has exactly one handler', async () => {
  const flow = Flows.get('remove_file'), r = Flows.runner(), h = Object.fromEntries(flow.steps.map(s => [s.id, async () => {}]));
  await assert.rejects(r.run('remove_file', 't', { ...h, extra: async () => {} }), /declares no step extra/);
  const { send, ...less } = h; await assert.rejects(r.run('remove_file', 't', less), /send has no handler/);
  await assert.rejects(r.run('device_sync', 't', {}), /to run here/);
  const wait = await r.run('remove_file', 't', { ...h, send: async () => { throw new Error('offline'); } });
  assert.deepEqual([wait.state, wait.steps.map(s => s.state)], ['waiting', ['done', 'failed', 'not_run', 'not_run']]);
  const partial = await r.run('remove_file', 't', { ...h, delete_bytes: async () => { throw new Error('no'); } }); assert.deepEqual([partial.state, partial.partial], ['done', 'no']);
  for (const f of Flows.LIST) { assert(f.triggers.length && f.keeps, f.id); for (const s of f.steps) assert(s.does && s.needs && ['stop', 'wait', 'continue'].includes(s.on_failure), f.id + '.' + s.id); }
  const ids = Topology.NODES.map(n => n.id); for (const l of Topology.LINKS) assert(ids.includes(l.from) && ids.includes(l.to) && l.carries && l.proves);
});

test('agent command line: reads and changes everything, and refuses a clash', async () => {
  const j = journal(), store = memoryStore(), go = (...a) => cli(a, { token: 't', base: '', store, fetch: j.fetchAs('a@example.org') });
  await go('start'); const n = await go('add', '--title', 'Milk', '--color', 'blue');
  const [note] = await go('notes'); assert.deepEqual([note.title, note.color], ['Milk', 'blue']);
  await go('set', 'refresh_s=45', 'attachments=false'); assert.deepEqual((await go('settings')).filter(s => s.source === 'board').map(s => s.value), [45, false]);
  await go('edit', n.uid, '--body', 'two'); assert.equal((await go('edit', n.uid, '--body', 'three', '--base', '')).code, 'revision_conflict');
  await go('unset', 'attachments'); await go('remove', n.uid); await go('restore', n.uid);
  await go('invite', 'b@example.org', 'viewer'); assert.equal((await go('people')).length, 1);
  const d = await go('describe'); assert.deepEqual([d.here, d.status.role, d.orchestration.length, d.topology.nodes.length], ['agent', 'owner', 6, 5]);
  await assert.rejects(go('delete-board'), /--confirm delete/); await assert.rejects(go('nonsense'), /No command/);
});

test('package: three append-only tables, settings, flows and devices in the manifest; built files are current', () => {
  assert.deepEqual(pkg.processing.tables.map(t => t.id), Board.TABLES); assert.equal(pkg.processing.tables[1].columns.file.type, 'file');
  assert.equal(pkg.data_policy.backend_default, 'device_only'); assert(pkg.permissions.remote.length);
  assert.deepEqual(pkg.ui.settings.list.map(s => s.key), Settings.LIST.map(s => s.key));
  assert.deepEqual(pkg.ui.orchestration, Flows.LIST); assert.deepEqual(pkg.ui.topology.nodes, Topology.NODES);
  const files = ['applet.json', '../web/index.html', '../agent/page.json'], before = files.map(read);
  execFileSync(process.execPath, [fileURLToPath(new URL('build.mjs', import.meta.url))]);
  assert.deepEqual(files.map(read), before, 'run build.mjs and commit the result');
  assert.doesNotMatch(before[1], /https?:\/\/(?!www\.w3\.org)/, 'the page calls only its own address');
});
