// Builds the Night Watchman for Plants package from one design: what runs, on which devices, with which settings.
//   applet.json  the installable bridgit-template/1 package (watch, flows, tables, card)
//   page.json    the bridgit-page/1 page an agent can publish (log, visits, how it runs, devices, settings)
// The card and the page draw their "How it runs", "Devices" and "Configuration" tables from the same objects the
// flows are made of, so the screen cannot say something the applet doesn't do.
//   node portals/night-watchman-for-plants/package/build.mjs
//   node portals/night-watchman-for-plants/package/build.mjs --page config.json   print the page for one install's config
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '2.0.0';
const input = name => ({ $input: name });
const step = path => ({ $step: path });
const trigger = path => ({ $trigger: path });

// ---- settings ----------------------------------------------------------------------------------------------

const TIMES = [...Array.from({ length: 48 }, (_, i) => `${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`), '23:59'];
const whole = (minimum, maximum) => ({ type: 'integer', minimum, maximum });

/** Install settings: name → [schema, default, label, help]. Changed with an update the owner or a delegated agent approves. */
export const SETTINGS = {
  camera: [{ type: 'string', minLength: 1, maxLength: 64 }, 'rear', 'Camera', 'The camera that faces the plants: rear, front or lan:<id>.'],
  check_from: [{ type: 'string', enum: TIMES }, '00:00', 'Check plants from', 'Phone time. For nights only, use 19:00 to 07:00.'],
  check_to: [{ type: 'string', enum: TIMES }, '23:59', 'Check plants until', 'May be earlier than the start: the span then crosses midnight.'],
  care_interval_s: [whole(600, 21600), 1800, 'Seconds between plant checks', '600 to 21600.'],
  care_max_per_day: [whole(1, 144), 48, 'Paid plant checks a day, at most', 'Scheduled checks. Set it to at least the number of checks the hours and interval give.'],
  notice_gap_h: [whole(1, 72), 6, 'Hours between plant notices', 'At least this long between two notices.'],
  interval_s: [whole(20, 300), 30, 'Seconds between animal checks', '20 to 300. Unchanged pictures cost nothing.'],
  max_paid_per_hour: [whole(1, 60), 6, 'Paid animal checks an hour, at most', 'Unchanged pictures reuse the last answer for free.'],
  scare_seconds: [whole(1, 30), 10, 'Seconds the scare sound plays', '1 to 30.'],
  plant_notices: [{ type: 'boolean' }, true, 'Plant notices', 'When the plants look dry or wilting.'],
  animal_notices: [{ type: 'boolean' }, true, 'Animal notices', 'When an animal comes to the plants.'],
  trouble_notices: [{ type: 'boolean' }, true, 'Trouble notices', 'After three failed plant checks in 24 hours, once a day.']
};
const pick = i => Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => [k, v[i]]));
export const DEFAULTS = pick(1);

// Live switches: one row of the settings table, read when a flow runs. No row, or an empty cell, means on.
const switchOff = column => ({ count: { table: 'settings', where: { column, is: false } }, at_least: 1 });
const switchOn = column => ({ count: { table: 'settings', where: { column, is: false } }, below: 1 });
// A condition can't read a setting directly: a value that always exists, tested against the setting, does.
const allowed = name => ({ trigger: 'at', exists: input(name) });

// ---- tables: the state it keeps ----------------------------------------------------------------------------

const STATES = {
  healthy: 'Plants look fine', dry: 'Plants look dry', wilting: 'Plants are wilting', too_dark: 'Too dark to judge', unclear: 'Could not tell',
  started: 'Check not finished', no_photo: 'Failed: no photo', no_answer: 'Failed: no answer'
};
const time = label => ({ type: 'time', label });
const photo = { type: 'photo', label: 'Photo' };
const choice = (label, options) => ({ type: 'choice', label, options });
const tables = [
  { id: 'care', label: 'Plant care log', keep_days: 60, max_rows: 1000, columns: {
    state: choice('Plants', Object.keys(STATES)), photo, checked_at: time('Checked'), origin: choice('Started by', ['schedule', 'manual']),
    camera: { type: 'text', label: 'Camera' }, failed: { type: 'boolean', label: 'Failed' }, told: choice('Notice sent', ['plants', 'trouble']) } },
  { id: 'threats', label: 'Threat events', keep_days: 60, max_rows: 500, columns: {
    animal: choice('Visitor', ['rabbit', 'other_animal']), sound: { type: 'text', label: 'Sound played' }, photo, seen_at: time('Seen') } },
  // One row: a new row replaces the old one, so the newest settings always win.
  { id: 'settings', label: 'Live switches', keep_days: 3650, max_rows: 1, columns: {
    care: { type: 'boolean', label: 'Scheduled checks' }, sound: { type: 'boolean', label: 'Scare sound' } } }
];

// ---- flows: each step with what it does, what it needs and what happens when it fails -----------------------

const QUESTION = {
  plants: {
    type: 'choice',
    instructions: 'Judge only the potted or bedded plants in view. Report their condition from what is visible; do not guess soil moisture you cannot see.',
    criteria: {
      healthy: 'Leaves look upright and green; nothing needs doing.',
      dry: 'Soil looks dry and pale, cracked or pulled from the pot edge, or leaves are curling at the edges.',
      wilting: 'Leaves or stems are visibly drooping or limp.',
      too_dark: 'The plants are in deep shadow or darkness and cannot be judged, or their light has clearly gone.',
      unclear: 'No plants in view, or the picture is blurry or blocked.'
    }
  }
};
const answered = { step: 'look.answers.plants', exists: true };
const unanswered = { step: 'look.answers.plants', exists: false };
const row = step('log.row_id');
const updateCare = (id, only_if, set) => ({ id, type: 'update', only_if, table: 'care', row, set });

/** The six steps every plant check runs. The row is written first, so a check that stops half-way stays visible. */
const checkSteps = origin => [
  [{ id: 'log', type: 'record', table: 'care', row: { state: 'started', origin, checked_at: trigger('at') } },
    'Open a log row', 'Phone storage', 'Stops'],
  [{ id: 'shot', type: 'photo', camera: input('camera'), keep: true, on_error: 'skip' },
    'Photograph the plants', 'Camera', 'Logged as no photo'],
  [{ id: 'look', type: 'ask_model', only_if: { step: 'shot.photo', exists: true }, model: 'clef', photo: step('shot.photo'), questions: QUESTION, on_error: 'skip' },
    'Ask Clef how they look', 'Internet, budget', 'Logged as no answer'],
  [updateCare('save', answered, { state: step('look.answers.plants'), photo: step('shot.photo'), camera: step('shot.camera'), checked_at: step('shot.taken_at'), failed: false }),
    'Save the answer', 'An answer', 'Stops; row stays unfinished'],
  [updateCare('no_answer', { all: [{ step: 'shot.photo', exists: true }, unanswered] }, { state: 'no_answer', photo: step('shot.photo'), camera: step('shot.camera'), failed: true }),
    'Log a missing answer', 'A photo, no answer', 'Stops; row stays unfinished'],
  [updateCare('no_photo', { step: 'shot.photo', exists: false }, { state: 'no_photo', failed: true }),
    'Log a missing photo', 'No photo', 'Stops; row stays unfinished']
];

export const FLOWS = [
  { id: 'care', name: 'Check the plants quietly', title: '1. Scheduled plant check', starts: 'On the interval, inside the hours, while Scheduled checks is on',
    trigger: { type: 'interval', seconds: input('care_interval_s') }, max_paid_per_day: input('care_max_per_day'),
    only_if: { all: [{ time: { between: [input('check_from'), input('check_to')] } }, switchOn('care')] },
    steps: [
      ...checkSteps('schedule'),
      [{ id: 'tell', type: 'notice', priority: 'normal', on_error: 'skip', title: 'The plants need something', text: ['They look: ', step('look.answers.plants'), '.'],
        only_if: { all: [{ step: 'look.answers.plants', in: ['dry', 'wilting'] }, allowed('plant_notices'),
          { count: { table: 'care', hours: input('notice_gap_h'), where: { column: 'told', is: 'plants' } }, below: 1 }] } },
        'Send a silent plant notice', 'Dry or wilting; none sent within the gap', 'Skipped; next check tries again'],
      [updateCare('told', { step: 'tell.interaction_id', exists: true }, { told: 'plants' }),
        'Remember the notice', 'A sent notice', 'Stops; may notify again'],
      [{ id: 'alarm', type: 'notice', priority: 'normal', on_error: 'skip', title: 'Plant checks are failing', text: 'Three or more failed in the last 24 hours. Check the camera, the internet connection and the budget.',
        only_if: { all: [unanswered, allowed('trouble_notices'), { count: { table: 'care', hours: 24, where: { column: 'failed', is: true } }, at_least: 3 },
          { count: { table: 'care', hours: 24, where: { column: 'told', is: 'trouble' } }, below: 1 }] } },
        'Say that checks are failing', '3 failures in 24 h; none sent in 24 h', 'Skipped; next failure tries again'],
      [updateCare('alarmed', { step: 'alarm.interaction_id', exists: true }, { told: 'trouble' }),
        'Remember that notice', 'A sent notice', 'Stops; may notify again']
    ] },
  { id: 'check', name: 'Check the plants now', title: '2. Check now', starts: 'The Check plants now button',
    trigger: { type: 'called' }, max_paid_per_day: 24, steps: checkSteps('manual') },
  { id: 'scare', name: 'Scare off an animal at the plants', title: '4. Animal response', starts: 'The animal watch sees a rabbit or another plant eater',
    trigger: { type: 'called', with: { animal: 'text' } },
    steps: [
      [{ id: 'log', type: 'record', table: 'threats', row: { animal: trigger('with.animal'), sound: 'Not confirmed', seen_at: trigger('at') }, on_error: 'skip' },
        'Log the visit', 'Phone storage', 'Skipped; the sound still plays'],
      [{ id: 'tell', type: 'notice', only_if: allowed('animal_notices'), title: 'An animal came to the plants', on_error: 'skip' },
        'Send a notice', 'Animal notices on', 'Skipped; the sound still plays'],
      [{ id: 'ring', type: 'ring', only_if: switchOn('sound'), seconds: input('scare_seconds'), on_error: 'retry', retries: 2 },
        'Play the scare sound', 'Scare sound on', 'Two retries, then stops; log says Not confirmed'],
      [{ id: 'rang', type: 'update', only_if: { all: [switchOn('sound'), { step: 'log.row_id', exists: true }] }, table: 'threats', row, set: { sound: 'Loud ring' }, on_error: 'skip' },
        'Log the sound', 'A logged visit', 'Skipped'],
      [{ id: 'muted', type: 'update', only_if: { all: [switchOff('sound'), { step: 'log.row_id', exists: true }] }, table: 'threats', row, set: { sound: 'Muted' }, on_error: 'skip' },
        'Log that it was muted', 'Scare sound off', 'Skipped'],
      [{ id: 'visit', type: 'photo', camera: input('camera'), keep: true, on_error: 'skip' },
        'Photograph the visitor', 'Camera', 'Skipped; visit has no photo'],
      [{ id: 'save', type: 'update', only_if: { all: [{ step: 'visit.photo', exists: true }, { step: 'log.row_id', exists: true }] }, table: 'threats', row, set: { photo: step('visit.photo') }, on_error: 'skip' },
        'Add the photo', 'A photo and a logged visit', 'Skipped']
    ] }
];

const rule = (id, animal) => ({ id, when: { at_least: 1, of: animal, within_s: 120 }, cooldown_s: 120, do: { flow: { $flow: 'scare' }, with: { animal } } });
// Unchanged since 1.0.0 on purpose: an update keeps a watch's id, counts and pause state only while its request is the same.
const watch = {
  id: 'garden', request: {
    label: 'Plants: animals approaching', data: ['camera'], camera: input('camera'),
    questions: { visitor: {
      type: 'choice', instructions: 'Is an animal at or approaching the plants, close enough to eat them? Pick the best match.',
      criteria: {
        rabbit: 'A rabbit or hare is at or near the plants.',
        other_animal: 'Another animal that eats plants (deer, rodent, goat, large bird) is at or near the plants.',
        none: "No plant-eating animal: people, the owner's own pet, wind, light or shadows.",
        unclear: 'Too dark or blurry to tell.'
      } } },
    model: 'clef', interval_s: input('interval_s'), window: 1, min_readings: 1, expires_in_s: 604800, repeat: true,
    local: { change_check: true, sensitivity: 'normal', learn_noise: true, max_reuse_s: 900 },
    max_paid_per_hour: input('max_paid_per_hour'),
    tally: { track: 'visitor', labels: ['rabbit', 'other_animal'], min_confidence: 0.6, gap_s: 300, keep_days: 30 },
    rules: [rule('rabbit', 'rabbit'), rule('other', 'other_animal')]
  }
};

/** The orchestration as rows: one per step, in the order they run. */
export const ORCHESTRATION = [
  ...FLOWS.filter(f => f.id !== 'scare').flatMap(flowRows),
  { flow: '3. Animal watch', step: 'Starts', does: 'Every few seconds while the watch is on', fails: '' },
  { flow: '3. Animal watch', step: '1', does: 'Compare with the last picture. Needs: Camera', fails: 'Shown as a failed check; next one tries again' },
  { flow: '3. Animal watch', step: '2', does: 'Ask Clef if an animal is there. Needs: A changed picture, hourly limit, budget', fails: 'No answer, no response' },
  { flow: '3. Animal watch', step: '3', does: 'Start the animal response. Needs: 60% confidence, 2 min since the last', fails: 'Next sighting tries again' },
  ...flowRows(FLOWS.find(f => f.id === 'scare'))
];
function flowRows(f) {
  const start = { flow: f.title, step: 'Starts', does: f.starts, fails: '' };
  if (f.id === 'check') return [start, { flow: f.title, step: '1-6', does: 'The same six steps as a scheduled check. No notices', fails: 'The same' }];
  return [start, ...f.steps.map(([, does, needs, fails], i) => ({ flow: f.title, step: String(i + 1), does: `${does}. Needs: ${needs}`, fails }))];
}

// ---- topology: the devices, their roles and their links -----------------------------------------------------

export const TOPOLOGY = {
  nodes: [
    { id: 'phone', device: 'Watchman phone', kind: 'Android phone', role: 'Host: watch, flows, log, card', place: 'By the plants, on power' },
    { id: 'camera', device: 'Plant camera', kind: 'Phone lens or LAN camera', role: 'Eyes: plant and animal photos', place: 'Facing the plants' },
    { id: 'speaker', device: 'Phone speaker', kind: 'Part of the watchman phone', role: 'Voice: the scare sound', place: 'In earshot of the plants' },
    { id: 'clef', device: 'Clef', kind: 'Bridgit cloud model', role: 'Judge: answers about one photo; counts the budget', place: 'Cloud' },
    { id: 'agent', device: 'Managing agent', kind: 'Any computer with a paired key', role: 'Configures and reads the applet', place: 'Anywhere' },
    { id: 'page', device: 'Web page', kind: 'bridgit.cc page, optional', role: 'Shows the log when published', place: 'Cloud' }
  ],
  links: [
    { from: 'camera', to: 'phone', by: 'Built in, or RTSP on the home Wi-Fi' },
    { from: 'phone', to: 'speaker', by: 'Built in' },
    { from: 'phone', to: 'clef', by: 'HTTPS, one photo per question' },
    { from: 'agent', to: 'phone', by: 'Bridgit API or MCP' },
    { from: 'phone', to: 'page', by: 'HTTPS snapshot, after owner approval' }
  ]
};
const name = id => TOPOLOGY.nodes.find(n => n.id === id).device;
const topologyRows = TOPOLOGY.nodes.map(n => ({
  device: n.device, role: `${n.role}. ${n.kind}. ${n.place}`,
  link: TOPOLOGY.links.filter(l => l.from === n.id || (n.id === 'speaker' || n.id === 'clef' || n.id === 'page') && l.to === n.id)
    .filter(l => n.id !== 'phone').map(l => `${l.from === n.id ? 'To' : 'From'} ${name(l.from === n.id ? l.to : l.from)}: ${l.by}`).join('; ') || 'The hub: every link meets here'
}));

const columns = o => Object.entries(o).map(([key, label]) => ({ key, label }));
const onOff = { true: 'On', false: 'Off' };
const howItRuns = { type: 'table', rows: ORCHESTRATION, group_by: 'flow', limit: 50, columns: columns({ step: 'Step', does: 'What happens', fails: 'If it fails' }) };
const devices = { type: 'table', rows: topologyRows, columns: columns({ device: 'Device', role: 'Role and place', link: 'Connection' }) };
const configuration = (value, label) => ({
  type: 'table', rows: Object.entries(SETTINGS).map(([k, s]) => ({ setting: s[2], value: value(k) })),
  columns: [{ key: 'setting', label: 'Setting' }, { key: 'value', label, format: 'words', words: onOff }]
});
const switches = { type: 'table', rows: { $source: 'settings.items' }, columns: ['care', 'sound'].map((key, i) => ({ key, label: ['Scheduled checks', 'Scare sound'][i], format: 'words', words: onOff })), empty: 'Scheduled checks and scare sound are on.' };
const visitColumns = [
  { key: 'seen_at', label: 'Seen', format: 'ago' },
  { key: 'animal', label: 'Visitor', format: 'words', words: { rabbit: 'Rabbit', other_animal: 'Other animal' } },
  { key: 'sound', label: 'Sound' }
];
const history = { type: 'timeline', items: { $source: 'care.items' }, time: 'checked_at', label: 'state', label_format: 'words', label_words: STATES, limit: 20, empty: 'No checks yet.' };
const latest = [
  { label: 'Plants', value: { $source: 'care.items.0.state' }, format: 'words', words: STATES, empty: 'No check yet' },
  { label: 'Last check', value: { $source: 'care.items.0.checked_at' }, format: 'ago', empty: 'Never' },
  { label: 'Animal visits', value: { $source: 'visits.count' }, format: 'number', empty: '0' }
];
const switchTile = (key, label) => ({ label, value: { $source: `settings.items.0.${key}` }, format: 'words', words: onOff, empty: 'On' });
const alerts = [
  { type: 'status', tone: 'bad', text: 'The last plant check failed', only_if: { source: 'care.items.0.failed', is: true } },
  { type: 'status', tone: 'warn', text: 'The plants need care', only_if: { source: 'care.items.0.state', in: ['dry', 'wilting'] } }
];
const heading = title => ({ type: 'header', title });
const watchButton = (label, paused, extra = {}) => ({ label, do: { method: 'POST', path: ['/v1/watches/', { $watch: 'garden' }, '/pause'], body: { paused } }, only_if: { source: 'garden.user_paused', is: !paused }, ...extra });

export const CARD = {
  title: 'Night Watchman for Plants',
  sources: {
    care: { table: 'care', limit: 50 }, visits: { table: 'threats', limit: 50 }, settings: { table: 'settings', limit: 1 },
    garden: { watch: { $watch: 'garden' }, read: 'status' }, runs: { runs: 'workflow', limit: 5 }, shots: { photos: 'shot', limit: 12 }
  },
  states: { empty: 'Nothing yet.' },
  pieces: [
    heading('Night Watchman for Plants'),
    ...alerts,
    { type: 'metrics', items: [...latest,
      { label: 'Animal watch', value: { $source: 'garden.user_paused' }, format: 'words', words: { true: 'Stopped', false: 'On' }, empty: 'On' },
      switchTile('care', 'Scheduled checks'), switchTile('sound', 'Scare sound')] },
    { type: 'buttons', items: [
      { id: 'check', label: 'Check plants now', style: 'primary', do: { flow: { $flow: 'check' } } },
      watchButton('Stop animal watch', true),
      watchButton('Start animal watch', false, { confirm: 'Start sending changed camera pictures to Clef? They count against the budget.' }),
      { id: 'pause', label: 'Pause applet', do: { pause_applet: true } }] },
    heading('Check history'),
    history,
    { type: 'gallery', photos: { $source: 'shots.items' }, caption: 'taken_at', caption_format: 'ago', limit: 12, empty: 'No plant photos yet.' },
    heading('Animal visits'),
    { type: 'table', rows: { $source: 'visits.items' }, limit: 50, columns: visitColumns, photo: { column: 'photo' }, owner_delete: true, empty: 'No animal has come for the plants.' },
    heading('How it runs'),
    howItRuns,
    heading('Last scheduled run'),
    { type: 'table', rows: { $source: 'runs.items.0.steps' }, limit: 32, empty: 'No scheduled run yet.', columns: [
      { key: 'id', label: 'Step' },
      { key: 'status', label: 'Result', format: 'words', words: { ok: 'Done', skipped: 'Not needed', failed: 'Failed', not_run: 'Not run', unknown_outcome: 'Unknown' } },
      { key: 'error', label: 'Problem' }] },
    heading('Devices'),
    devices,
    heading('Configuration'),
    configuration(input, 'Value'),
    { ...switches, owner_edit: true },
    { type: 'buttons', items: [{ id: 'switches', label: 'Set live switches', do: { record: 'settings', row: { care: true, sound: true } }, only_if: { source: 'settings.count', below: 1 } }] },
    { type: 'note', text: 'Plant photos, and pictures that change in front of the animal watch, go to a cloud model (Clef).' }
  ]
};

export const PACKAGE = {
  format: 'bridgit-template/1', id: 'night-watchman-for-plants', version: VERSION, kind: 'applet', name: 'Night Watchman for Plants',
  summary: "A night watchman for plants that can't shout. It checks the plants on a schedule, keeps a photo log, and sends a silent notice when they look dry or wilting. It makes a sound only when a rabbit or another animal comes to eat them.",
  runtime: { adapter: 'bridgit.package.v1', applet_key: 'night-watchman-for-plants', supports_dynamic_execution: false },
  config_schema: { type: 'object', additionalProperties: false, required: Object.keys(SETTINGS), properties: pick(0) },
  defaults: DEFAULTS,
  processing: { watches: [watch], tables, flows: FLOWS.map(({ title, starts, steps, ...f }) => ({ ...f, steps: steps.map(s => s[0]) })) },
  budget: { day_usd: 1, month_usd: 10 },
  permissions: {
    required: ['camera', 'camera.snapshot', 'interactions', 'watches', 'workflows', 'decisions', 'phone.control'], optional: ['lan_camera'],
    remote: ['A plant photo goes to a cloud AI model (Clef) every plant check (every 30 minutes by default) and when you tap Check plants now. The animal watch sends one when the picture changes or at least every 15 minutes. Paid calls count against the applet budget.'],
    automatic_grants: false
  },
  lifecycle: {
    states: ['awaiting_owner', 'active', 'paused', 'removed'],
    start: 'The owner approves the package once on the phone; the phone creates every part.',
    stop: 'Pause stops every part and keeps the records; Remove deletes every part and its permissions.',
    delete: 'Remove deletes everything the applet created on the phone.'
  },
  migration: {
    strategy: 'explicit_owner_opt_in', from: '1.1.2',
    rules: [
      'Settings, the care log, threat events and the animal watch with its counts carry over. New settings start at values that keep the 1.1.2 schedule.',
      'The Plant notices sent table (two days of send times) is deleted; the care log now holds that. One extra plant notice is possible after the update.',
      'The web portal copy of the tables is no longer part of the applet. The card is its screen.'
    ],
    rollback: 'Install the earlier revision as an update.'
  },
  data_policy: {
    backend_default: 'device_only',
    device_only: { server_registration: false, uploads: false, remote_models: true, derived_telemetry: false, queue: false },
    scope: ['device_id', 'applet_instance_id'],
    enable: "Owner approval on the phone enables camera checks and model questions. Publishing the applet's page to the web or a Muse Space is a separate owner approval.",
    disable: 'Pause or Remove on the phone. Stop before serialization/enqueue; discard queued uploads; delete server content/config/grants and confirm deletion or show pending retry; preserve local records.',
    sharing: { role: 'none' },
    retention: { local: 'Care and threat rows with their photos stay on the phone for 60 days, then the oldest go. The live switches stay until Remove.' },
    execution: 'Runs on the phone. Plant checks write a log row and may send a silent notice. The phone rings only when a model look says a plant-eating animal is at the plants and the scare sound is on.'
  },
  ui: {
    inputs: Object.fromEntries(Object.entries(SETTINGS).map(([k, [, , label, help]]) => [k, { label, help }])),
    practices: {
      contract: 'bridgit-practices/1', catalog: '1.0.0',
      review: {
        decision: 'no-new-practice',
        reason: 'Built from the standard card pieces, bounded tables and named flows. A check opens its log row before the camera so an unfinished or failed check is visible, and the flow, device and settings tables are generated from the parts that run.',
        practice_ids: ['GOV-001', 'GOV-002', 'TABLE-001', 'STATE-001', 'STATE-002', 'STATE-003', 'DATA-001', 'DATA-003', 'API-001', 'API-002', 'UPGRADE-001', 'UPGRADE-003',
          'UI-001', 'UI-002', 'UI-003', 'A11Y-002', 'LAYOUT-001', 'visible-review', 'capture-when-ready', 'frame-guidance', 'choose-before-work', 'prepare-before-presenting',
          'stop-on-close', 'recover-save-failures', 'one-primary-action']
      }
    },
    portal: { include: 'optional' },
    topology: TOPOLOGY,
    card: CARD
  },
  assets: {}
};

// ---- the page ----------------------------------------------------------------------------------------------

const xml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const BOX = { camera: [8, 12], clef: [232, 12], phone: [120, 118], speaker: [8, 224], page: [232, 224], agent: [120, 318] };
const WIDTH = 140, HEIGHT = 56;
const center = id => [BOX[id][0] + WIDTH / 2, BOX[id][1] + HEIGHT / 2];
const LINK_WORDS = { camera: 'photos', speaker: 'scare sound', clef: 'one photo', agent: 'API, MCP', page: 'snapshot' };
function diagram() {
  const lines = TOPOLOGY.links.map(l => {
    const [[x1, y1], [x2, y2]] = [center(l.from), center(l.to)];
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#7A9A86" stroke-width="2"${l.to === 'page' ? ' stroke-dasharray="5 4"' : ''}/>`;
  });
  const boxes = TOPOLOGY.nodes.map(n => {
    const [x, y] = BOX[n.id], cx = x + WIDTH / 2, hub = n.id === 'phone';
    return `<rect x="${x}" y="${y}" width="${WIDTH}" height="${HEIGHT}" rx="10" fill="${hub ? '#164D31' : '#E4F5EA'}" stroke="#164D31"/>`
      + `<text x="${cx}" y="${y + 24}" text-anchor="middle" font-size="14" font-weight="700" fill="${hub ? '#FFFFFF' : '#123524'}">${xml(n.device)}</text>`
      + `<text x="${cx}" y="${y + 43}" text-anchor="middle" font-size="12" fill="${hub ? '#FFFFFF' : '#123524'}">${hub ? 'runs everything' : LINK_WORDS[n.id]}</text>`;
  });
  const label = TOPOLOGY.links.map(l => `${name(l.from)} to ${name(l.to)}: ${l.by}`).join('. ');
  return `<figure><svg viewBox="0 0 380 386" role="img" aria-label="${xml(label)}">${lines.join('')}${boxes.join('')}</svg></figure>`;
}

/** The page for one install: pass its config to show the values it runs with; without one it shows the defaults. */
export function pageFor(config) {
  if (config) for (const k of Object.keys(config)) if (!(k in SETTINGS)) throw new Error(`Unknown setting ${k}`);
  const values = { ...DEFAULTS, ...config };
  return {
    format: 'bridgit-page/1', id: 'overnight-log', title: 'Night Watchman for Plants',
    summary: "The plants' status and care log, animal visits, how the applet runs, its devices and its configuration.",
    theme: { accent: 'jade' }, fresh_s: 86400,
    sources: { care: { table: 'care', limit: 48 }, visits: { table: 'threats', limit: 24 }, settings: { table: 'settings', limit: 1 } },
    blocks: [
      heading('Night Watchman for Plants'), ...alerts,
      { type: 'metrics', items: [...latest, switchTile('care', 'Scheduled checks'), switchTile('sound', 'Scare sound')] },
      { type: 'section', title: 'Check history' }, history,
      { type: 'gallery', photos: { $source: 'care.items' }, photo: 'photo', caption: 'state', caption_format: 'words', words: STATES, limit: 12, empty: 'No plant photos yet.' },
      { type: 'section', title: 'Animal visits' }, { type: 'table', rows: { $source: 'visits.items' }, limit: 24, columns: visitColumns, empty: 'No animal has come for the plants.' },
      { type: 'section', title: 'How it runs' }, howItRuns,
      { type: 'section', title: 'Devices' }, { type: 'rich_text', html: diagram() }, devices,
      { type: 'section', title: 'Configuration' }, configuration(k => values[k], config ? 'Value' : 'Default'), switches
    ],
    states: { empty: 'Nothing yet.', stale: 'Last updated {ago}.' }
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--page');
  if (at > 0) console.log(JSON.stringify(pageFor(JSON.parse(readFileSync(process.argv[at + 1], 'utf8'))), null, 1));
  else {
    for (const [file, value] of [['applet.json', PACKAGE], ['page.json', pageFor()]]) {
      const text = JSON.stringify(value, null, 1) + '\n';
      writeFileSync(new URL(file, import.meta.url), text);
      console.log(`${file}: ${Buffer.byteLength(text)} bytes`);
    }
    console.log(`card: ${Buffer.byteLength(JSON.stringify(CARD))} of 16384 bytes, ${CARD.pieces.length} of 24 pieces`);
  }
}
