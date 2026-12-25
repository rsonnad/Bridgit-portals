// Builds Event Registry from src/:
//   web/index.html, web/app.js  the page for bridgit.cc (host-web.js); bridgit.cc allows no inline scripts
//   package/card.html           the phone card (host-bridgit.js), also inside applet.json
//   package/orchestration.json  the flows and topology that src/flow.js runs, also inside applet.json
//   package/applet.json         the bridgit-template/1 package
// Run: node portals/event-registry/package/build.mjs          (--check compares without writing)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const dir = new URL('.', import.meta.url), require = createRequire(import.meta.url), check = process.argv.includes('--check');
const src = n => readFileSync(new URL('src/' + n, dir), 'utf8');
const Flow = require('./src/flow.js');
globalThis.Flow = Flow; globalThis.Registry = require('./src/registry.js');
const { SETTINGS } = require('./src/applet.js');
const VERSION = '1.1.1';

// Comment lines, indentation and the Node export lines stay out of the pages.
const js = names => names.map(src).join('\n').split('\n').filter(l => !/^\s*\/\/|^if \(typeof module/.test(l)).map(l => l.trimStart()).filter(Boolean).join('\n');
const page = (html, names) => src(html).replace('/*CSS*/', () => src('registry.css')).replace('/*JS*/', () => js(names));
const web = page('page.html', []), webJs = js(['registry.js', 'flow.js', 'applet.js', 'host-web.js', 'ui.js', 'app.js']) + '\n';
const card = page('card.html', ['flow.js', 'host-bridgit.js', 'ui.js', 'card.js']);
const orchestration = JSON.stringify({ format: 'event-registry-orchestration/1', flows: Flow.DEFS, topology: Flow.TOPOLOGY }, null, 1) + '\n';

const col = (type, label, description, more) => ({ type, label, ...(description ? { description } : {}), ...more });
const uid = col('text', 'Record id', 'UUID made where the row was written; the key in the shared backend.');
const tables = [
  { id: 'registry_changes', label: 'Changes', keep_days: 3650, max_rows: 5000, columns: { uid,
    op: col('choice', 'Change', '', { options: ['put', 'delete'] }), kind: col('choice', 'Kind', '', { options: ['types', 'groups', 'endpoints', 'subscriptions'] }),
    item: col('text', 'Item', 'The id, for example door.opened@1.'),
    value: col('json', 'Value', 'The complete item for a put, as PUT /v1/orchestration/{kind}/{item} takes it in "value". Empty for a delete.'),
    reason: col('text', 'Reason'), state: col('choice', 'State', '', { options: ['waiting', 'applying', 'unconfirmed', 'applied', 'declined', 'withdrawn', 'failed'] }),
    outcome: col('text', 'Outcome'), base_revision: col('integer', 'Proposed at revision'), result_revision: col('integer', 'Applied at revision'),
    proposed_at: col('time', 'Proposed'), decided_at: col('time', 'Decided') } },
  { id: 'registry_checks', label: 'Checks', keep_days: 3650, max_rows: 5000, columns: { uid, checked_at: col('time', 'Checked'), revision_seen: col('integer', 'Revision'),
    state: col('choice', 'Result', '', { options: ['ok', 'attention', 'empty'] }), problems: col('integer', 'Problems'), types: col('integer', 'Event types'), groups: col('integer', 'Groups'),
    endpoints: col('integer', 'Endpoints'), subscriptions: col('integer', 'Subscriptions'), mark: col('text', 'Mark', 'Revision and problem codes. A new row is written when this differs.') } },
  { id: 'registry_settings', label: 'Settings', keep_days: 3650, max_rows: 50, columns: { uid, name: col('text', 'Setting', 'A name from config_schema.'), value: col('text', 'Value', 'The value as JSON, checked against config_schema.') } }
];
const schema = Object.fromEntries(Object.entries(SETTINGS).map(([k, { default: _d, label: _l, help: _h, ...s }]) => [k, s]));
const asset = (media_type, text) => ({ media_type, text, sha256: createHash('sha256').update(text, 'utf8').digest('hex') });

const pkg = {
  format: 'bridgit-template/1', id: 'event-registry', version: VERSION, kind: 'applet', name: 'Event Registry',
  summary: 'See and manage what your applets and devices tell each other: event types, endpoints, subscriptions and recent activity.',
  runtime: { adapter: 'bridgit.package.v1', applet_key: 'event-registry', supports_dynamic_execution: false },
  config_schema: { type: 'object', properties: schema, required: Object.keys(schema), additionalProperties: false },
  defaults: Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.default])),
  processing: { tables },
  permissions: { required: ['applet_data'], optional: [], automatic_grants: false,
    remote: ['Proposed changes, check results and settings are stored in your Bridgit account’s shared backend, so your other devices and the web page see them.',
      'The web page reads your account’s event registry, recent activity and linked devices with your Google sign-in, and changes the registry only when you approve a change.'] },
  lifecycle: { states: ['awaiting_owner', 'active', 'paused', 'removed'],
    start: 'The owner adds it to My applets. Shared mode on one device turns on saved settings, proposals and history.',
    stop: 'It works only while the page is open. Events keep flowing without it.',
    delete: 'Removing the applet leaves event types, endpoints and subscriptions as they are. The owner deletes its saved records on the web page of the shared backend.' },
  migration: { strategy: 'explicit_owner_opt_in', from: null, rules: ['Version 1.0.0 was a page layout without a package or records, so there is nothing to move.', 'A revision only adds tables or columns to the shared schema.'], rollback: 'Remove the applet. The registry itself does not change.' },
  data_policy: { backend_default: 'shared', scope: ['owner_account', 'package_id'],
    shared: { tables: tables.map(t => t.id), members: 'owner_account', retire: 'tombstone', offline: 'refuse' },
    enable: 'Owner approval, then shared mode on for this applet on one device.',
    disable: 'Turning shared mode off takes that device out. The registry still opens on the web, without saved settings or history.',
    sharing: { role: 'none', people: 'The owner’s linked devices and web sign-in.' },
    retention: { shared: 'Changes, checks and settings stay until the owner deletes them. The account service keeps its own activity for 7 days.' },
    execution: 'Runs in the web page, the phone card and the managing agent’s command line. No models and no background work.' },
  ui: {
    inputs: Object.fromEntries(Object.entries(SETTINGS).map(([k, { label, help }]) => [k, { label, ...(help ? { help } : {}) }])), card: { title: 'Event Registry', asset: 'card.html', data: {} },
    portal: { include: 'always', tables: tables.map(t => t.id), actions: [] },
    practices: { contract: 'bridgit-practices/1', catalog: '1.0.0',
      review: { decision: 'no-new-practice',
        reason: 'Changes carry the expected revision, are applied only after the owner approves the exact change and effect shown, and count as applied only after read-back. Tables sort on every data column. Failed saves are named and keep the result on screen.',
        practice_ids: ['GOV-001', 'UI-001', 'UI-002', 'UI-003', 'A11Y-001', 'A11Y-002', 'LAYOUT-001', 'TABLE-001', 'TABLE-002', 'DATA-001', 'DATA-002', 'DATA-003', 'API-001', 'STATE-003', 'one-primary-action', 'recover-save-failures', 'UPGRADE-003'] },
      exceptions: [{ id: 'event-registry-custom-card-1-1-0', practice: 'UI-001', target: '/assets/card.html',
        reason: 'The card shows flows step by step and the device topology, which managed components do not draw.',
        alternative: 'Move to managed components when they can draw steps and topology.',
        acceptance: ['Check the card and page in light and dark, by keyboard, at 320, 768 and 1280 px.'], review_on: 'next change to the card' }] }
  },
  assets: { 'card.html': asset('text/html', card), 'orchestration.json': asset('application/json', orchestration) }
};
const packed = JSON.stringify(pkg, null, 1) + '\n';
if (Buffer.byteLength(card) > 49152 || Buffer.byteLength(JSON.stringify(pkg)) > 131072) throw new Error('Over the package limits (card 48 KB, package 128 KB).');
let stale = 0;
for (const [path, text] of [['card.html', card], ['orchestration.json', orchestration], ['applet.json', packed], ['../web/index.html', web], ['../web/app.js', webJs]]) {
  const file = new URL(path, dir);
  if (!check) writeFileSync(file, text);
  else if (!existsSync(file) || readFileSync(file, 'utf8') !== text) { stale++; console.error(path + ' is out of date: run build.mjs'); }
}
process.exitCode = stale ? 1 : 0;
console.log(`card ${Buffer.byteLength(card)} bytes, package ${Buffer.byteLength(packed)}, page ${Buffer.byteLength(web) + Buffer.byteLength(webJs)}`);
