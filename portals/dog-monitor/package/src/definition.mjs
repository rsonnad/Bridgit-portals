// The package: watches, flows, the saved-checks table, permissions and policy.
import { configSchema, defaults, inputs } from './settings.mjs';
import { card } from './card.mjs';

const $ = name => ({ $input: name });
const step = path => ({ $step: path });
const exists = (path, yes = true) => ({ step: path, exists: yes });
// A switch, as a condition: the opened row always has an id, so this holds exactly when the setting is on. It reads the
// flow's own step because an Apple host starts a button flow with an empty trigger.
const on = setting => exists('save.row_id', $(setting));

export const ACTIVITIES = {
  resting: 'Lying or sitting quietly, with eyes open or closed. Describe visible resting only; a photo cannot establish sleep.',
  eating: 'Head at or in a food bowl or eating food.',
  drinking: 'Head at a water bowl, drinking.',
  playing: 'Playing with a toy, a person or another animal.',
  moving: 'Standing, walking, running or moving around.',
  other: 'Something else, or no dog is visible.',
};
export const MOODS = {
  relaxed: 'Calm and content: loose body or soft face.',
  happy: 'Happy or playful: wagging, bouncy, play bow, open relaxed mouth.',
  alert: 'Alert or interested: ears up, watching something intently.',
  anxious: 'Anxious, stressed or fearful: tucked tail, ears back, cowering, pacing.',
  low: 'Low, bored or unwell: withdrawn, droopy, lethargic while awake.',
  unclear: "Can't tell, or no dog is visible.",
};
const photoQuestions = () => ({
  dog_present: { type: 'noul', instructions: 'Is a dog visible in the attached photo? A painting, toy or picture of a dog does not count.' },
  activity: { type: 'choice', instructions: 'If a dog is visible in the attached photo, what is it doing right now? Pick the best match.', criteria: { ...ACTIVITIES } },
  mood: { type: 'choice', instructions: 'If a dog is visible in the attached photo, what mood does its body language show?', criteria: { ...MOODS } },
});
const dinner = { flow: { $flow: 'dinner' } };

/** With the default settings both requests equal edition 2.0.3's, so an update keeps every existing count (flow.test.mjs). */
export const watches = () => [
  { id: 'main', request: {
    label: 'Dog activity samples', data: ['camera'], camera: $('monitor_camera'), questions: photoQuestions(), model: 'clef',
    interval_s: $('interval_s'), window: 1, min_readings: 1, expires_in_s: 604800, repeat: true,
    local: { change_check: true, sensitivity: $('change_sensitivity'), learn_noise: true, max_reuse_s: 900 },
    max_paid_per_hour: $('max_paid_per_hour'),
    tally: { track: 'activity', labels: Object.keys(ACTIVITIES), min_confidence: $('min_confidence'), keep_days: $('history_days'), seen: { answer: 'dog_present', min: 0.6 }, typical_gap_basis: 'continuous_seen', label_gap_s: { resting: 120, eating: 60, drinking: 60 } },
    rules: [{ id: 'no-meal-by-6pm', when: { fewer_than: 1, of: 'eating', by: $('meal_deadline') }, do: dinner }],
    start_paused: $('camera_starts_paused'), additional_cameras: $('additional_cameras'),
  } },
  { id: 'audio', request: {
    label: 'Dog sounds', start_paused: $('sound_starts_paused'), data: ['sound'], model: 'clef',
    questions: { sound: { type: 'choice', instructions: 'Classify only the attached five-second audio sample. Do not infer continuous coverage, intent, danger or dog identity. Choose unclear if the audio is silent, corrupt or too ambiguous.', criteria: {
      barking: 'A dog barking is audible.', growling: 'A dog growling is audible.',
      eating: 'Repeated nearby chewing or crunching consistent with eating; do not infer an animal identity.',
      drinking: 'Repeated nearby lapping or drinking sounds; do not infer an animal identity.',
      other: 'Audible sounds without identifiable barking, growling, eating or drinking.',
      unclear: 'Silence, unavailable sound, or cannot tell reliably.' } } },
    sound: { sensitivity: $('sound_sensitivity'), reuse_s: 300, sources: $('microphones') }, repeat: true, max_paid_per_hour: $('sound_paid_per_hour'),
    tally: { track: 'sound', labels: ['barking', 'growling', 'eating', 'drinking'], min_confidence: $('min_confidence'), keep_days: $('history_days') },
    rules: ['eating', 'drinking'].map(of => ({ id: `check-bowl-after-${of}`, when: { at_least: 1, of, within_s: 60 }, cooldown_s: $('bowl_cooldown_s'), do: dinner })),
  } },
];

/**
 * The steps every check shares. The row is opened first and finished by whichever step applies, so a run that dies
 * leaves "Not finished" rather than nothing. Every reference is guarded by an only_if on the same result: Android
 * reads a missing result as null, an Apple host ends the run.
 */
function check({ table = 'checks', kind, camera, view, ask, questions, answers, startedBy, keep, keepIf }) {
  const set = (id, only_if, values, extra = {}) => ({ id, type: 'update', only_if, table, row: step('save.row_id'), set: values, ...extra });
  const first = `${ask}.answers.${Object.keys(answers)[0]}`;
  return [
    { id: 'save', type: 'record', table, row: { ...(table === 'checks' ? { kind } : {}), outcome: 'incomplete', camera: $(camera), started_by: startedBy } },
    set('note_caller', { trigger: 'caller', exists: true }, { started_by: { $trigger: 'caller' } }),
    set('note_rule', { trigger: 'rule', exists: true }, { rule: { $trigger: 'rule' } }),
    { id: 'shot', type: 'photo', camera: $(camera), ...(view ? { view } : {}), keep: $(keep), on_error: 'skip' },
    set('no_photo', exists('shot.photo', false), { outcome: 'camera_failed' }),
    { id: ask, type: 'ask_model', only_if: exists('shot.photo'), model: 'clef', photo: step('shot.photo'), questions, on_error: 'skip' },
    set('no_answer', { all: [exists('shot.photo'), exists(first, false)] }, { outcome: 'model_failed' }),
    set('finish', exists(first), { outcome: 'done', ...Object.fromEntries(Object.keys(answers).map(q => [answers[q], step(`${ask}.answers.${q}`)])), ...(answers.activity ? { activity_confidence: step(`${ask}.confidence.activity`) } : {}) }),
    // Kept photos have their own table, so the gallery holds only photos. Last, and allowed to fail: a full phone must not lose the answer.
    { id: 'keep_photo', type: 'record', only_if: { all: [exists('shot.photo'), on(keep), ...(keepIf ? [keepIf] : [])] }, table: 'photos', row: { photo: step('shot.photo'), kind, camera: $(camera), check: step('save.row_id') }, on_error: 'skip' },
  ];
}
const PHOTO_ANSWERS = { activity: 'activity', mood: 'mood', dog_present: 'dog_present' };
const notice = (only_if, title, text) => ({ type: 'notice', only_if, title, text });
const bowlNotice = (is, title, text) => notice({ all: [{ step: 'look.answers.bowl', is }, on('meal_notices')] }, title, text);

/** dinner stays first: the card's `runs` sources read the first flow. */
export const flows = () => [
  { id: 'dinner', name: 'Dinner check', trigger: { type: 'called' }, max_paid_per_day: $('checks_per_day'), steps: [
    ...check({ kind: 'bowl', camera: 'bowl_camera', view: 'bowl', ask: 'look', startedBy: 'button', keep: 'keep_photos', answers: { bowl: 'bowl' }, questions: { bowl: { type: 'choice', instructions: "Look only at the pet's food bowl.", criteria: {
      full: 'The bowl is clearly full or nearly full.', eaten: 'The bowl is empty or clearly eaten from.', not_visible: 'No bowl is visible, or the contents cannot be determined from this photo.' } } } }),
    bowlNotice('full', 'Bowl looks full', 'The food bowl looks full in this photo.'),
    bowlNotice('eaten', 'Bowl looks eaten from', 'The bowl appears empty or partly eaten from. This photo cannot identify who ate or when.'),
    bowlNotice('not_visible', 'Bowl check inconclusive', 'The camera could not clearly see the bowl and its contents.'),
    notice({ all: [exists('look.answers.bowl', false), on('meal_notices')] }, 'Bowl check did not finish', 'The camera or the AI model did not answer, so nothing is known about the bowl. Owner checks shows which one.'),
  ] },
  { id: 'review', name: 'Check pet activity', trigger: { type: 'called' }, max_paid_per_day: $('checks_per_day'), steps: [
    ...check({ kind: 'activity', camera: 'camera', ask: 'classify', startedBy: 'button', keep: 'keep_photos', answers: PHOTO_ANSWERS, questions: photoQuestions() }),
    notice({ all: [exists('classify.answers.activity'), on('activity_notices')] }, 'Pet activity', ['Observed activity: ', step('classify.answers.activity')]),
    notice({ all: [exists('classify.answers.activity', false), on('activity_notices')] }, 'Activity check did not finish', 'The camera or the AI model did not answer, so nothing is known about your dog. Owner checks shows which one.'),
  ] },
  { id: 'moment', name: 'Moments through the day', trigger: { type: 'interval', seconds: $('moment_every_s') }, only_if: { trigger: 'at', exists: $('keep_moments') }, max_paid_per_day: 96, steps:
    check({ table: 'moments', kind: 'moment', camera: 'monitor_camera', ask: 'classify', startedBy: 'schedule', keep: 'keep_moments', keepIf: { step: 'classify.answers.dog_present', at_least: 0.75 }, answers: PHOTO_ANSWERS, questions: photoQuestions() }) },
];

export const OUTCOMES = { done: 'Done', camera_failed: 'Camera failed', model_failed: 'No answer', incomplete: 'Not finished' };
const answerColumns = () => ({
  activity: { type: 'choice', options: ['resting', 'eating', 'drinking', 'other', 'unclear', 'playing', 'moving'] },
  mood: { type: 'choice', options: ['relaxed', 'happy', 'alert', 'anxious', 'low', 'unclear'] },
  dog_present: { type: 'number' },
  activity_confidence: { type: 'number' },
});
const runColumns = () => ({
  outcome: { type: 'choice', label: 'Result', options: Object.keys(OUTCOMES) },
  camera: { type: 'text', label: 'Camera' },
  started_by: { type: 'text', label: 'Started by', description: 'button, rule, schedule or agent.' },
  rule: { type: 'text', label: 'Rule', description: 'The watch rule that started it, when one did.' },
});
/**
 * `checks` keeps its published label, limits and four first columns exactly: an Apple host refuses an update that changes
 * anything in an existing table but adding columns (LocalAppletLibrary.swift). Moments have their own table so that
 * they never push the owner's checks out of its 500 rows.
 */
export const tables = () => [{ id: 'checks', label: 'Owner checks', keep_days: 30, max_rows: 500, share_with_installer: false, columns: {
  ...answerColumns(),
  kind: { type: 'choice', label: 'Check', options: ['activity', 'bowl'] },
  bowl: { type: 'choice', label: 'Bowl', options: ['full', 'eaten', 'not_visible'] },
  ...runColumns(),
} },
{ id: 'moments', label: 'Moments', keep_days: 30, max_rows: 3000, share_with_installer: false, columns: { ...answerColumns(), ...runColumns() } },
{ id: 'photos', label: 'Kept photos', keep_days: 30, max_rows: 1000, share_with_installer: false, columns: {
  photo: { type: 'photo', label: 'Photo' },
  kind: { type: 'choice', label: 'Check', options: ['activity', 'bowl', 'moment'] },
  camera: { type: 'text', label: 'Camera' },
  check: { type: 'text', label: 'Row', description: 'id of the Owner checks or Moments row the photo belongs to.' },
} }];

export function definition(base, version) {
  // Name, library entry and other catalogue text stay as published in the previous edition.
  const d = structuredClone(base);
  return {
    format: d.format, id: d.id, version, kind: d.kind, name: d.name,
    summary: 'Check on your dog, review observed meals, rest and sounds, and see which devices do what, on a paired watch host.',
    runtime: d.runtime, config_schema: configSchema(), defaults: defaults(),
    processing: { watches: watches(), flows: flows(), tables: tables() },
    permissions: { ...d.permissions, remote: ['Photos and sound clips go to a cloud AI model (Clef) during checks you start, while the camera and sound watches run, and at a set pace if you turn on Moments. After eating or drinking sounds, or when no meal was seen by your set time, a bowl photo is also sent. Paid calls count against the applet budget.'] },
    privacy: { camera: { purpose: 'Show the photo behind a check you asked to keep, and moments of your dog’s day.', keep_when: [{ table: 'photos' }], retention_days: 30,
      never_kept: 'Camera watch photos and sound clips are never saved. Check photos are dropped unless Keep the photo with each check is on. Moments without a clearly visible dog are dropped.' } },
    ui: { inputs: inputs(), card: card(), library: { ...d.ui.library,
      highlights: [
        { title: 'Activity history', description: 'See each check, what it observed and whether it finished. Keep its photo if you want.', metrics: [] },
        ...d.ui.library.highlights.slice(1),
        { title: 'See how it works', description: 'The applet shows its devices, each step it takes and every setting in use.', metrics: [] }] },
      practices: { contract: 'bridgit-practices/1', catalog: '1.0.0', review: { decision: 'no-new-practice',
        reason: 'Adds saved-check outcomes, opt-in photos with a camera privacy block, opt-in moments, more settings, and card sections for devices, steps and setup. The watches keep their explicit start and their requests are unchanged at the default settings, so counts survive the update.',
        practice_ids: [...d.ui.practices.review.practice_ids, 'STATE-001', 'DATA-001', 'MEDIA-001', 'API-001', 'UPGRADE-001', 'UI-001', 'TABLE-001'] } } },
    migration: { strategy: 'explicit_owner_opt_in', from: '2.0.3', rules: [], rollback: d.migration.rollback },
    budget: d.budget,
    data_policy: { ...d.data_policy,
      retention: { local: 'Saved checks keep the observed activity, mood, bowl, confidence, camera and outcome for up to 30 days and 500 rows, and Moments up to 30 days and 3,000 rows. Photos are kept only when the owner turns them on, for up to 30 days. The scheduled counts cover observed samples and gaps for the chosen number of days, at most 30.', server: d.data_policy.retention.server },
      execution: 'Owner-started photo checks run in the foreground. On a supported host, started watches sample photos and classify loud sounds, and Moments, when turned on, take a photo at a set pace.' },
  };
}

/** Whole-value `$input` filling, as the phone does it (AppletPackage.resolve). */
export function fill(v, config) {
  if (Array.isArray(v)) return v.map(x => fill(x, config));
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === '$input') return structuredClone(config[v.$input]);
    return Object.fromEntries(keys.map(k => [k, fill(v[k], config)]));
  }
  return v;
}
const canonical = v => Array.isArray(v) ? '[' + v.map(canonical) + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])) + '}' : JSON.stringify(v);

/**
 * The watches of [pkg] whose counts restart when its settings go from [before] to [after]: the phone's own rule.
 * A camera tally survives a change of label or interval_s only; a sound watch survives no change.
 */
export function restarted(pkg, before, after, next = pkg) {
  const request = (p, id, c) => {
    const w = p.processing.watches.find(x => x.id === id);
    if (!w) return null;
    const r = fill(w.request, c);
    if (!r.sound) { delete r.interval_s; delete r.label; }
    return canonical(r);
  };
  return pkg.processing.watches.map(w => w.id).filter(id => request(pkg, id, before) !== request(next, id, after));
}
