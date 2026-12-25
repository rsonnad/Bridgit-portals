// Builds card.html and applet.json from src/. Run: node portals/a-sorta-fairytale-about-me/package/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { SETTINGS, ORCHESTRATION, TOPOLOGY, AGENT } from './src/definition.mjs';

const VERSION = '1.4.0';
const src = name => readFileSync(new URL('src/' + name, import.meta.url), 'utf8');
const js = ['settings.js', 'engine.js', 'app.js'].map(src).join('\n').replace(/^if \(typeof module !== 'undefined'\).*\n/gm, '');
const html = src('template.html').replace('/*CSS*/', () => src('card.css').trim()).replace('/*JS*/', () => js.trim());

const each = make => Object.fromEntries(SETTINGS.map(s => [s.key, make(s)]));
const schema = s => s.type === 'choice' ? { type: 'string', enum: s.options } : s.type === 'integer' ? { type: 'integer', minimum: s.min, maximum: s.max } : { type: 'boolean' };
const column = s => ({ type: s.type, label: s.label, ...(s.type === 'choice' ? { options: s.options } : {}),
  description: (s.type === 'integer' ? s.min + ' to ' + s.max + '. ' : '') + 'Empty uses the installed value.' });
const time = label => ({ type: 'time', label });

const tables = [
  { id: 'stories', label: 'My stories', keep_days: 365, max_rows: 200, columns: {
    result: { type: 'json', label: 'Story', description: 'One completed story object: title, narration (spoken story text), and mode kind or wild. No coordinates, provider place data, photos or video.' },
    status: { type: 'choice', label: 'Status', options: ['done', 'failed'] },
    run_id: { type: 'text', label: 'Run', description: 'run_id of the row in Runs that made it. Empty for stories made before 1.4.0.' } } },
  { id: 'runs', label: 'Runs', keep_days: 90, max_rows: 200, columns: {
    run_id: { type: 'text', label: 'Run' },
    status: { type: 'choice', label: 'Status', options: ['running', 'waiting', 'done', 'partial', 'failed', 'stopped', 'interrupted'] },
    style: { type: 'choice', label: 'Style', options: ['kind', 'wild'] },
    started_by: { type: 'choice', label: 'Started by', options: ['person', 'agent'] },
    started_at: time('Started'), updated_at: time('Last change'), ended_at: time('Ended'),
    current_step: { type: 'text', label: 'Latest step' },
    steps: { type: 'json', label: 'Steps', description: 'Every declared step in order: id, state (waiting, running, done, skipped, failed, stopped), ms taken, and a short note. No coordinates, place names or story text.' },
    settings: { type: 'json', label: 'Settings used', description: 'The value of every setting when the run started.' },
    story_title: { type: 'text', label: 'Story title' }, error: { type: 'text', label: 'Problem' },
    cost_usd: { type: 'number', label: 'Reported cost, US$', description: 'Place lookups, story and narration as reported by the services. The illustration reports a quota, not a cost, so it is not included.' },
    package_version: { type: 'text', label: 'Package version' } } },
  // One row: a new row replaces the old one, an edit changes only the columns it names.
  { id: 'settings', label: 'Settings', keep_days: 3650, max_rows: 1, columns: each(column) }
];

const pkg = {
  format: 'bridgit-template/1', id: 'a-sorta-fairytale-about-me', version: VERSION, kind: 'applet', name: 'A Sorta Fairytale About Me',
  summary: 'Record and review a video of your surroundings and a portrait. Choose a fireside or mischievous fairy tale. Hear your own one-minute adventure read aloud. See every step, where it runs and how it is set.',
  runtime: { adapter: 'bridgit.package.v1', applet_key: 'a-sorta-fairytale-about-me', supports_dynamic_execution: false },
  budget: { limits: [{ id: 'day', usd: 2, per: 'day' }, { id: 'month', usd: 10, per: 'month' }] },
  config_schema: { type: 'object', properties: each(schema), required: SETTINGS.map(s => s.key), additionalProperties: false },
  defaults: each(s => s.default),
  processing: { tables },
  permissions: {
    required: ['camera', 'video', 'location', 'judgment', 'speaker', 'interactions', 'applet_data', 'captures'], optional: [],
    remote: ['After you approve, your location goes to Nearby Places and Air Quality; your video frames, portrait and what those services found go to a cloud AI model that writes your story (GLM 5.3 Flash via OpenRouter); the story text goes to cloud AI services that illustrate and read it (Azure GPT Image 2.5 Sunburst, Cloudflare Aura 2). Settings can turn off places, air quality, the illustration and the reading.'],
    automatic_grants: false
  },
  lifecycle: {
    states: ['ready', 'active', 'paused'],
    start: 'A person opens the applet, films and takes a portrait. Accepting the portrait starts the automatic steps.',
    stop: 'Stop, or closing the applet, ends the run and its audio and discards late results.',
    delete: 'Removing the applet deletes its stories, runs and settings.'
  },
  ui: {
    inputs: each(s => ({ label: s.label, help: s.help || 'On or off.' })),
    card: { title: 'A Sorta Fairytale About Me', asset: 'card.html', data: {
      version: VERSION, config: each(s => ({ $input: s.key })), settings: SETTINGS, orchestration: ORCHESTRATION, topology: TOPOLOGY, agent: AGENT } },
    practices: {
      contract: 'bridgit-practices/1', catalog: '1.0.0',
      review: {
        decision: 'no-new-practice',
        reason: 'The declared steps preserve completed narration after an image or history failure and discard late results after Stop. Settings share one check between the screen and the agent and are read back after saving. Existing recovery, cancellation and API practices cover these cases.',
        practice_ids: ['GOV-001', 'recover-save-failures', 'stop-on-close', 'choose-before-work', 'prepare-before-presenting', 'UI-001', 'visible-review', 'capture-when-ready', 'frame-guidance', 'one-primary-action', 'UI-002', 'UI-003', 'A11Y-002', 'LAYOUT-001', 'UPGRADE-003', 'API-001', 'STATE-001', 'PERF-001']
      },
      exceptions: [{
        id: 'a-sorta-fairytale-about-me-custom-card-1-4-0', practice: 'UI-001', target: '/assets/card.html',
        reason: 'The custom card coordinates native capture with narration and illustration, and draws its own steps, device map and settings.',
        alternative: 'Move these controls to managed components when they support this interaction.',
        acceptance: ['Verify capture, explicit stop and discard of late story results.', 'Verify a setting saved on the screen and one saved by the agent both read back and apply to the next tale.'],
        review_on: 'next change to the custom card'
      }]
    }
  },
  assets: { 'card.html': { media_type: 'text/html', text: html, sha256: createHash('sha256').update(html).digest('hex') } },
  data_policy: {
    backend_default: 'device_only', scope: ['device_id', 'applet_instance_id'],
    device_only: { server_registration: false, uploads: false, remote_models: true, derived_telemetry: false, queue: false },
    enable: 'Owner-approved installation permits deliberate video/photo captures, location context and hosted generation when the portrait is accepted.',
    disable: 'Stop cancels presentation and discards late story results. Pause or remove revokes applet execution.',
    sharing: { role: 'none' },
    retention: {
      local: 'Your accepted video, pictures selected from it, and your portrait stay in owner-configured capture memory until deleted or expired, or until the tale ends if you choose that in settings. Completed story text stays in the stories table for 365 days. Runs (step times, outcome, settings used, story title, reported cost) stay for 90 days. Settings stay until changed or the applet is removed.',
      server: 'Frames and portrait are sent to GLM 5.3 Flash through OpenRouter. Nearby Places and Air Quality receive coordinates. Story text is sent to Cloudflare Aura 2 and to Azure GPT Image 2.5 Sunburst for an illustration. Image results are retained privately by the backend for up to 24 hours and shown in a device interaction card. Content is not stored in backend call logs.'
    },
    execution: 'Native capture and frame extraction; signed and budgeted GLM, Google Maps Platform and Aura 2 requests. No microphone capture.'
  },
  migration: { strategy: 'explicit_owner_opt_in', from: '1.3.2', rules: [], rollback: 'Reinstall an earlier approved version.' }
};
const text = JSON.stringify(pkg, null, 1) + '\n';
const sizes = { card: Buffer.byteLength(html), package: Buffer.byteLength(text) };
if (sizes.card > 49152 || sizes.package > 131072) throw new Error('Over the platform limit (card 49152, package 131072 bytes): ' + JSON.stringify(sizes));
writeFileSync(new URL('card.html', import.meta.url), html);
writeFileSync(new URL('applet.json', import.meta.url), text);
console.log('card.html ' + sizes.card + ' bytes, applet.json ' + sizes.package + ' bytes');
