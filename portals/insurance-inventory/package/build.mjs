// Builds package/applet.json from src/design.mjs (settings, tables, flow, topology) and the page below.
// Run: node portals/insurance-inventory/package/build.mjs            writes applet.json
//      node portals/insurance-inventory/package/build.mjs --check    fails if applet.json is out of date
import { readFileSync, writeFileSync } from 'node:fs';
import { BUDGET, FLOWS, ORCHESTRATION, SETTINGS, SETTINGS_API, TABLES, TOPOLOGY, VERSION } from './src/design.mjs';

const source = path => ({ $source: path });
const money = (key, label) => ({ key, label, format: 'money', currency: 'USD' });
const each = (o, pick) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, pick(v)]));
const STATUS = { new: 'New', reading: 'Reading…', done: 'Done', failed: 'Couldn’t read' };

// ---- The page: inventory first, then history, then how the applet is set up -------------------------------------------
const camera = (id, label, room, style = 'plain') => ({ id, label, style, do: { camera: {
  table: 'photos', photo: 'photo', row: { status: 'new', room }, size: 'large', lens: 'back' } } });
// At phone width the portal gives each number column 28%, so a table shows at most two; the rest is in the row's detail.
const items = (group_by, extra) => ({ type: 'table', rows: source('items'), limit: 500, group_by, totals: ['new_usd', 'used_usd'],
  columns: [{ key: 'label', label: 'Item' }, money('new_usd', 'New, each'), money('used_usd', 'Used, each')],
  photo: { column: 'photo', box: 'box' }, owner_edit: true, owner_delete: true, ...extra });
const defaults = each(SETTINGS, s => s.default);
// In the section's own text: the portal hides every table's empty text while the whole applet is empty.
const DEFAULTS = `Unless changed: room worked out from each photo, up to ${defaults.items_per_photo} items a photo, up to ${defaults.photo_reads_per_day} photos a day, and a budget of $${BUDGET.day_usd} a day and $${BUDGET.month_usd} a month.`;

const pieces = [
  { type: 'header', eyebrow: 'Bridgit applet', text: 'Photograph your things, then create the inventory.' },
  { type: 'metrics', items: [
    { label: 'Photos', value: source('photos.count'), format: 'number' },
    { label: 'Items', value: source('items.count'), format: 'number' },
    { label: 'Read in the last run', value: source('reading.done'), format: 'number', empty: 'None yet' }] },
  { type: 'buttons', items: [camera('camera', 'Take photos', { $input: 'room' }, 'primary')] },
  { type: 'buttons', items: [camera('kitchen', 'Kitchen photos', 'kitchen'), camera('living', 'Living room photos', 'living room'),
    camera('bedroom', 'Bedroom photos', 'bedroom'), camera('garage', 'Garage photos', 'garage')] },
  { type: 'buttons', items: [{ id: 'create', label: 'Create inventory', style: 'primary', do: {
    flow: { $flow: 'read' }, for_each: source('photos'), only_if: { item: 'status', is_not: 'done' },
    with: { row: { $item: 'id' }, photo: { $item: 'photo' }, room: { $item: 'room' } }, max: 200, progress: 'Reading' } }] },
  { type: 'gallery', photos: source('photos'), photo: 'photo', caption: 'status', words: STATUS, caption_count: 'items', limit: 24, empty: 'No photos yet.' },
  { type: 'header', title: 'Items by category' },
  items('category', { marks: { insurable: { true: 'Insurable', false: 'Not insurable' } }, empty: 'Items appear here as photos are read.' }),
  { type: 'header', title: 'Items by room' },
  items('room', { empty: 'Rooms appear here as photos are read.' }),
  { type: 'buttons', items: [{ id: 'csv', label: 'Share CSV', style: 'plain', do: { step: { type: 'share', table: 'items', as: 'csv', title: 'Insurance inventory',
    columns: ['room', 'category', 'label', 'brand', 'model', 'quantity', 'condition', money('new_usd', 'New, each'), money('used_usd', 'Used, each'), 'insurable', 'note', 'confidence'] } } }] },
  { type: 'note', text: `Prices are a model’s estimates for one of each item, not an appraisal. Totals count one of each. For a set, open the item or the CSV for its Qty and multiply. Reading costs about half a cent a photo, within the applet’s budget ($${BUDGET.day_usd} a day unless you change it).` },
  { type: 'header', title: 'History', text: 'Every photo and how reading it went. Open one to change its room before it is read, or set it back to New to read it again.' },
  { type: 'table', rows: source('photos'), limit: 50, columns: [
    { key: 'taken_at', label: 'Taken', format: 'time' }, { key: 'status', label: 'Status', format: 'words', words: STATUS }, { key: 'room', label: 'Room' }, { key: 'tried_at', label: 'Last tried', format: 'time' }],
    photo: { column: 'photo' }, owner_edit: true, owner_delete: true, empty: 'No photos yet.' },
  { type: 'header', title: 'Settings', text: `${DEFAULTS} The newest row below is what the applet last used. Your agent changes settings with ${SETTINGS_API}.` },
  { type: 'table', rows: source('setup'), limit: 10, columns: [
    { key: 'since', label: 'Recorded', format: 'time' }, { key: 'room', label: 'Room for Take photos' }, { key: 'items_per_photo', label: 'Items per photo' },
    { key: 'photo_reads_per_day', label: 'Reads a day' }],
    empty: 'Nothing recorded yet.' },
  { type: 'buttons', items: [{ id: 'setup', label: 'Record current settings', style: 'plain', do: { flow: { $flow: 'note_setup' } } }] },
  { type: 'header', title: 'How it works', text: ORCHESTRATION.trigger },
  { type: 'text', text: ORCHESTRATION.steps.map((s, i) => `${i + 1}. ${s}`).join(' ') },
  { type: 'text', text: [...ORCHESTRATION.failures, ORCHESTRATION.state].join(' ') },
  { type: 'header', title: 'Devices it uses' },
  ...TOPOLOGY.slice(0, 2).map(device), { type: 'text', text: TOPOLOGY.slice(2).map(d => device(d).text).join(' ') },
];
function device(d) { return { type: 'text', text: `${d.name} (${d.role}): ${d.runs} ${d.link}` }; }
const buttonIds = pieces.filter(p => p.type === 'buttons').flatMap(p => p.items.map(b => b.id));

export const pkg = {
  format: 'bridgit-template/1',
  id: 'insurance-inventory',
  version: VERSION,
  kind: 'applet',
  name: 'Insurance inventory',
  summary: 'Photograph your things as fast as you like, room by room, then tap Create inventory. Each photo is read for every item: brand and model where it can, condition, what one would cost new and what it’s worth used, and whether it’s likely insurable. Grouped by category and by room with totals, ready to share as a CSV spreadsheet.',
  runtime: { adapter: 'bridgit.package.v1', applet_key: 'insurance-inventory', supports_dynamic_execution: false },
  config_schema: { type: 'object', properties: each(SETTINGS, s => s.schema), required: Object.keys(SETTINGS), additionalProperties: false },
  defaults,
  processing: { tables: TABLES, flows: FLOWS },
  budget: BUDGET,
  lifecycle: {
    states: ['ready', 'reading'],
    start: 'The owner taps Create inventory.',
    stop: 'Reading stops after the last new photo, on Cancel, or when the daily count or the budget is used up.',
    delete: 'Uninstall removes the applet’s tables and portal.',
  },
  migration: {
    strategy: 'explicit_owner_opt_in', from: '3.0.6',
    rules: ['Adds columns to photos and items and a new setup table. Saved rows keep their values; rows from before have no room until one is set.'],
    rollback: 'Reinstall an earlier approved version.',
  },
  data_policy: {
    backend_default: 'device_only',
    scope: ['device_id', 'applet_instance_id'],
    device_only: { server_registration: false, uploads: false, remote_models: true, derived_telemetry: false, queue: false },
    enable: 'Owner approval is required for hosted AI and portal sharing.',
    disable: 'Stop before serialization/enqueue; discard queued uploads; delete server content/config/grants and confirm deletion or show pending retry; preserve local records.',
    sharing: {
      creation: 'explicit_owner_invitation', scope: ['device_id', 'applet_instance_id'], role: 'viewer',
      acceptance: 'matching verified Google identity and explicit acceptance',
      revocation: 'every request rechecks active membership; private no-store images; resend invalidates prior token', expires_days: 7,
    },
    retention: { local: 'Photos and the items read from them stay on the phone for 10 years, up to 1000 photos and 1000 items; then the oldest go. The last 200 settings records are kept too.' },
    execution: 'Capture and keep inventory photos locally. Owner-approved inventory analysis sends selected photos to the hosted appraisal service.',
  },
  permissions: {
    required: ['camera', 'interactions', 'workflows', 'decisions'],
    optional: [],
    remote: ['A saved photo you choose goes to a cloud AI model (Gemini 3.8 Flash via OpenRouter) to identify belongings and estimate prices.'],
    automatic_grants: false,
  },
  ui: {
    inputs: each(SETTINGS, ({ label, help }) => ({ label, help })),
    practices: {
      contract: 'bridgit-practices/1', catalog: '1.0.0',
      review: {
        decision: 'no-new-practice',
        reason: 'A saved photo can be appraised using a paid remote model. Preserve the photo reference and the owner’s approval when updating the inventory. An unfinished reading leaves its photo New with the time it was tried.',
        practice_ids: ['GOV-001', 'MEDIA-001', 'DATA-001', 'DATA-003', 'UPGRADE-001', 'visible-review', 'capture-when-ready', 'frame-guidance',
          'choose-before-work', 'prepare-before-presenting', 'stop-on-close', 'recover-save-failures', 'one-primary-action', 'UI-002', 'UI-003',
          'A11Y-002', 'LAYOUT-001', 'UPGRADE-003'],
      },
    },
    portal: { include: 'always', tables: TABLES.map(t => t.id), actions: buttonIds },
    card: {
      title: 'Insurance inventory',
      sources: { photos: { table: 'photos', limit: 500 }, items: { table: 'items', limit: 500 }, setup: { table: 'setup', limit: 10 }, reading: { batch: 'create' } },
      states: { empty: 'No photos yet. Tap Take photos, or a room, and photograph your things, as many and as fast as you like.' },
      pieces,
    },
  },
};

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  const file = new URL('applet.json', import.meta.url), out = JSON.stringify(pkg, null, 1) + '\n';
  if (process.argv.includes('--check')) {
    if (readFileSync(file, 'utf8') !== out) { console.error('applet.json is out of date: run build.mjs'); process.exitCode = 1; }
  } else writeFileSync(file, out);
  console.log(`applet.json: ${Buffer.byteLength(out)} bytes; card: ${Buffer.byteLength(JSON.stringify(pkg.ui.card))} of 16384 bytes, ${pieces.length} of 24 pieces, ${buttonIds.length} of 8 portal buttons`);
}
