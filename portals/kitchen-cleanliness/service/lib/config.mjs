// Settings: one JSON document, checked field by field. The setup screen, the phone card and agents all go through
// these checks. The camera is separate (camera() below) and passwords live in secrets.mjs.
export class Invalid extends Error {
  constructor(message, field, code = 'invalid_parameter') { super(message); this.code = code; this.field = field; }
}
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);

const bool = d => ({ d, check: v => typeof v === 'boolean' || 'must be true or false' });
const int = (d, min, max) => ({ d, check: v => (Number.isInteger(v) && v >= min && v <= max) || `must be a whole number from ${min} to ${max}` });
const oneOf = (d, ...o) => ({ d, check: v => o.includes(v) || `must be one of ${o.join(', ')}` });
const isClock = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const clock = d => ({ d, check: v => v === null || isClock(v) || 'must be a time like 21:30, or null' });
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const days = { d: DAYS, check: v => (Array.isArray(v) && v.length > 0 && v.length <= 7 && new Set(v).size === v.length && v.every(x => DAYS.includes(x))) || `must list one or more of ${DAYS.join(', ')}` };
const zone = { get d() { return Intl.DateTimeFormat().resolvedOptions().timeZone; }, check: v => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return typeof v === 'string'; } catch { return 'must be a time zone like America/Chicago'; } } };

/** A private IPv4 address: the camera password is only ever sent inside the house. */
export function privateHost(host) {
  const p = typeof host === 'string' && /^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(host) ? host.split('.').map(Number) : null;
  if (!p || p.some(n => n > 255)) return false;
  if (p[0] === 127) return process.env.KITCHEN_TEST_LOOPBACK === '1';
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
}
// The token goes to this address, so it has to be encrypted unless it stays on a private network.
const visionUrl = { d: null, check: v => {
  if (v === null) return true;
  let u; try { u = new URL(v); } catch { return 'must be a web address'; }
  if (u.username || u.password) return 'must not contain a user name or password';
  return u.protocol === 'https:' || (u.protocol === 'http:' && (privateHost(u.hostname) || ['localhost', '127.0.0.1'].includes(u.hostname))) || 'must start with https:// (http:// only inside the house)';
} };

export const AREAS = ['counters', 'sink', 'stove', 'floor'];

/** Every setting, its default and its check. Nested objects are groups. */
export const FIELDS = {
  paused: bool(false),
  timezone: zone,
  checks: Object.fromEntries(AREAS.map(a => [a, bool(true)])),
  schedule: { every_min: int(10, 5, 240), from: clock('07:00'), to: clock('23:00'), days },
  detection: { sensitivity: oneOf('normal', 'low', 'normal', 'high'), reuse_min: int(60, 0, 1440), max_looks_per_hour: int(6, 1, 60), wait_for_empty: bool(true) },
  camera_search: bool(true),
  vision: { url: visionUrl },
  notify: {
    enabled: bool(false), format: oneOf('json', 'json', 'ntfy'),
    needs_cleaning: bool(true), dirty_for_min: int(10, 0, 240), repeat_h: int(3, 1, 48),
    not_clean_yet: bool(true), clean_by: { d: '22:00', check: v => (isClock(v) && v >= '12:00') || 'must be a time from 12:00 to 23:59' },
    quiet_from: clock(null), quiet_to: clock(null)
  },
  retention: { days: int(30, 1, 365), photo_days: int(14, 1, 90), photos: oneOf('all', 'all', 'needs_cleaning', 'none') }
};
const isField = f => typeof f.check === 'function';

export function defaults(fields = FIELDS) {
  return Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, isField(f) ? f.d : defaults(f)]));
}

/** [current] with the nested partial [patch] applied. null resets a field, except a time, where null means "none". */
export function applyPatch(current, patch, fields = FIELDS, at = '') {
  if (!plain(patch)) throw new Invalid(`${at || 'set'} must be an object`, at || 'set');
  const out = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    const path = at ? `${at}.${k}` : k;
    if (!Object.hasOwn(fields, k)) throw new Invalid(`${path} isn't a setting`, path);
    const f = fields[k];
    if (!isField(f)) { out[k] = applyPatch(current[k] ?? defaults(f), v, f, path); continue; }
    const ok = f.check(v);
    if (v === null && ok !== true) { out[k] = f.d; continue; }
    if (ok !== true) throw new Invalid(`${path} ${ok || 'is not valid'}`, path);
    out[k] = v;
  }
  return out;
}

/** Fills settings a newer version added, and drops ones it removed. */
export function upgrade(stored, fields = FIELDS) {
  return Object.fromEntries(Object.entries(fields).map(([k, f]) =>
    [k, isField(f) ? (plain(stored) && Object.hasOwn(stored, k) && f.check(stored[k]) === true ? stored[k] : f.d) : upgrade(stored?.[k], f)]));
}

/** The camera record. Its user name and password are secrets and never appear here. */
export function camera(input, prev = null) {
  if (!plain(input)) throw new Invalid('camera must be an object', 'camera');
  const c = { name: 'Kitchen camera', host: null, port: 554, onvif_port: 2020, stream: 'stream1', enabled: true, model: null, firmware: null, device_id: null, added_at: null, ...prev, ...input };
  if (typeof c.name !== 'string' || !c.name.trim() || c.name.length > 60) throw new Invalid('name must be 1 to 60 characters', 'name');
  c.name = c.name.trim();
  if (!privateHost(c.host)) throw new Invalid('host must be the camera’s address in the house, like 192.168.1.85', 'host');
  for (const k of ['port', 'onvif_port']) if (!Number.isInteger(c[k]) || c[k] < 1 || c[k] > 65535) throw new Invalid(`${k} must be 1 to 65535`, k);
  if (typeof c.stream !== 'string' || !/^stream\d{1,2}$/.test(c.stream)) throw new Invalid('stream must be stream1 (best picture), stream2 (small picture) or another stream number', 'stream');
  if (typeof c.enabled !== 'boolean') throw new Invalid('enabled must be true or false', 'enabled');
  return Object.fromEntries(['name', 'host', 'port', 'onvif_port', 'stream', 'enabled', 'model', 'firmware', 'device_id', 'added_at'].map(k => [k, c[k]]));
}

/** Local date, weekday and time of [ms]. */
export function local(ms, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(ms).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday.toLowerCase().slice(0, 3), time: `${p.hour}:${p.minute}` };
}
/** Whether [ms] falls in a window that may cross midnight. No window: [none]. */
export function within(from, to, ms, timeZone, none = false) {
  if (!from || !to || from === to) return none;
  const t = local(ms, timeZone).time;
  return from < to ? t >= from && t < to : t >= from || t < to;
}
/** Whether a check may run now. After midnight, a window that crosses it still belongs to the day it began. */
export function inSchedule(s, ms, timeZone) {
  if (!within(s.from, s.to, ms, timeZone, true)) return false;
  const now = local(ms, timeZone), i = DAYS.indexOf(now.weekday);
  const began = s.from && s.to && s.from > s.to && now.time < s.to ? DAYS[(i + 6) % 7] : now.weekday;
  return s.days.includes(began);
}
