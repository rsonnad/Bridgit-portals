// Builds Shared Board from src/:
//   package/applet.json  the bridgit-template/1 package
//   web/index.html       the board page for bridgit.cc
//   agent/page.json      the bridgit-page/1 activity page a managing agent submits for the Android app
// Run: node portals/shared-board/package/build.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const dir = new URL('.', import.meta.url), require = createRequire(import.meta.url);
const src = n => readFileSync(new URL('src/' + n, dir), 'utf8');
const Settings = require('./src/settings.js'), Topology = require('./src/topology.js');
const tables = require('./src/tables.json'), orchestration = require('./src/flows.json'), topology = require('./src/topology.json');
const VERSION = '2.0.0';
const ABOUT = 'One notice board for your household: notes with video and audio that you can correct, remove and bring back, the same on every device signed in to your account and for the people you invite.';

// Whole-line comments and indentation are left out of the page.
const pack = js => js.replace(/^if \(typeof module !== 'undefined'\).*$/gm, '').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('//')).join('\n');
const web = src('template.html').replace('/*CSS*/', () => src('board.css').trim())
  .replace('/*PAGE*/', () => JSON.stringify({ about: ABOUT, version: VERSION, tables, orchestration, topology }).replace(/</g, '\\u003c'))
  .replace('/*JS*/', () => pack(['settings.js', 'flows.js', 'topology.js', 'store.js', 'host-records.js', 'boot.js', 'app.js'].map(src).join('\n')));

// What the board shows inside the Bridgit app: added and changed, newest first. View only, because 4.x draws no
// buttons that change data. The package's card and the activity page use the same three lists.
const sources = { notes: { table: 'board_notes', limit: 50 }, files: { table: 'board_media', limit: 50 }, changes: { table: 'board_changes', limit: 50 } };
const list = (source, label, detail, empty, more) => ({ type: 'timeline', items: { $source: source }, time: 'created_at', time_format: 'ago', label, detail, limit: 20, empty, ...more });
const lists = {
  notes: list('notes', 'title', 'body', 'No notes yet.'), files: list('files', 'name', 'media_type', 'No files yet.'),
  changes: list('changes', 'op', 'title', 'No changes yet.', { label_words: { edit: 'Changed', move: 'Moved', remove: 'Removed', restore: 'Restored', configure: 'Settings changed' } })
};

const pkg = {
  format: 'bridgit-template/1', id: 'shared-board', version: VERSION, kind: 'applet', name: 'Shared Board', summary: ABOUT,
  runtime: { adapter: 'bridgit.package.v1', applet_key: 'shared-board', status: 'installable_package', supports_dynamic_execution: false },
  // Settings belong to the board and are the same on every device, so none are per device: see ui.settings.
  config_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  defaults: {},
  observation_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  metrics: [],
  processing: { tables },
  permissions: {
    required: ['applet_data'], optional: [],
    remote: ['When you start the shared board or switch on Cloud copy, its notes, changes, video and audio are stored in your Bridgit account so your other devices and the people you invite can see them. Files count against your account’s storage.'],
    automatic_grants: false
  },
  lifecycle: {
    states: ['awaiting_owner', 'active', 'paused', 'removed'],
    start: 'The owner approves the package. The owner then starts the shared board on the web, or switches on Cloud copy on a device; both join the same board.',
    stop: 'Switching off Cloud copy stops that device from syncing. The shared board stays.',
    delete: 'Removing the applet removes the device’s own copy. The owner deletes the shared board and its files separately, with the agent API or by erasing the account.'
  },
  migration: { strategy: 'explicit_owner_opt_in', from: null, rules: ['1.0.0 was a reference example whose backend was never released, so there is no data to move.', 'A later edition may add columns and never removes or retypes one.', 'An edition that adds a permission waits for the owner.'], rollback: 'Install the earlier edition as an update.' },
  ui: {
    inputs: {},
    card: { title: 'Shared Board', sources, pieces: [{ type: 'text', text: 'Notes added' }, lists.notes, { type: 'text', text: 'Files added' }, lists.files, { type: 'text', text: 'Changes' }, lists.changes, { type: 'note', text: 'Open the board in a browser to change it.' }] },
    settings: { stored_in: 'board_changes, op "configure"', scope: 'The whole board', list: Settings.resolve(null).map(({ value, source, ...s }) => s) },
    orchestration, topology,
    portal: { include: 'always', tables: tables.map(t => t.id), actions: [] },
    practices: {
      contract: 'bridgit-practices/1', catalog: '1.0.0',
      review: {
        decision: 'no-new-practice',
        reason: 'Notes and changes are appended with ids made once, so a retry never adds twice; a stale edit is stopped and the typed text stays; saved is said only after read-back; removal asks first and notes can be brought back; waiting, refused, offline and signed-out states are separate.',
        practice_ids: ['GOV-001', 'GOV-002', 'UI-001', 'UI-002', 'UI-003', 'A11Y-001', 'A11Y-002', 'LAYOUT-001', 'TABLE-001', 'MEDIA-001', 'MEDIA-002', 'STATE-001', 'STATE-002', 'STATE-003', 'DATA-001', 'DATA-002', 'DATA-003', 'API-001', 'UPGRADE-003', 'PERF-001',
          'visible-review', 'capture-when-ready', 'frame-guidance', 'choose-before-work', 'prepare-before-presenting', 'stop-on-close', 'recover-save-failures', 'one-primary-action']
      },
      exceptions: []
    }
  },
  data_policy: {
    backend_default: 'device_only',
    device_only: { server_registration: false, uploads: false, remote_models: false, derived_telemetry: false, queue: false },
    scope: ['device_id', 'applet_instance_id'],
    sharing: { role: 'none', people: 'Your own signed-in devices. You can also invite people by email address to view or edit, and remove them again.' },
    retention: { local: 'Rows stay on the device for the package’s table limits.', server: 'Only once you start the shared board: notes, changes and who made them stay until you delete the board. A removed note stays in the history and can be brought back; a removed file is deleted.' },
    enable: 'Owner approval, then Start a shared board on the web or Cloud copy on a device. Neither happens by itself.',
    disable: 'Switch off Cloud copy on the device, or delete the shared board.',
    execution: 'No models and no paid calls. The board checks for changes while it is open; the Bridgit app syncs in the background when Cloud copy is on.'
  },
  assets: {}
};

// ---- the activity page for the Android app ----
const h = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const FAIL = { stop: 'it stops and shows why', wait: 'the change is kept and sent again', continue: 'it is noted and the rest goes on' };
const activity = {
  format: 'bridgit-page/1', id: 'shared-board', applet: 'shared-board', title: 'Shared Board',
  summary: 'What was added and changed on the board, newest first, and how the board is set up.',
  sources,
  blocks: [
    { type: 'header', title: 'Shared Board', text: 'Everything added or changed on this device’s copy, newest first. Open the board in a browser to change it.' },
    { type: 'section', title: 'Notes added' },
    lists.notes,
    { type: 'section', title: 'Files added' },
    lists.files,
    { type: 'section', title: 'Changes' },
    lists.changes,
    { type: 'section', title: 'Settings', collapsed: true },
    { type: 'rich_text', html: '<p>These are the package’s defaults. The board page shows the value in use, and lets you change it for every device.</p><ul>' + Settings.LIST.map(s => `<li><strong>${h(s.label)}</strong>: ${h(s.words ? s.words[s.def] : s.def === true ? 'On' : s.def)}</li>`).join('') + '</ul>' },
    { type: 'section', title: 'Devices', collapsed: true },
    { type: 'rich_text', html: Topology.svg('android') + '<ul>' + topology.nodes.map(n => `<li><strong>${h(n.kind)}</strong>: ${h(n.role)}. ${n.runs.map(h).join('. ')}. ${h(n.ready)}.</li>`).join('') + '</ul>' },
    { type: 'section', title: 'How it runs', collapsed: true },
    ...orchestration.map(f => ({ type: 'rich_text', html: `<h3>${h(f.label)}</h3><p>Starts when: ${f.triggers.map(h).join('; ')}.</p><ol>` + f.steps.map(s => `<li>${h(s.does)}. Needs: ${h(s.needs)}. If it fails, ${FAIL[s.on_failure]}.</li>`).join('') + `</ol><p>Keeps: ${h(f.keeps)}</p>` })),
    { type: 'buttons', items: [{ label: 'Refresh', do: { refresh: true } }] }
  ],
  states: { empty: 'Nothing yet.', stale: 'Last updated {ago}.' }, fresh_s: 3600
};

mkdirSync(new URL('../web/', dir), { recursive: true });
const put = (path, text) => { writeFileSync(new URL(path, dir), text); return Buffer.byteLength(text); };
const sizes = { 'package/applet.json': put('applet.json', JSON.stringify(pkg, null, 1) + '\n'), 'web/index.html': put('../web/index.html', web), 'agent/page.json': put('../agent/page.json', JSON.stringify(activity, null, 1) + '\n') };
for (const [name, bytes] of Object.entries(sizes)) console.log(name + ': ' + bytes + ' bytes');
