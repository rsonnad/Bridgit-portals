// Builds card.html (compacted) and applet.json from src/card.html. Run: node build.mjs from this folder.
// The flow, devices, moves, verdicts, judge questions and agent calls are declared here once, as the card's data.
// The card draws them and an agent reads the same text from the installed package, so the two cannot differ.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const dir = new URL('.', import.meta.url);
const MAX_ASSET_BYTES = 49152; // the phone and the registry both refuse a larger asset

// Drops indentation, whole-line // comments and line breaks that carry no meaning. Names and logic stay as written.
export function compact(html) {
  let script = false, out = '';
  for (const raw of html.split('\n')) {
    const line = raw.trim();
    if (line === '<script>') script = true;
    if (!line || (script && line.startsWith('//'))) continue;
    out += line + (script ? (/[;,{]$/.test(line) ? '' : '\n') : (/[>}]$/.test(line) ? '' : '\n'));
    if (line === '</script>') script = false;
  }
  return out;
}
const card = compact(readFileSync(new URL('src/card.html', dir), 'utf8'));
const cardBytes = Buffer.byteLength(card);
if (cardBytes > MAX_ASSET_BYTES) throw new Error(`The card is ${cardBytes} bytes; an asset may hold ${MAX_ASSET_BYTES}.`);
writeFileSync(new URL('card.html', dir), card);

// What each move trains [strength, cardio, balance, mobility], its effort (MET), difficulty, and how a goal counts it.
const moves = {
  squat: { n: 'Squats', c: '#ff7a45', w: [0.8, 0.5, 0.25, 0.55], met: 5.5, d: 2, axis: 0, goal: 'reps', depth: true },
  pushup: { n: 'Push-ups', c: '#ff4fd8', w: [1, 0.45, 0.2, 0.2], met: 8, d: 3, axis: 0, goal: 'reps', depth: true },
  plank: { n: 'Plank', c: '#ffd23d', w: [0.7, 0.1, 0.45, 0.1], met: 4, d: 2, axis: 0, goal: 'seconds' },
  balance: { n: 'One-leg balance', c: '#3de0ff', w: [0.2, 0.05, 1, 0.3], met: 2.5, d: 2, axis: 2, goal: 'seconds' },
  jacks: { n: 'Jumping jacks', c: '#c6ff3d', w: [0.2, 1, 0.2, 0.45], met: 8, d: 1, axis: 1, goal: 'reps' },
  knees: { n: 'High knees', c: '#9b7bff', w: [0.3, 1, 0.35, 0.35], met: 8.5, d: 2, axis: 1, goal: 'reps' },
  moving: { n: 'Moving', c: '#7f8bb0', w: [0.15, 0.55, 0.2, 0.3], met: 4, d: 1, axis: 1 },
  rest: { n: 'Resting', c: '#39425f', w: [0, 0, 0, 0], met: 1.5, d: 0 },
};
const bones = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28],
  [27, 29], [28, 30], [29, 31], [30, 32], [27, 31], [28, 32], [15, 19], [16, 20], [0, 11], [0, 12]];

const verdicts = {
  verified: { name: 'Verified', mark: '✓', color: '#c6ff3d', means: 'The camera saw every goal met. Without a routine: moving for at least half the time.' },
  partial: { name: 'Partly done', mark: '½', color: '#ffb53d', means: 'Some of it was seen, not all. Without a routine: moving for 20 to 49% of the time.' },
  not_verified: { name: 'Not verified', mark: '✕', color: '#ff5d6c', means: 'You were in view and none of the asked moves were seen.' },
  unclear: { name: 'Couldn’t tell', mark: '?', color: '#8a93b2', means: 'Goals not met, and your body was in view for less than the setting asks. Not a “no”.' },
  self_reported: { name: 'You logged it', mark: '✎', color: '#3de0ff', means: 'Logged by the owner without the camera. Never counts as verified.' },
};

// One line per setting: column, label, minimum, maximum.
const fields = [['camera', 'Camera'], ['seconds', 'Seconds', 20, 60], ['weight_kg', 'Weight (kg, for calories)', 30, 200],
  ['min_visible_pct', 'Body in view needed (%)', 20, 95], ['voice', 'Spoken countdown'], ['judge', 'Second opinion']];

const states = { requested: 'Asked for', running: 'Running', done: 'Done', failed: 'Failed', cancelled: 'Cancelled', expired: 'Expired' };
// The four scores: name, colour, and what to say when nothing trained it.
const axes = [['Strength', '#ff7a45', 'No strength moves found'], ['Cardio', '#ff4fd8', 'Little continuous movement'], ['Balance', '#3de0ff', 'No balance holds found'], ['Mobility', '#c6ff3d', 'Small range of motion']];
// Reasons the camera can't start. For these the card also offers to log the workout without it.
const camera_errors = {
  viewfinder_required: 'This Bridgit version doesn’t let a card track your body yet. Nothing was recorded.',
  not_found: 'This device has no body tracking. Use an Android phone or tablet.',
  not_available: 'This device has no body tracking. Use an Android phone or tablet.',
  capability_disabled: 'The camera is switched off in Bridgit. Turn it on, then start again.',
  permission_denied: 'This applet isn’t allowed to use the camera. Allow it in Bridgit, then start again.',
  sensor_busy: 'The camera is busy. Close the other camera, then start again.',
};

// The flow, in order. A check's row in the checks table logs these ids with ok, run, fail or skip.
const steps = [
  { id: 'request', title: 'Start', does: 'Begins when you tap Start. An agent can ask for a check, never start the camera.', needs: 'The open card. Optional: a requested row in checks.', fails: 'A request past its due time becomes expired.', keeps: 'A checks row, state running.' },
  { id: 'settings', title: 'Read settings and routine', does: 'Takes package values, then the settings row, then the routine asked for or the default one.', needs: 'The settings table.', fails: 'A value out of range is named in Setup and not used.', keeps: 'The routine’s id and name on the check.' },
  { id: 'camera', title: 'Open the camera', does: 'Starts body tracking on this device.', needs: 'Camera permission, an unlocked phone, a free camera, on-device body tracking.', fails: 'The check fails with the reason. You can log it without the camera.', keeps: 'Nothing yet.' },
  { id: 'frame', title: 'Find your whole body', does: 'Waits for 6 of 8 frames with head, shoulders, hips and legs, then counts down.', needs: 'You, 2–3 m away.', fails: 'Says what it can’t see. After 6 s you can start anyway.', keeps: 'Body points in memory.' },
  { id: 'track', title: 'Track the set', does: 'Reads 33 body points a frame until time is up or you tap Stop.', needs: 'The card open and the phone answering.', fails: 'Five retries, then the camera stops and the check fails.', keeps: 'Points and small pictures, in memory for 15 minutes.' },
  { id: 'measure', title: 'Measure', does: 'Turns points into joint angles, seconds into moves, cycles into reps, then scores.', needs: 'At least 5 frames.', fails: 'The check fails: you weren’t seen.', keeps: 'Moves, reps, depth, scores, calories.' },
  { id: 'verify', title: 'Check against the goals', does: 'Compares what was seen with the routine and gives a verdict.', needs: 'The measurements.', fails: 'Too little in view gives “Couldn’t tell”, not a “no”.', keeps: 'The verdict, its reason and each goal’s time in the set.' },
  { id: 'save', title: 'Save the evidence', does: 'Writes numbers to History before anything leaves the phone.', needs: 'The checks table.', fails: 'Shows “Not saved” and Save again; the result stays on screen.', keeps: 'Checks row, state done, 365 days. No pictures.' },
  { id: 'judge', title: 'Ask for a second opinion', does: 'Sends the numbers to Jev. It comments and never changes the verdict.', needs: 'Internet and Second opinion on.', fails: 'Gives up after 20 s; your result stands.', keeps: 'Difficulty, focus and effort.' },
  { id: 'share', title: 'Record the workout', does: 'Adds the workout record; the web portal gets it only if you turned it on.', needs: 'The workouts table.', fails: 'Logged as failed; History is already saved.', keeps: 'Workouts row, 365 days.' },
];

// Where each part runs. link says how a device connects to the phone; one without a link is not connected.
const devices = [
  { id: 'agent', kind: 'agent', required: false, name: 'Your agent', role: 'Asks for checks, sets routines and settings, reads results.', runs: 'wherever you run it' },
  { id: 'phone', kind: 'android_phone_or_tablet', required: true, name: 'This phone or tablet', role: 'Camera, body tracking, screen, voice and History.', runs: 'every step except the second opinion', link: 'Agent ↔ phone, Bridgit API with your agent’s key: settings, requests and results. No pictures.' },
  { id: 'judge', kind: 'cloud_model', required: false, name: 'Jev, a cloud AI model', role: 'Second opinion on the numbers.', runs: 'the second opinion', link: 'Phone → Jev, HTTPS through Bridgit, once a check: workout numbers and your weight. No pictures.' },
  { id: 'portal', kind: 'web_portal', required: false, name: 'Your web portal', role: 'Shows workouts in a browser.', runs: 'display only', link: 'Phone → portal, only if you turn it on: scores, moves and verdict. No pictures.' },
  { id: 'apple', kind: 'iphone_ipad_mac', required: false, state: 'No camera checks', name: 'iPhone, iPad and Mac', role: 'Bridgit has no body tracking there, so a workout can only be logged.', runs: 'nothing in a camera check' },
];

const base = '/v1/applets/installed/{id}';
const api = [
  ['Find this applet’s id', 'GET /v1/applets/installed'],
  ['Read this flow, devices and verdicts', `GET ${base}/development → package.ui.card.data`],
  ['Read settings and routines', `GET ${base}/tables/settings/rows`],
  ['Change settings', `POST ${base}/tables/settings/rows {"row":{"kind":"settings","seconds":30,"judge":false}}; later PATCH …/rows/{row} {"set":{"seconds":45}}`],
  ['Back to defaults', `DELETE ${base}/tables/settings/rows/{row}`],
  ['Add a routine', `POST ${base}/tables/settings/rows {"row":{"kind":"routine","name":"Morning","seconds":45,"active":true,"goals":[{"move":"squat","reps":10,"depth_deg":100},{"move":"plank","seconds":15}]}}`],
  ['Ask for a check', `POST ${base}/tables/checks/rows {"row":{"state":"requested","routine":"{routine row id}","note":"Before lunch?","due_at":"2027-01-05T12:00:00Z"}}`],
  ['Read status, verdicts, evidence and step logs', `GET ${base}/tables/checks/rows`],
  ['Withdraw a request', `PATCH ${base}/tables/checks/rows/{row} {"set":{"state":"cancelled"}}`],
  ['Pause the applet', `POST ${base}/pause {"paused":true}`],
];

const questions = {
  difficulty: { type: 'choice', instructions: 'How hard was this short workout for an average adult, judged from the moves, reps, depth, tempo and how long they kept going?',
    criteria: { easy: 'Mostly light movement or resting; few or shallow reps.', moderate: 'Steady work: a fair number of reps at a normal depth and pace.', hard: 'Demanding: push-ups, deep or fast reps, or long holds with little rest.', elite: 'Athlete level: high reps at speed and depth across most of the time, no rest.' } },
  focus: { type: 'choice', instructions: 'What did this workout mainly train?',
    criteria: { strength: 'Muscle work: squats, push-ups, planks dominate.', cardio: 'Heart rate: jumping jacks, high knees, fast continuous movement dominate.', balance: 'Stability: one-leg holds or steady planks dominate.', mixed: 'A real mix, no single focus.' } },
  effort: { type: 'choice', instructions: 'How much effort did the person put in, from intensity per second and how much of the time they were active?',
    criteria: { light: 'Easy pace, lots of pauses.', steady: 'Kept moving at a comfortable pace.', strong: 'Pushed hard most of the time.', all_out: 'Maximum effort the whole time.' } },
  consistency: { type: 'noul', instructions: 'How consistent was the movement from start to finish (reps keep their depth and pace, little slowing)? 1 = perfectly consistent.' },
  beginner_friendly: { type: 'noul', instructions: 'How suitable would this exact routine be for a beginner? 1 = very suitable.' },
};
const judge_labels = { difficulty: 'Difficulty', focus: 'Main focus', effort: 'Effort', consistency: 'Consistency start to finish', beginner_friendly: 'Beginner friendly' };

const text = (label, description) => ({ type: 'text', label, ...(description ? { description } : {}) });
const whole = (label, description) => ({ type: 'integer', label, description });
const input = name => ({ $input: name });

const pkg = {
  format: 'bridgit-template/1',
  id: 'exercise-check',
  version: '1.3.0',
  kind: 'applet',
  name: 'Exercise check',
  summary: 'Move for 20-60 seconds in front of the phone: it tracks 33 body points in every frame, counts your moves and checks them against your routine. Each check keeps its verdict, evidence and step log, with scores, calories and an AI judge’s second opinion.',
  runtime: { adapter: 'bridgit.package.v1', applet_key: 'exercise-check', status: 'installable_package', supports_dynamic_execution: false },
  config_schema: {
    type: 'object',
    properties: {
      camera: { type: 'string', enum: ['front', 'rear'] },
      seconds: { type: 'integer', minimum: 20, maximum: 60 },
      weight_kg: { type: 'integer', minimum: 30, maximum: 200 },
      voice: { type: 'boolean' },
      judge: { type: 'boolean' },
      min_visible_pct: { type: 'integer', minimum: 20, maximum: 95 },
    },
    required: ['camera', 'seconds', 'weight_kg', 'voice', 'judge', 'min_visible_pct'],
    additionalProperties: false,
  },
  defaults: { camera: 'front', seconds: 45, weight_kg: 70, voice: true, judge: true, min_visible_pct: 60 },
  observation_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  metrics: [],
  processing: { tables: [
    // Unchanged since 1.2.2, so an update keeps every saved workout.
    { id: 'workouts', label: 'Workouts', keep_days: 365, max_rows: 1000,
      columns: { result: { type: 'json', label: 'Workout result', description: 'One completed workout: kind and at (milliseconds), label, numeric metrics (score, calories), items of moves with reps/seconds, and judge answers with value/confidence. No images or free text.' } } },
    { id: 'checks', label: 'Checks', keep_days: 365, max_rows: 200, columns: {
      state: { type: 'choice', label: 'State', options: ['requested', 'running', 'done', 'failed', 'cancelled', 'expired'], description: 'An agent adds requested. The card moves it to running, then done, failed, cancelled or expired.' },
      verdict: { type: 'choice', label: 'Verdict', options: Object.keys(verdicts), description: 'Set by the card when a check is done.' },
      routine: text('Routine', 'Row id of a routine in the settings table, or free for any moves.'),
      routine_name: text('Routine name'),
      note: text('Note', 'Shown to the owner with a request.'),
      due_at: { type: 'time', label: 'Due' },
      started_at: { type: 'time', label: 'Started' },
      finished_at: { type: 'time', label: 'Finished' },
      step: text('Latest step', 'Id of the newest flow step.'),
      steps: { type: 'json', label: 'Step log', description: 'List of {id, s: ok|run|fail|skip, ms, note}, in the order the steps ran.' },
      score: whole('Score', '0 to 100.'),
      reps: whole('Reps', 'All counted reps.'),
      evidence: { type: 'json', label: 'Evidence', description: 'source (pose or self), why, goals [{move, want, unit, got, ok, depth, depth_want, from_s, to_s}], seconds, frames, fps, seen_pct, active_s, items, scores [strength, cardio, balance, mobility], calories, level and judge. Numbers and words only, no pictures.' },
      error: text('Problem'),
      workout: text('Workout', 'Row id in the workouts table.'),
    } },
    { id: 'settings', label: 'Settings and routines', keep_days: 3650, max_rows: 40, columns: {
      kind: { type: 'choice', label: 'Kind', options: ['settings', 'routine'], description: 'The newest settings row is in force; its empty columns use the package values. Each routine is its own row.' },
      name: text('Name', 'Routines only.'),
      active: { type: 'boolean', label: 'Default routine', description: 'Routines only. The newest active routine is used when nothing else is picked.' },
      seconds: whole('Seconds', '20 to 60.'),
      goals: { type: 'json', label: 'Goals', description: 'Routines only: 1 to 6 of {move, reps} for squat, pushup, jacks or knees, or {move, seconds} for plank or balance. Optional depth_deg (40 to 170) for squat and pushup: the joint must bend at least to this angle.' },
      camera: { type: 'choice', label: 'Camera', options: ['front', 'rear'] },
      weight_kg: whole('Weight in kg', '30 to 200, for calories.'),
      min_visible_pct: whole('Body in view needed', '20 to 95 percent. Below it, unmet goals give unclear.'),
      voice: { type: 'boolean', label: 'Spoken countdown' },
      judge: { type: 'boolean', label: 'Second opinion', description: 'false keeps every number on the phone.' },
    } },
  ] },
  permissions: { required: ['camera', 'interactions', 'judgment', 'speaker', 'applet_data'], optional: [], remote: ['Your workout summary (no pictures) goes to a cloud AI model for a second opinion, after owner approval. You can turn this off in the applet’s Setup.'], automatic_grants: false },
  lifecycle: {
    states: ['awaiting_owner', 'active', 'paused', 'removed'],
    start: 'The owner approves the package once on the phone; the phone creates the card and its tables.',
    stop: 'Nothing runs in the background: the camera is on only while a set is being tracked on the open card.',
    delete: 'Remove deletes the card, its tables and its permissions.',
  },
  migration: { strategy: 'explicit_owner_opt_in', from: '1.2.4', rules: ['A revision that adds a permission waits for the owner.', 'Adds the checks and settings tables. The workouts table and its rows stay as they are.'], rollback: 'Install the earlier revision as an update. It removes the checks and settings tables; workouts stay.' },
  ui: {
    inputs: {
      camera: { label: 'Camera', help: 'front: you see yourself while you move.' },
      seconds: { label: 'Default length of a set (seconds)', help: '20 to 60. You can pick another on the card.' },
      weight_kg: { label: 'Weight in kg (for calories)', help: 'Changeable on the card.' },
      voice: { label: 'Spoken countdown', help: 'The phone says 3, 2, 1, go and reads out your result.' },
      judge: { label: 'Second opinion', help: 'Sends the workout’s numbers to a cloud AI model. No pictures.' },
      min_visible_pct: { label: 'Body in view needed (%)', help: '20 to 95. Below this, unmet goals show “Couldn’t tell”.' },
    },
    card: {
      asset: 'card.html',
      title: 'Exercise check',
      data: { camera: input('camera'), seconds: input('seconds'), weight_kg: input('weight_kg'), voice: input('voice'), judge: input('judge'), min_visible_pct: input('min_visible_pct'),
        steps, devices, verdicts, states, camera_errors, fields, axes, moves, api, questions, judge_labels, bones },
    },
    portal: { records: { kind: 'workout', title: 'Workouts', table: 'workouts', column: 'result' } },
    practices: {
      contract: 'bridgit-practices/1',
      catalog: '1.0.0',
      review: {
        decision: 'no-new-practice',
        reason: 'Body tracking runs locally. The optional hosted judgment uses summary numbers. Polling stops after a lost phone, a check is saved before the judge is asked, a failed save keeps the result and offers a retry, and deletes need a second tap.',
        practice_ids: ['GOV-001', 'PERF-001', 'STATE-001', 'STATE-003', 'DATA-001', 'DATA-002', 'DATA-003', 'UI-001', 'visible-review', 'capture-when-ready', 'frame-guidance', 'recover-save-failures',
          'one-primary-action', 'UI-002', 'UI-003', 'A11Y-002', 'LAYOUT-001', 'UPGRADE-003'],
      },
      exceptions: [{
        id: 'exercise-check-custom-card-1-3-0',
        practice: 'UI-001',
        target: '/assets/card.html',
        reason: 'The custom card coordinates live pose timing, a framing guide and evidence replay.',
        alternative: 'Move History and Setup to managed components when a card can mix them with a live canvas.',
        acceptance: ['Verify capture, explicit stop and bounded retries after loss of the phone.', 'Verify a verdict is saved before the judge is asked and stays the same after it answers.'],
        review_on: 'next change to the custom card',
      }],
    },
  },
  data_policy: {
    backend_default: 'device_only',
    device_only: { server_registration: false, uploads: false, remote_models: true, derived_telemetry: false, queue: false },
    scope: ['device_id', 'applet_instance_id'],
    sharing: { role: 'none', people: 'Only you see your results: on the phone, through agents you manage, and on your private web portal if you turn it on.' },
    retention: {
      local: 'Body points and small replay pictures stay in the phone’s memory for 15 minutes after a set, then are deleted. Checks (verdict, numbers, step log) and workout summaries are kept in the declared tables for 365 days; settings and routines until you delete them.',
      server: 'Only if you turn on the web portal for this applet: each set’s verdict, scores, calories, moves and reps (numbers and words, never pictures), kept 30 days in your private portal. The judge gets only the numbers listed on the card; Bridgit keeps nothing from it.',
    },
    enable: 'Owner approval on the phone.',
    disable: 'Remove on the phone. Second opinion can be turned off by itself in Setup.',
    execution: 'Body tracking, counting and the verdict run on the phone with ML Kit (offline, free): no picture leaves the phone. After each set the card sends a short summary of numbers to the Jev judge through Bridgit for its second opinion (one cheap text call), unless that is off.',
  },
  budget: { day_usd: 1, month_usd: 10 },
  assets: { 'card.html': { media_type: 'text/html', text: card, sha256: createHash('sha256').update(card, 'utf8').digest('hex') } },
};

const out = JSON.stringify(pkg, null, 1) + '\n';
writeFileSync(new URL('applet.json', dir), out);
console.log(`applet.json: ${Buffer.byteLength(out)} of 131072 bytes; card asset: ${cardBytes} of ${MAX_ASSET_BYTES} bytes`);
