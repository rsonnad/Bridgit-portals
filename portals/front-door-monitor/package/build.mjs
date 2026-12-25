// Builds the Front Door Monitor portal from src/:
//   web/index.html      the page the house service serves (host-web adapter, REST API)
//   package/card.html   the Bridgit card (host-bridgit adapter), embedded in applet.json
//   package/applet.json the bridgit-template/1 package: the card, and a check for news that shows phone notices
// Run: node portals/front-door-monitor/package/build.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { OPS, VERSION } from '../service/lib/ops.mjs';

const dir = new URL('.', import.meta.url);
const src = n => readFileSync(new URL('src/' + n, dir), 'utf8').trimEnd();
const page = host => src('template.html').replace('/*CSS*/', () => src('front-door.css')).replace('/*JS*/', () => host + '\n' + src('app.js')) + '\n';

const routes = Object.fromEntries(Object.entries(OPS).filter(([, o]) => o.rest).map(([k, o]) => [k, o.rest]));
const web = page(src('host-web.js').replace('/*ROUTES*/{}', () => JSON.stringify(routes)));
const card = page(src('host-bridgit.js'));

const pkg = {
  format: 'bridgit-template/1',
  id: 'front-door-monitor',
  version: VERSION,
  kind: 'applet',
  name: 'Front Door Monitor',
  summary: 'Watches the front porch and the driveway with the house’s own cameras. It records packages, people at the door and vehicles coming and going, greets visitors aloud, and keeps a history. It runs on a computer in the house; this applet is its screen and its notices on the phone.',
  runtime: { adapter: 'bridgit.package.v1', applet_key: 'front-door-monitor', supports_dynamic_execution: false },
  config_schema: {
    type: 'object', additionalProperties: false, required: ['connection', 'check_every_s'],
    properties: { connection: { type: 'string', minLength: 1, maxLength: 64 }, check_every_s: { type: 'integer', minimum: 180, maximum: 3600 } }
  },
  defaults: { connection: 'front-door-monitor', check_every_s: 300 },
  processing: {
    flows: [{
      id: 'news', name: 'Show front door news', trigger: { type: 'interval', seconds: { $input: 'check_every_s' } },
      steps: [
        { id: 'ask', type: 'send', to: { $input: 'connection' }, data: { op: 'news' }, wait_reply: true },
        { type: 'notice', title: { $step: 'ask.reply.result.title' }, text: { $step: 'ask.reply.result.text' }, only_if: { step: 'ask.reply.result.has_news', is: true } }
      ]
    }]
  },
  permissions: {
    required: ['connections', 'connections.send', 'interactions', 'workflows'],
    optional: [],
    remote: ['The phone asks the monitor in your house for its status, small pictures and new events, through the connection you choose. If you switch on the vision service there, the house sends it a camera picture when something changes, at most the hourly cap. That use is billed to the vision service’s own account, not to this applet.'],
    automatic_grants: false
  },
  lifecycle: {
    states: ['awaiting_owner', 'active', 'paused', 'removed'],
    start: 'The owner installs the house service, adds a connection to it on the phone, picks that connection and approves the package.',
    stop: 'Pause stops the phone’s checks and notices. The house service goes on recording.',
    delete: 'Remove deletes the card and the check from the phone. The history stays in the house until the house service is removed.'
  },
  migration: { strategy: 'explicit_owner_opt_in', from: null, rules: ['A revision that adds a permission waits for the owner.', 'The house service and the package share a version; a newer service still answers an older card.'], rollback: 'Install the earlier revision as an update.' },
  ui: {
    inputs: {
      connection: { label: 'Connection to the house monitor', help: 'The id of the connection you made for it on this phone (type “Any JSON webhook”). GET /v1/connections lists the ids.' },
      check_every_s: { label: 'Seconds between checks for news', help: '180 to 3600. The phone allows 60 requests an hour, shared with the card.' }
    },
    card: { title: 'Front Door', asset: 'card.html', data: { connection: { $input: 'connection' } } },
    practices: {
      contract: 'bridgit-practices/1', catalog: '1.0.0',
      review: {
        decision: 'no-new-practice',
        reason: 'Built from Doorstep Greetings & Packages, running in the house. It uses a shipped connection with a reply, one named flow and one card. Agents set the same settings through the same checks. The practices for taking photos and generated media were read and do not apply: it does neither.',
        practice_ids: ['GOV-001', 'STATE-001', 'STATE-003', 'DATA-001', 'DATA-002', 'DATA-003', 'API-001', 'API-002', 'UI-001', 'UI-002', 'A11Y-001', 'A11Y-002', 'LAYOUT-001', 'PERF-001', 'UI-003', 'UPGRADE-003', 'one-primary-action', 'recover-save-failures', 'choose-before-work', 'stop-on-close', 'prepare-before-presenting', 'visible-review', 'capture-when-ready', 'frame-guidance']
      },
      exceptions: [{
        id: 'front-door-monitor-custom-card-1-0-0', practice: 'UI-001', target: '/assets/card.html',
        reason: 'The card shows pictures, history and settings that live on a computer in the house. Managed components read only the phone’s own tables and watches.',
        alternative: 'Move to managed components when they can read a connection’s reply.',
        acceptance: ['The card and the house page are built from the same source and pass the same browser test.'],
        review_on: 'next change to the custom card'
      }]
    }
  },
  data_policy: {
    backend_default: 'device_only',
    device_only: { server_registration: false, uploads: false, remote_models: true, derived_telemetry: false, queue: false },
    scope: ['device_id', 'applet_instance_id'],
    enable: 'Owner approval on the phone enables the card and the check for news. The vision service, greeting and notifications are switched on separately in Setup.',
    disable: 'Pause or Remove on the phone stops its requests. Removing its access key on the monitor shuts it out at once.',
    sharing: { role: 'none' },
    retention: { local: 'The phone keeps no events or pictures, only the notices it showed. The house keeps events for 90 days or 5,000 events unless changed in Setup; a package that is still waiting is kept.' },
    execution: 'Detection, history, greeting and settings run on a computer in the house. The phone runs the card and one check for news.'
  },
  assets: { 'card.html': { media_type: 'text/html', text: card, sha256: createHash('sha256').update(card, 'utf8').digest('hex') } }
};
export const outputs = { '../web/index.html': web, 'card.html': card, 'applet.json': JSON.stringify(pkg, null, 1) + '\n' };

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  mkdirSync(new URL('../web/', dir), { recursive: true });
  for (const [name, text] of Object.entries(outputs)) { writeFileSync(new URL(name, dir), text); console.log(`${name}: ${Buffer.byteLength(text)} bytes`); }
}
