// Every setting: its default, its check and the words the setup screen shows. The page, the REST API and the
// discovery document are all made from FIELDS, so nothing on a screen is out of an agent's reach.
// Keys are not settings: see secrets.mjs.
export class Invalid extends Error {
  constructor(message, field, code = 'invalid_parameter') { super(message); this.code = code; this.field = field; }
}
export const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);

const bool = d => ({ type: 'boolean', d, check: v => typeof v === 'boolean' || 'must be true or false' });
const int = (d, min, max) => ({ type: 'integer', d, min, max, check: v => (Number.isInteger(v) && v >= min && v <= max) || `must be a whole number from ${min} to ${max}` });
const money = (d, max) => ({ type: 'number', d, min: 0, max, check: v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max) || `must be from 0 to ${max}` });
const oneOf = (d, options) => ({ type: 'choice', d, options, check: v => Object.hasOwn(options, v) || `must be one of ${Object.keys(options).join(', ')}` });
const text = max => ({ type: 'text', d: null, max, check: v => v === null || (typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\r\n]/.test(v)) || `must be one line of 1 to ${max} characters, or null` });
const url = () => ({ type: 'text', d: null, max: 300, check: v => {
  if (v === null) return true;
  let u; try { u = new URL(v); } catch { return 'must be an http or https address'; }
  if (!['http:', 'https:'].includes(u.protocol) || typeof v !== 'string' || v.length > 300) return 'must be an http or https address';
  if (u.username || u.password || u.search || u.hash) return 'must not contain a user name, password or query';
  if (u.protocol === 'http:' && !isPrivate(u.hostname)) return 'must use https outside your own network';
  return true;
} });
const zone = () => ({ type: 'text', max: 60, get d() { return Intl.DateTimeFormat().resolvedOptions().timeZone; }, check: v => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return typeof v === 'string'; } catch { return 'must be a time zone like America/Chicago'; } } });
/** Home, loopback and Tailscale addresses, where plain http doesn't put a key on the internet. */
export function isPrivate(h) {
  if (h === 'localhost' || h === '[::1]' || /\.(local|lan|home\.arpa|internal|ts\.net)$/.test(h) || /^\[f[cd]/.test(h)) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h); if (!m) return false;
  const a = +m[1], b = +m[2];
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}
const f = (field, label, help) => { const { d, ...rest } = Object.getOwnPropertyDescriptors(field); return Object.defineProperties({ label, ...(help ? { help } : {}) }, { ...rest, d }); };

export const FIELDS = {
  studio: { label: 'Studio', fields: {
    enabled: f(bool(true), 'Make portraits', 'Off stops new portraits. Finished ones stay.'),
    timezone: f(zone(), 'Time zone', 'Daily and monthly limits start over at midnight here.') } },
  dog: { label: 'The dog', fields: {
    name: f(text(60), "Dog's name", 'Used in titles.'),
    description: f(text(500), 'What the dog looks like', 'Breed, colours, markings, ears, collar. A painter that never sees the photo works from these words.') } },
  phone: { label: 'Camera phone', fields: {
    url: f(url(), "Phone's Bridgit address", 'As shown in Bridgit on the phone, for example http://192.168.1.20:8080'),
    applet_id: f(text(40), 'Installed applet', 'Empty finds Doggy Portrait Maker on the phone.'),
    import_taps: f(bool(true), 'Paint photos taken from the phone', 'Picks up photos taken with the style buttons in the phone applet.'),
    poll_s: f(int(30, 10, 3600), 'Seconds between looks for new photos') } },
  camera: { label: 'Camera', fields: {
    kind: f(oneOf('rear', { rear: "The phone's rear camera", front: "The phone's front camera", house: 'A house camera added to the phone' }), 'Camera for portraits started here'),
    house_id: f(text(80), 'House camera', 'Its id on the phone. Needed only for a house camera.') } },
  check: { label: 'Dog check', fields: {
    enabled: f(bool(true), 'Check for the dog before painting', 'For photos from here. The phone checks its own.'),
    where: f(oneOf('cloud', { cloud: 'Cloud vision model', phone: 'On the phone, slower' }), 'Where the check runs'),
    min_size_percent: f(int(4, 0, 90), 'Smallest dog, percent of the photo'),
    crop: f(bool(true), 'Crop to the dog'),
    margin_percent: f(int(25, 0, 100), 'Space around the dog, percent') } },
  painter: { label: 'Painter', fields: {
    kind: f(oneOf('bridgit', { bridgit: "Bridgit's image model", service: 'Your own image service', effects: 'Photo effects' }), 'Who paints', "Bridgit's model works from a description and never gets the photo. Your own service gets the photo. Photo effects run on this computer for free."),
    bridgit_model: f(oneOf('default', { default: "The account's image model", flux: 'FLUX 3 Image Klein' }), "Bridgit's image model"),
    service_url: f(url(), 'Image service address', 'An OpenAI-compatible address ending in /v1. It receives the dog photo.'),
    service_model: f(text(100), 'Image service model'),
    shape: f(oneOf('tall', { tall: 'Tall', square: 'Square', wide: 'Wide' }), 'Shape'),
    quality: f(oneOf('medium', { low: 'Low', medium: 'Medium', high: 'High' }), 'Quality'),
    price_usd: f(money(0.05, 5), 'Expected price of one picture, in dollars', "Counted against the limits before painting, and kept when the painter doesn't report a price.") } },
  limits: { label: 'Limits', fields: {
    per_day: f(int(5, 1, 100), 'Portraits a day'),
    day_usd: f(money(0.5, 100), 'Dollars a day'),
    month_usd: f(money(5, 1000), 'Dollars a month') } },
  keep: { label: 'Keeping', fields: {
    days: f(int(365, 1, 3650), 'Days to keep portraits', 'Favourites are always kept.'),
    max: f(int(200, 10, 5000), 'Portraits to keep') } }
};

export const defaults = () => Object.fromEntries(Object.entries(FIELDS).map(([g, { fields }]) => [g, Object.fromEntries(Object.entries(fields).map(([k, x]) => [k, x.d]))]));

/** [current] with the partial [patch] applied; null resets a field to its default. Throws Invalid and changes nothing. */
export function applyPatch(current, patch) {
  if (!plain(patch)) throw new Invalid('set must be an object', 'set');
  const out = structuredClone(current);
  for (const [g, set] of Object.entries(patch)) {
    if (!Object.hasOwn(FIELDS, g)) throw new Invalid(`${g} isn't a group of settings`, g);
    if (!plain(set)) throw new Invalid(`${g} must be an object`, g);
    for (const [k, v] of Object.entries(set)) {
      const at = `${g}.${k}`;
      if (!Object.hasOwn(FIELDS[g].fields, k)) throw new Invalid(`${at} isn't a setting`, at);
      const x = FIELDS[g].fields[k];
      if (v === null) { out[g][k] = x.d; continue; }
      const ok = x.check(v);
      if (ok !== true) throw new Invalid(`${at} ${ok}`, at);
      out[g][k] = typeof v === 'string' ? v.trim() : v;
    }
  }
  if (out.camera.kind === 'house' && !out.camera.house_id) throw new Invalid('Choose which house camera to use', 'camera.house_id');
  if (out.painter.kind === 'service' && (!out.painter.service_url || !out.painter.service_model)) throw new Invalid("Your own image service needs an address and a model", out.painter.service_url ? 'painter.service_model' : 'painter.service_url');
  return out;
}

/** Stored settings with new fields filled in and values that no longer pass dropped. */
export function upgrade(stored) {
  const out = defaults();
  for (const [g, { fields }] of Object.entries(FIELDS)) for (const [k, x] of Object.entries(fields)) {
    const v = plain(stored?.[g]) ? stored[g][k] : undefined;
    if (v !== undefined && x.check(v) === true) out[g][k] = v;
  }
  return out;
}

/** What an agent or the setup screen needs to draw and check the settings. */
export const schema = () => Object.entries(FIELDS).map(([id, g]) => ({ id, label: g.label, fields: Object.entries(g.fields).map(([k, x]) => ({
  path: `${id}.${k}`, label: x.label, ...(x.help ? { help: x.help } : {}), type: x.type, default: x.d,
  ...(x.options ? { options: x.options } : {}), ...(x.min !== undefined ? { min: x.min, max: x.max } : x.max ? { max_length: x.max } : {}) })) }));

// ---- styles ---------------------------------------------------------------------------------------------------

export const EFFECTS = ['oil', 'watercolour', 'pop-art', 'pencil'];
export const BUILT_IN = [
  { id: 'oil', name: 'Oil painting', prompt: 'A classical oil painting with rich colour, visible brushwork and a dark, softly lit background.', effect: 'oil', enabled: true },
  { id: 'watercolour', name: 'Watercolour', prompt: 'A loose watercolour on textured paper with soft washes, gentle edges and a pale background.', effect: 'watercolour', enabled: true },
  { id: 'pop-art', name: 'Pop art', prompt: 'A bold pop art print with flat bright colours, thick outlines and a plain colour background.', effect: 'pop-art', enabled: true },
  { id: 'pencil', name: 'Pencil sketch', prompt: 'A detailed graphite pencil drawing on white paper with fine fur texture and careful shading.', effect: 'pencil', enabled: true }
];
export function style(id, input, prev) {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) throw new Invalid('id must be 1 to 32 lowercase letters, digits or dashes', 'id');
  if (!plain(input)) throw new Invalid('style must be an object', 'style');
  for (const k of Object.keys(input)) if (!['name', 'prompt', 'effect', 'enabled'].includes(k)) throw new Invalid(`${k} isn't part of a style`, k);
  const s = { effect: 'oil', enabled: true, ...prev, ...input, id };
  if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > 40) throw new Invalid('name must be 1 to 40 characters', 'name');
  if (typeof s.prompt !== 'string' || !s.prompt.trim() || s.prompt.length > 1000) throw new Invalid('prompt must be 1 to 1000 characters', 'prompt');
  if (!EFFECTS.includes(s.effect)) throw new Invalid(`effect must be one of ${EFFECTS.join(', ')}`, 'effect');
  if (typeof s.enabled !== 'boolean') throw new Invalid('enabled must be true or false', 'enabled');
  return { id, name: s.name.trim(), prompt: s.prompt.trim(), effect: s.effect, enabled: s.enabled };
}
