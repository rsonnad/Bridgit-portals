// The card on the phone, in managed pieces: now, history, how it works, devices, setup.
// Setup and device cells are `$input` blanks, so the card always shows the settings the installed applet runs with.
import { DEVICE_WORDS, VALUE_WORDS, settingRows, defaults } from './settings.mjs';
import { cardDeviceRows } from './topology.mjs';

const src = path => ({ $source: path });
export const ACTIVITY_WORDS = { resting: 'Resting', eating: 'Eating', drinking: 'Drinking', playing: 'Playing', moving: 'Moving', other: 'Other activity', unclear: 'Unclear' };
export const SOUND_WORDS = { barking: 'Barking', growling: 'Growling', eating: 'Eating sounds', drinking: 'Drinking sounds' };
export const BOWL_WORDS = { full: 'Full', eaten: 'Eaten from', not_visible: 'Not in view' };
export const KIND_WORDS = { activity: 'Activity', bowl: 'Bowl' };
export const OUTCOME_WORDS = { done: 'Done', camera_failed: 'Camera failed', model_failed: 'No answer', incomplete: 'Not finished' };

export const sources = () => ({
  activity: { watch: { $watch: 'main' }, read: 'tally' },
  camera: { watch: { $watch: 'main' }, read: 'status' },
  sounds: { watch: { $watch: 'audio' }, read: 'tally' },
  mic: { watch: { $watch: 'audio' }, read: 'status' },
  last_check: { runs: 'workflow', step: 'look' },
  owner_checks: { table: 'checks', limit: 50 },
  moments: { table: 'moments', limit: 50 },
  photos: { table: 'photos', limit: 24 },
});

/** What the page and the card both show from live data. */
export const NOW = () => ({ type: 'metrics', items: [
  { label: 'Camera watch', value: src('camera.user_paused'), format: 'words', words: { true: 'Stopped', false: 'Running' }, empty: 'Unknown' },
  { label: 'Sound watch', value: src('mic.user_paused'), format: 'words', words: { true: 'Stopped', false: 'Running' }, empty: 'Unknown' },
  { label: 'Dog last seen', value: src('activity.last_seen_at'), format: 'ago', empty: 'Not yet' },
  { label: 'In the last photo', value: src('camera.last_check.answers.activity.choice'), format: 'words', words: ACTIVITY_WORDS, empty: 'No photo yet' },
  { label: 'Watched today', value: src('activity.today.watched_minutes'), format: 'minutes', empty: 'Nothing yet' },
  { label: 'Bowl at last check', value: src('last_check.answers.bowl'), format: 'words', words: BOWL_WORDS, empty: 'Not checked' },
] });
const today = (name, activity, format, empty) => ({ label: name, value: src(`activity.today.labels.${activity}.${format === 'minutes' ? 'minutes' : 'episodes'}`), format, empty });
/**
 * For the page only. The web renderer lists arrays, not the counts object the TODAY table reads, and it does not sort
 * a timeline (episodes come oldest first), so the page shows today and the latest times as tiles.
 */
export const TODAY_TILES = () => ({ type: 'metrics', items: [
  today('Meals seen today', 'eating', 'number', 'Nothing yet'), today('Drinks seen today', 'drinking', 'number', 'Nothing yet'), today('Resting today', 'resting', 'minutes', 'Nothing yet'),
  today('Playing today', 'playing', 'minutes', 'Nothing yet'), today('Moving today', 'moving', 'minutes', 'Nothing yet'),
  { label: 'Barking heard today', value: src('sounds.today.labels.barking.episodes'), format: 'number', empty: 'Nothing yet' },
] });
export const LAST_TILES = () => ({ type: 'metrics', items: [
  { label: 'Last seen eating', value: src('activity.last.eating'), format: 'ago', empty: 'Not yet' }, { label: 'Last seen drinking', value: src('activity.last.drinking'), format: 'ago', empty: 'Not yet' },
  { label: 'Last seen resting', value: src('activity.last.resting'), format: 'ago', empty: 'Not yet' }, { label: 'Last barking heard', value: src('sounds.last.barking'), format: 'ago', empty: 'Not yet' },
] });
export const TODAY = () => ({ type: 'table', rows: src('activity.today.labels'), columns: [
  { key: '$key', label: 'Activity', format: 'words', words: ACTIVITY_WORDS }, { key: 'episodes', label: 'Episodes', format: 'number' }, { key: 'minutes', label: 'Minutes', format: 'number' }],
  empty: 'Nothing counted yet today.' });
export const EPISODES = limit => ({ type: 'timeline', items: src('activity.episodes'), time: 'start', label: 'label', label_format: 'words', label_words: ACTIVITY_WORDS, detail: 'minutes', limit, empty: 'No episodes yet. Missing coverage is unknown.' });
export const SOUNDS = limit => ({ type: 'timeline', items: src('sounds.episodes'), time: 'start', label: 'label', label_format: 'words', label_words: SOUND_WORDS, limit, empty: 'No sound episodes recorded.' });
export const CHECKS = limit => ({ type: 'table', rows: src('owner_checks.items'), limit, columns: [
  { key: 'at', label: 'When', format: 'ago' }, { key: 'kind', label: 'Check', format: 'words', words: KIND_WORDS }, { key: 'outcome', label: 'Result', format: 'words', words: OUTCOME_WORDS },
  { key: 'activity', label: 'Activity', format: 'words', words: ACTIVITY_WORDS }, { key: 'bowl', label: 'Bowl', format: 'words', words: BOWL_WORDS }],
  empty: 'No checks yet.' });
export const MOMENTS = limit => ({ type: 'table', only_if: { source: 'moments.count', at_least: 1 }, rows: src('moments.items'), limit, columns: [
  { key: 'at', label: 'Moment', format: 'ago' }, { key: 'outcome', label: 'Result', format: 'words', words: OUTCOME_WORDS },
  { key: 'activity', label: 'Activity', format: 'words', words: ACTIVITY_WORDS }] });

export const PHOTOS = limit => ({ type: 'gallery', photos: src('photos.items'), photo: 'photo', caption: 'at', caption_format: 'time', limit, empty: 'No photos kept. They are off unless you turn them on in the settings.' });

const header = (title, text) => ({ type: 'header', title, ...(text ? { text } : {}) });
const watchButton = (watch, paused, label, confirm) => ({ label, do: { method: 'POST', path: ['/v1/watches/', { $watch: watch }, '/pause'], body: { paused } }, ...(confirm ? { confirm } : {}) });

// The card has room for one line a path; the page has the numbered steps.
export const PATH_ROWS = [
  { id: 'camera', when: 'Camera watch: at your set pace', then: 'Photo, compare on this device, ask Clef only if it changed, count', fails: 'Leaves a gap, shown as unknown' },
  { id: 'sound', when: 'Sound watch: each loud sound', then: 'Five seconds to Clef, count', fails: 'Not counted' },
  { id: 'heard', when: 'Eating or drinking heard', then: 'Bowl check', fails: 'Dropped if one is running' },
  { id: 'deadline', when: 'No meal seen by your set time', then: 'Bowl check', fails: 'Quiet if the camera took no photos today' },
  { id: 'bowl', when: 'Check bowl now', then: 'Open a row, photo, ask Clef, finish the row, notice', fails: 'The row says what failed; no paid retry' },
  { id: 'activity', when: 'Check pet activity', then: 'Open a row, photo, ask Clef, finish the row, notice', fails: 'The row says what failed; no paid retry' },
  { id: 'moments', when: 'Moments, if turned on: at your set pace', then: 'Same check, no notice; keeps the photo if a dog is clear', fails: 'The row says what failed' },
];

export function card() {
  return {
    title: 'Dog Monitor', sources: sources(), fresh_s: 120,
    states: { empty: 'No visible activity samples yet. Gaps and absence are unknown.' },
    pieces: [
      { type: 'header', eyebrow: 'Bridgit applet', text: 'Dog activity and sound' },
      NOW(),
      { type: 'buttons', items: [
        { label: 'Check pet activity', do: { flow: { $flow: 'review' } } },
        { label: 'Check bowl now', style: 'primary', do: { flow: { $flow: 'dinner' } } },
        { label: 'Refresh', do: { refresh: true } },
        { label: 'Pause', do: { pause_applet: true } }] },
      { type: 'buttons', items: [
        watchButton('main', false, 'Start camera watch', 'Start sending camera photos to Clef for paid classification? A bowl check may turn the selected network camera to its saved position.'),
        watchButton('main', true, 'Stop camera watch'),
        watchButton('audio', false, 'Start sound watch', 'Send loud clips from the selected microphones to Clef? Eating or drinking sounds can start a paid bowl photo, and may turn the network camera.'),
        watchButton('audio', true, 'Stop sound watch')] },

      header('History', 'The number under an episode is its length in minutes.'),
      TODAY(), EPISODES(5), SOUNDS(10), CHECKS(20), MOMENTS(20),
      PHOTOS(12),
      { type: 'note', text: 'Sampled observations, not continuous coverage. Gaps and absence are unknown.' },

      header('How it works'),
      { type: 'table', rows: PATH_ROWS.map(({ id, ...r }) => r), columns: [{ key: 'when', label: 'When' }, { key: 'then', label: 'Then' }, { key: 'fails', label: 'If it fails' }] },

      header('Devices'),
      { type: 'table', rows: cardDeviceRows(), group_by: 'group', columns: [
        { key: 'device', label: 'Device', format: 'words', words: DEVICE_WORDS }, { key: 'role', label: 'What it does' }, { key: 'link', label: 'Connection' }] },
      { type: 'table', only_if: { source: 'camera.spec.additional_cameras', exists: true }, rows: src('camera.spec.additional_cameras'), columns: [{ key: 'value', label: 'Also takes turns watching', format: 'words', words: DEVICE_WORDS }] },
      { type: 'table', rows: src('mic.spec.sound.sources'), columns: [{ key: 'value', label: 'Listening with', format: 'words', words: DEVICE_WORDS }], empty: 'No microphone chosen.' },

      header('Setup'),
      { type: 'table', group_by: 'group', rows: settingRows(s => ({ $input: s.key })).filter(r => !Array.isArray(defaults()[r.key])).map(({ key, ...r }) => r), columns: [
        { key: 'setting', label: 'Setting' }, { key: 'value', label: 'Now', format: 'words', words: VALUE_WORDS }] },
      { type: 'note', text: 'Change these in Installed applets, or ask your managing agent to propose a change for you to approve. Extra cameras and microphones are listed under Devices.' },
    ],
  };
}
