// Builds the Flora portal from src/ + ../data:
//   package/card.html   — the Bridgit card (host-bridgit adapter), embedded in applet.json
//   package/applet.json — the bridgit-template/1 package (tables, permissions, card asset + SHA-256)
//   web/index.html      — the same UI with the web adapter (temporary public host)
//   records/index.html  — the same UI on the Bridgit cloud record journal
// Run: node portals/flora/package/build.mjs [--alpacapps ~/workspace/alpacapps]
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const dir = new URL('.', import.meta.url);
const src = n => readFileSync(new URL('src/' + n, dir), 'utf8');
const data = n => readFileSync(new URL('../data/' + n, dir), 'utf8');
const VERSION = '1.0.0';

const seed = JSON.parse(data('plants.json'));
const spaces = JSON.parse(data('spaces.json'));
const safe = o => JSON.stringify(o).replace(/</g, '\\u003c');
const core = ['store.js', 'prescription.js', 'diagrams.js'].map(src).join('\n');

function page(hostFile, pre = '') {
  const js = [`var SEED=${safe(seed)};`, `var SPACES=${safe(spaces)};`, pre, core, src(hostFile), src('app.js')].join('\n')
    .replace(/^if \(typeof module !== 'undefined'\).*$/gm, '');
  return src('template.html').replace('/*CSS*/', () => src('flora.css')).replace('/*JS*/', () => js);
}

const card = page('host-bridgit.js');
writeFileSync(new URL('card.html', dir), card);
mkdirSync(new URL('../web/', dir), { recursive: true });
writeFileSync(new URL('../web/index.html', dir), page('host-web.js', "var FLORA_PHOTO_BASE='../data/img/';"));

const i = process.argv.indexOf('--alpacapps');
if (i > 0) {
  const out = join(process.argv[i + 1], 'flora/plantcare');
  writeFileSync(join(out, 'index.html'), page('host-web.js', "var FLORA_PHOTO_BASE='img/';"));
  writeFileSync(join(out, 'plants.json'), JSON.stringify(seed, null, 1) + '\n');
  writeFileSync(join(out, 'spaces.json'), JSON.stringify(spaces, null, 1) + '\n');
  const img = new URL('../data/img/', dir);
  for (const f of readdirSync(img)) copyFileSync(new URL(f, img), join(out, 'img', f));
  console.log('alpacapps web host updated:', out);
}

const text = (label, description) => ({ type: 'text', label, ...(description ? { description } : {}) });
const time = label => ({ type: 'time', label });
const uid = text('Record id', 'UUID made on the device; the sync key shared with the cloud store.');
const plantRef = text('Plant', 'uid of the flora row.');
const tables = [
  { id: 'flora', label: 'Plants', keep_days: 3650, max_rows: 1000, columns: {
    uid, name: text('Name'), species: text('Species'), headline: text('Headline'), photo_url: text('First photo'),
    source_photo: text('Seed photo'), space_id: text('Space'), light_note: text('Light'), water_frequency: text('Watering'),
    remind_email: text('Reminder email'), created_by: text('Added by'), created_at: time('Added') } },
  { id: 'flora_photos', label: 'Photos', keep_days: 3650, max_rows: 5000, columns: {
    uid, flora_id: plantRef, photo_url: { type: 'photo', label: 'Photo' },
    source: { type: 'choice', label: 'Source', options: ['user', 'camera', 'system'] },
    added_by_name: text('Added by'), taken_at: time('Taken'), is_current: { type: 'boolean', label: 'Current' }, note: text('Note'), created_at: time('Recorded') } },
  { id: 'flora_care_log', label: 'Care log', keep_days: 3650, max_rows: 10000, columns: {
    uid, flora_id: plantRef,
    action: { type: 'choice', label: 'Action', options: ['note', 'problem', 'photo', 'watered', 'moved', 'checked', 'treated', 'camera_check', 'reassess_requested', 'prescription', 'identified', 'light_note', 'settings'] },
    note: text('Note'), problem_flag: { type: 'boolean', label: 'Problem' }, photo_url: { type: 'photo', label: 'Photo' },
    details: { type: 'json', label: 'Details', description: 'Prescription text and the previous one, photo-check findings, identification, settings, and for a move {from_space_id, to_space_id}. No images.' },
    created_by: text('By'), created_at: time('When') } }
];

const pkg = {
  format: 'bridgit-template/1',
  id: 'flora',
  version: VERSION,
  kind: 'applet',
  name: 'Plant Care',
  summary: 'Look after the houseplants while you walk around: a photo and a note, in seconds, one-handed. Each plant gets a Prescription for Care that is reassessed from every new photo, a timelapse of its photos, and a Learn More page. Every note, symptom, photo, watering and move is kept as an append-only record.',
  runtime: { adapter: 'bridgit.package.v1', applet_key: 'flora', supports_dynamic_execution: false },
  config_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  defaults: {},
  processing: { tables },
  budget: { limits: [{ id: 'day', usd: 0.5, per: 'day' }, { id: 'month', usd: 5, per: 'month' }] },
  permissions: {
    required: ['camera', 'camera.snapshot', 'captures', 'applet_data', 'interactions', 'find_crop'],
    optional: [],
    remote: ['Each new plant photo is sent once to the cloud image finder to list visible problems (and, for a new plant, its common name). Seed plant photos load from alpacaplayhouse.com.'],
    automatic_grants: false
  },
  lifecycle: {
    states: ['awaiting_owner', 'active', 'paused', 'removed'],
    start: 'The owner approves the package once on the phone; the phone creates the card and its three tables.',
    stop: 'Nothing runs in the background: the camera opens only when a photo button is tapped.',
    delete: 'Remove deletes the card, its tables and its permissions.'
  },
  migration: { strategy: 'explicit_owner_opt_in', from: null, rules: ['A revision that adds a permission waits for the owner.', 'Tables are append-only; a revision never rewrites earlier rows.'], rollback: 'Install the earlier revision as an update.' },
  data_policy: {
    backend_default: 'device_only',
    device_only: { server_registration: false, uploads: false, remote_models: true, derived_telemetry: false, queue: false },
    scope: ['device_id', 'applet_instance_id'],
    enable: 'Owner approval on the phone. Publishing the applet\u2019s page to the web is a separate owner approval.',
    disable: 'Pause or Remove on the phone. Records stay on the phone until Remove.',
    sharing: { role: 'none', people: 'Records stay on this phone. Insert-only sync to the shared Flora store (Supabase) is designed but needs a Bridgit sync channel and a separate owner approval.' },
    retention: { local: 'Plants, photos and the care log (moves included) are kept on the phone for 10 years; nothing is overwritten.' },
    execution: 'Runs on the phone. A photo look uses the phone’s cloud image finder once per new photo; prescriptions are composed on the phone from the plant’s care, its space, its light note and that look.'
  },
  ui: {
    inputs: {},
    card: { title: 'Plant Care', asset: 'card.html', data: {} },
    portal: { include: 'always', tables: ['flora', 'flora_photos', 'flora_care_log'], actions: [] },
    practices: {
      contract: 'bridgit-practices/1',
      catalog: '1.0.0',
      review: {
        decision: 'no-new-practice',
        reason: 'Append-only declared tables with device-made UUIDs; a save is reported only after the row is read back. Camera opens only on tap.',
        practice_ids: ['GOV-001', 'TABLE-001', 'DATA-001', 'DATA-003', 'MEDIA-001', 'recover-save-failures', 'UI-001']
      },
      exceptions: [{
        id: 'flora-custom-card-1-0-0', practice: 'UI-001', target: '/assets/card.html',
        reason: 'The custom card combines per-plant quick notes, photo capture, a timelapse player and botanical diagrams in one walking-around view.',
        alternative: 'Move these controls to managed components when they support per-row notes, photos and overlays.',
        acceptance: ['Verify note, symptom, photo and watering saves are read back from the table before “Saved” is shown.'],
        review_on: 'next change to the custom card'
      }]
    }
  },
  assets: { 'card.html': { media_type: 'text/html', text: card, sha256: createHash('sha256').update(card, 'utf8').digest('hex') } }
};
const out = JSON.stringify(pkg, null, 1) + '\n';
writeFileSync(new URL('applet.json', dir), out);
// The same UI on the cloud record journal (bridgit-cloud architecture 54), tables as on the phone.
const recordsPre = (photoBase) => `var FLORA_TABLES=${safe(tables.map(t => ({ id: t.id, columns: t.columns })))};var FLORA_PHOTO_BASE='${photoBase}';var FLORA_RECORDS=window.FLORA_RECORDS||{instance:'alpaca-playhouse',setup:/[?&]setup(=|&|$)/.test(location.search)};`;
mkdirSync(new URL('../records/', dir), { recursive: true });
writeFileSync(new URL('../records/index.html', dir), page('host-records.js', recordsPre('../data/img/')));
console.log(`applet.json: ${out.length} bytes; card.html: ${Buffer.byteLength(card)} bytes; web/index.html, records/index.html written`);
