// Every setting of the applet, once. The package's config_schema, defaults and ui.inputs, the card's and page's Setup
// tables, and the agent client's checks are all built from this list, so none of them can drift.
//
// `watches` names the watches whose request the setting is part of. The phone keeps a watch's counts only while its
// request is unchanged (Watches.retainsTally: all but the label and interval_s), so changing one of these restarts
// that watch's counts. Rows in the `checks` table are never touched by a settings change.
const id = { type: 'string', minLength: 1, maxLength: 64 };
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const bool = { type: 'boolean' };

export const SETTINGS = [
  { key: 'monitor_camera', group: 'Cameras', label: 'Monitoring camera', help: 'The camera the watch uses.', schema: id, value: 'rear', watches: ['main'] },
  { key: 'additional_cameras', group: 'Cameras', label: 'Additional monitoring cameras', help: 'Other cameras to sample, in order.', schema: { type: 'array', maxItems: 7, items: id }, value: [], watches: ['main'] },
  { key: 'bowl_camera', group: 'Cameras', label: 'Bowl camera', help: 'The camera that sees the bowl.', schema: id, value: 'rear', watches: [] },
  { key: 'camera', group: 'Cameras', label: 'Foreground camera', help: 'The phone lens used for a foreground pet activity photo.', schema: { type: 'string', enum: ['rear', 'front'] }, value: 'rear', watches: [] },

  { key: 'camera_starts_paused', group: 'Camera watch', label: 'Camera watch waits for Start', help: 'When off, it starts as soon as the owner approves.', schema: bool, value: true, watches: ['main'] },
  { key: 'interval_s', group: 'Camera watch', label: 'Seconds between checks', help: '10 to 3600. Unchanged frames may reuse a previous classification.', schema: int(10, 3600), value: 10, watches: [] },
  { key: 'max_paid_per_hour', group: 'Camera watch', label: 'Paid checks an hour, at most', help: 'Unchanged pictures reuse the last answer for free.', schema: int(1, 60), value: 10, watches: ['main'] },
  { key: 'change_sensitivity', group: 'Camera watch', label: 'Picture change sensitivity', help: 'High notices smaller movements and pays for more checks.', schema: { type: 'string', enum: ['low', 'normal', 'high'] }, value: 'high', watches: ['main'] },
  { key: 'min_confidence', group: 'Camera watch', label: 'Least confidence to count', help: '0.5 to 1. A less certain answer is not counted, for pictures and sounds.', schema: { type: 'number', minimum: 0.5, maximum: 1 }, value: 0.8, watches: ['main', 'audio'] },
  { key: 'meal_deadline', group: 'Camera watch', label: 'Check the bowl if no meal by', help: 'Local time, like 18:00.', schema: { type: 'string', minLength: 5, maxLength: 5 }, value: '18:00', watches: ['main'] },

  { key: 'sound_starts_paused', group: 'Sound watch', label: 'Sound watch waits for Start', help: 'When off, it starts as soon as the owner approves.', schema: bool, value: true, watches: ['audio'] },
  { key: 'microphones', group: 'Sound watch', label: 'Monitoring microphones', help: 'Microphones to listen with. Leave empty for none.', schema: { type: 'array', maxItems: 5, items: id }, value: ['builtin'], watches: ['audio'] },
  { key: 'sound_sensitivity', group: 'Sound watch', label: 'Sound sensitivity', help: 'How much louder than the quiet room a sound must be: quiet, normal or loud.', schema: { type: 'string', enum: ['quiet', 'normal', 'loud'] }, value: 'normal', watches: ['audio'] },
  { key: 'sound_paid_per_hour', group: 'Sound watch', label: 'Paid sound checks an hour, at most', help: '1 to 60.', schema: int(1, 60), value: 6, watches: ['audio'] },
  { key: 'bowl_cooldown_s', group: 'Sound watch', label: 'Seconds between bowl checks after sounds', help: '60 to 86400, for eating and for drinking separately.', schema: int(60, 86400), value: 600, watches: ['audio'] },

  { key: 'checks_per_day', group: 'Checks and history', label: 'Paid checks a day, for each button', help: '1 to 100.', schema: int(1, 100), value: 10, watches: [] },
  { key: 'history_days', group: 'Checks and history', label: 'Days of counts to keep', help: '1 to 30. Owner checks are kept 30 days.', schema: int(1, 30), value: 30, watches: ['main', 'audio'] },
  { key: 'keep_photos', group: 'Checks and history', label: 'Keep the photo with each check', help: 'Kept on this device for 30 days, then deleted.', schema: bool, value: false, watches: [] },
  { key: 'keep_moments', group: 'Checks and history', label: 'Moments through the day', help: 'Takes a photo at a set pace and keeps it when a dog is clearly visible. Each one is a paid check.', schema: bool, value: false, watches: [] },
  { key: 'moment_every_s', group: 'Checks and history', label: 'Seconds between moments', help: '900 to 86400.', schema: int(900, 86400), value: 1800, watches: [] },

  { key: 'meal_notices', group: 'Notices', label: 'Meal notices', schema: bool, value: true, watches: [] },
  { key: 'activity_notices', group: 'Notices', label: 'Activity notices', schema: bool, value: true, watches: [] },
];

export const WATCH_NAMES = { main: 'camera counts', audio: 'sound counts' };
export const DEVICE_WORDS = { rear: 'Rear lens', front: 'Front lens', builtin: 'Built-in microphone' };
/** How a value reads in a Setup table; anything else shows as it is. */
export const VALUE_WORDS = { true: 'On', false: 'Off', ...DEVICE_WORDS, low: 'Low', normal: 'Normal', high: 'High', quiet: 'Quiet', loud: 'Loud' };

export const defaults = () => Object.fromEntries(SETTINGS.map(s => [s.key, structuredClone(s.value)]));
export const configSchema = () => ({ type: 'object', additionalProperties: false, required: SETTINGS.map(s => s.key), properties: Object.fromEntries(SETTINGS.map(s => [s.key, structuredClone(s.schema)])) });
export const inputs = () => Object.fromEntries(SETTINGS.map(s => [s.key, { label: s.label, ...(s.help ? { help: s.help } : {}) }]));

function fits(schema, v) {
  if (schema.enum && !schema.enum.includes(v)) return `must be one of ${schema.enum.join(', ')}`;
  switch (schema.type) {
    case 'string': return typeof v !== 'string' ? 'must be text' : v.length < (schema.minLength ?? 0) || v.length > (schema.maxLength ?? Infinity) ? 'has the wrong length' : null;
    case 'boolean': return typeof v !== 'boolean' ? 'must be true or false' : null;
    case 'integer': case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v) || (schema.type === 'integer' && !Number.isInteger(v))) return `must be ${schema.type === 'integer' ? 'a whole number' : 'a number'}`;
      return v < (schema.minimum ?? -Infinity) || v > (schema.maximum ?? Infinity) ? `must be ${schema.minimum} to ${schema.maximum}` : null;
    case 'array': {
      if (!Array.isArray(v)) return 'must be a list';
      if (v.length > schema.maxItems) return `takes at most ${schema.maxItems}`;
      return v.map(x => fits(schema.items, x)).find(Boolean) ?? null;
    }
  }
  return 'has an unknown type';
}

const LAN = /^lan:[A-Za-z0-9-]{1,60}$/;
const isCamera = v => v === 'rear' || v === 'front' || LAN.test(v);

/** What is wrong with a complete config, in plain words; empty when the phone would accept it. [schema]: an installed edition's own. */
export function problems(config, schema = configSchema()) {
  const out = [];
  for (const k of Object.keys(config)) if (!schema.properties[k]) out.push(`${k} isn't a setting of this edition.`);
  for (const [k, s] of Object.entries(schema.properties)) {
    if (config[k] === undefined) { if (schema.required.includes(k)) out.push(`${k} is required.`); continue; }
    const why = fits(s, config[k]);
    if (why) out.push(`${k} ${why}.`);
  }
  if (out.length) return out;
  for (const k of ['monitor_camera', 'bowl_camera']) if (config[k] !== undefined && !isCamera(config[k])) out.push(`${k} must be rear, front or an enrolled camera id (lan:…).`);
  const cams = [config.monitor_camera, ...(config.additional_cameras ?? [])];
  if (!cams.slice(1).every(isCamera)) out.push('additional_cameras must hold rear, front or enrolled camera ids (lan:…).');
  if (new Set(cams).size !== cams.length) out.push('Each monitoring camera can be listed once.');
  const mics = config.microphones ?? [];
  if (!mics.every(m => m === 'builtin' || LAN.test(m))) out.push('microphones must hold builtin or enrolled camera ids (lan:…).');
  if (new Set(mics).size !== mics.length) out.push('Each microphone can be listed once.');
  if (mics.filter(m => m !== 'builtin').length > 4) out.push('At most four camera microphones.');
  if (config.meal_deadline !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(config.meal_deadline)) out.push('meal_deadline must be a local time like 18:00.');
  return out;
}

/** Setup rows. [read] gives each value: the config's (page, agent) or a `$input` blank the phone fills (card). */
export const settingRows = read => SETTINGS.map(s => ({ group: s.group, setting: s.label, key: s.key, value: read(s) }));
