// Builds the Kitchen Cleaning Monitor portal from src/:
//   web/index.html      the page the house service serves (host-web adapter, REST API)
//   package/card.html   the Bridgit card (host-bridgit adapter), embedded in applet.json
//   package/applet.json the bridgit-template/1 package: the card, and a check for news that shows phone notices
// Run: node portals/kitchen-cleanliness/package/build.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { OPS, VERSION } from '../service/lib/ops.mjs';

const dir = new URL('.', import.meta.url), src = n => readFileSync(new URL('src/' + n, dir), 'utf8').trimEnd();
const page = host => src('template.html').replace('/*CSS*/', () => src('kitchen.css')).replace('/*JS*/', () => host + '\n' + src('app.js')) + '\n';
const routes = Object.fromEntries(Object.entries(OPS).filter(([, o]) => o.rest).map(([k, o]) => [k, o.rest]));
const web = page(src('host-web.js').replace('/*ROUTES*/{}', () => JSON.stringify(routes))), card = page(src('host-bridgit.js'));

const pkg = {
  format: 'bridgit-template/1', id: 'kitchen-cleanliness', version: VERSION, kind: 'applet', name: 'Kitchen Cleaning Monitor',
  summary: 'Watches the kitchen with a Tapo camera and says what needs cleaning: counters, sink, stove and floor. It keeps a history of checks with pictures. It runs on a computer in the house; this applet is its screen and its notices on the phone.',
  runtime: { adapter: 'bridgit.package.v1', applet_key: 'kitchen-cleanliness', supports_dynamic_execution: false },
  config_schema: { type: 'object', additionalProperties: false, required: ['connection', 'check_every_s'], properties: { connection: { type: 'string', minLength: 1, maxLength: 64 }, check_every_s: { type: 'integer', minimum: 300, maximum: 3600 } } },
  defaults: { connection: 'kitchen-cleaning-monitor', check_every_s: 600 },
  processing: { flows: [{ id: 'news', name: 'Show kitchen notices', trigger: { type: 'interval', seconds: { $input: 'check_every_s' } }, steps: [
    { id: 'ask', type: 'send', to: { $input: 'connection' }, data: { op: 'news' }, wait_reply: true },
    { type: 'notice', title: { $step: 'ask.reply.result.title' }, text: { $step: 'ask.reply.result.text' }, only_if: { step: 'ask.reply.result.has_news', is: true } }
  ] }] },
  permissions: {
    required: ['connections', 'connections.send', 'interactions', 'workflows'], optional: [],
    remote: ['The phone asks the monitor in your house for its status, small pictures and new notices, through the connection you choose. The house sends a kitchen picture to the vision service you set up there when the picture changed or the last answer is old, at most the hourly limit. That picture can show people. That use is billed to the vision service’s own account, not to this applet.'],
    automatic_grants: false
  },
  lifecycle: {
    states: ['awaiting_owner', 'active', 'paused', 'removed'],
    start: 'The owner installs the house service, adds a connection to it on the phone, picks that connection and approves the package.',
    stop: 'Pause stops the phone’s checks and notices. The house service goes on checking the kitchen.',
    delete: 'Remove deletes the card and the check from the phone. The history stays in the house until the house service is removed.'
  },
  migration: { strategy: 'explicit_owner_opt_in', from: '1.3.5', rules: [
    'Version 1 used the phone’s own camera. Version 2 uses a Tapo camera and a computer in the house, so the owner reviews the change. Approving it removes the two phone watches and their counts.',
    'People spotting and its web portal belong to version 1 and are not part of version 2.',
    'The house service and the package share a version; a newer service still answers an older card.'
  ], rollback: 'Install editions/1.3.5/applet.json as an update to use the phone’s camera again. The counts removed by the change to version 2 don’t come back.' },
  ui: {
    inputs: {
      connection: { label: 'Connection to the house monitor', help: 'The id of the connection you made for it on this phone (type “Any JSON webhook”). GET /v1/connections lists the ids.' },
      check_every_s: { label: 'Seconds between checks for notices', help: '300 to 3600. The phone allows 60 requests an hour, shared with the card.' }
    },
    card: { title: 'Kitchen', asset: 'card.html', data: { connection: { $input: 'connection' } } },
    practices: {
      contract: 'bridgit-practices/1', catalog: '1.0.0',
      review: {
        decision: 'no-new-practice',
        reason: 'The checks and questions of version 1, moved to a house service with a Tapo camera. It uses the shipped connection with a reply, a named flow and one card; agents read and set everything through the same checks as the card. The card takes no photo, plays no sound and generates nothing, so the capture and presentation practices were reviewed and have nothing to act on.',
        practice_ids: ['GOV-001', 'STATE-001', 'STATE-003', 'DATA-001', 'DATA-002', 'DATA-003', 'API-001', 'API-002', 'UI-001', 'UI-002', 'UPGRADE-001', 'A11Y-001', 'A11Y-002', 'LAYOUT-001', 'PERF-001', 'one-primary-action', 'recover-save-failures', 'visible-review', 'capture-when-ready', 'frame-guidance', 'choose-before-work', 'prepare-before-presenting', 'stop-on-close', 'UI-003', 'UPGRADE-003']
      },
      exceptions: [{
        id: 'kitchen-cleaning-monitor-custom-card-2-0-0', practice: 'UI-001', target: '/assets/card.html',
        reason: 'The card shows pictures, history and settings that live on a computer in the house. Managed components read only the phone’s own tables and watches.',
        alternative: 'Move to managed components when they can read a connection’s reply.',
        acceptance: ['The card and the house page are built from the same source and pass the same browser test.'], review_on: 'next change to the custom card'
      }]
    }
  },
  data_policy: {
    backend_default: 'device_only',
    device_only: { server_registration: false, uploads: false, remote_models: true, derived_telemetry: false, queue: false },
    scope: ['device_id', 'applet_instance_id'],
    enable: 'Owner approval on the phone enables the card and the notices. The vision service and notifications are switched on separately in Setup.',
    disable: 'Pause or Remove on the phone stops its requests. Removing its access key on the monitor shuts it out at once.',
    sharing: { role: 'none' },
    retention: { local: 'The phone keeps no checks or pictures, only the notices it showed. The house keeps verdicts for 30 days and pictures for 14 days unless changed in Setup. A picture that may show a person is never kept.' },
    execution: 'Pictures, checks, history and settings stay on a computer in the house, except the pictures the vision service rates. The phone runs the card and one check for notices.'
  },
  assets: { 'card.html': { media_type: 'text/html', text: card, sha256: createHash('sha256').update(card, 'utf8').digest('hex') } }
};
export const outputs = { '../web/index.html': web, 'card.html': card, 'applet.json': JSON.stringify(pkg, null, 1) + '\n' };

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  mkdirSync(new URL('../web/', dir), { recursive: true });
  for (const [name, text] of Object.entries(outputs)) { writeFileSync(new URL(name, dir), text); console.log(`${name}: ${Buffer.byteLength(text)} bytes`); }
}
