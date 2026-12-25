// Settings: one JSON document, checked field by field. Everything the setup screen edits is here, so the same
// checks serve the web page, the phone card and agents. Credentials are not settings: see secrets.mjs.
export class Invalid extends Error {
  constructor(message, field, code = 'invalid_parameter') { super(message); this.code = code; this.field = field; }
}
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);

const bool = d => ({ d, check: v => typeof v === 'boolean' || 'must be true or false' });
const int = (d, min, max) => ({ d, check: v => (Number.isInteger(v) && v >= min && v <= max) || `must be a whole number from ${min} to ${max}` });
const oneOf = (d, ...o) => ({ d, check: v => o.includes(v) || `must be one of ${o.join(', ')}` });
const text = (d, max) => ({ d, check: v => (typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\r\n]/.test(v)) || `must be one line of 1 to ${max} characters` });
const nullable = f => ({ d: null, check: v => v === null || f.check(v) });
const clock = nullable({ check: v => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)) || 'must be a time like 21:30, or null' });
const httpUrl = nullable({ check: v => {
  let u; try { u = new URL(v); } catch { return 'must be an http or https address'; }
  if (!['http:', 'https:'].includes(u.protocol)) return 'must be an http or https address';
  if (u.username || u.password) return 'must not contain a user name or password';
  return true;
} });
const zone = { get d() { return Intl.DateTimeFormat().resolvedOptions().timeZone; }, check: v => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return typeof v === 'string'; } catch { return 'must be a time zone like America/Chicago'; } } };

/** Every setting, its default and its check. Nested objects are groups. */
export const FIELDS = {
  timezone: zone,
  go2rtc_url: httpUrl,
  watch: { package: bool(true), person: bool(true), vehicle: bool(true) },
  detection: {
    interval_s: int(5, 2, 120),
    sensitivity: oneOf('normal', 'low', 'normal', 'high'),
    max_looks_per_hour: int(30, 1, 240),
    recheck_s: int(900, 0, 86400),
    porch_sees_driveway: bool(true)
  },
  protect: { host: nullable(text(null, 200)), username: nullable(text(null, 100)), fingerprint256: nullable({ check: v => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(v) || 'must be a SHA-256 certificate fingerprint (AA:BB:…)' }), poll_s: int(5, 3, 60) },
  vision: { url: httpUrl },
  greeting: {
    enabled: bool(false), text: text('Hello, and welcome. The owner has been told you are here.', 200),
    sonos_url: httpUrl, room: nullable(text(null, 80)), volume: int(30, 1, 80), cooldown_s: int(300, 60, 86400),
    quiet_from: { ...clock, d: '21:00' }, quiet_to: { ...clock, d: '08:00' }
  },
  notify: { enabled: bool(false), format: oneOf('json', 'json', 'ntfy'), package: bool(true), person: bool(true), vehicle: bool(false), quiet_from: clock, quiet_to: clock },
  retention: { days: int(90, 1, 3650), max_events: int(5000, 10, 100000), visitor_photos: bool(false) }
};
const isField = f => typeof f.check === 'function';

export function defaults(fields = FIELDS) {
  return Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, isField(f) ? f.d : defaults(f)]));
}

/** [current] with the nested partial [patch] applied. null resets a field to its default. Throws Invalid; changes nothing. */
export function applyPatch(current, patch, fields = FIELDS, at = '') {
  if (!plain(patch)) throw new Invalid(`${at || 'set'} must be an object`, at);
  const out = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    const path = at ? `${at}.${k}` : k;
    if (!Object.hasOwn(fields, k)) throw new Invalid(`${path} isn't a setting`, path);
    const f = fields[k];
    if (!isField(f)) { out[k] = applyPatch(current[k] ?? defaults(f), v, f, path); continue; }
    if (v === null) { out[k] = f.d; continue; }
    const ok = f.check(v);
    if (ok !== true) throw new Invalid(`${path} ${ok || 'is not valid'}`, path);
    out[k] = v;
  }
  return out;
}

/** Fills settings a newer version added, and drops ones it removed. */
export function upgrade(stored, fields = FIELDS) {
  return Object.fromEntries(Object.entries(fields).map(([k, f]) =>
    [k, isField(f) ? (plain(stored) && Object.hasOwn(stored, k) && (stored[k] === f.d || f.check(stored[k]) === true) ? stored[k] : f.d) : upgrade(stored?.[k], f)]));
}

// ---- cameras ----------------------------------------------------------------------------------------------

export const ROLES = ['porch', 'driveway'];

/** A camera record from [input]; [prev] when it's a change. The stream password never lives here. */
export function camera(input, prev = null) {
  if (!plain(input)) throw new Invalid('camera must be an object');
  const known = ['id', 'name', 'role', 'source', 'protect_id', 'enabled', 'view_confirmed'];
  for (const k of Object.keys(input)) if (!known.includes(k)) throw new Invalid(`${k} isn't a camera setting`, k);
  const c = { protect_id: null, role: null, enabled: true, view_confirmed: false, ...prev, ...input };
  if (prev && input.id !== undefined && input.id !== prev.id) throw new Invalid("A camera's id can't change", 'id');
  if (typeof c.name !== 'string' || !c.name.trim() || c.name.length > 60) throw new Invalid('name must be 1 to 60 characters', 'name');
  c.name = c.name.trim();
  if (c.id === undefined) c.id = c.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'camera';
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(c.id)) throw new Invalid('id must be 1 to 32 lowercase letters, digits or dashes', 'id');
  if (c.role !== null && !ROLES.includes(c.role)) throw new Invalid('role must be porch, driveway or null', 'role');
  if (c.protect_id !== null && !/^[A-Za-z0-9]{8,64}$/.test(c.protect_id)) throw new Invalid('protect_id must be the camera id from UniFi Protect', 'protect_id');
  for (const k of ['enabled', 'view_confirmed']) if (typeof c[k] !== 'boolean') throw new Invalid(`${k} must be true or false`, k);
  const s = c.source;
  if (!plain(s)) throw new Invalid('source is required: {type: "go2rtc", stream} or {type: "rtsp"}', 'source');
  if (s.type === 'go2rtc') {
    if (typeof s.stream !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(s.stream)) throw new Invalid('source.stream must be a go2rtc stream name', 'source.stream');
    c.source = { type: 'go2rtc', stream: s.stream };
  } else if (s.type === 'rtsp') {
    if (Object.keys(s).length > 1) throw new Invalid('Set the RTSP address as the secret rtsp:<camera id>, not in source', 'source');
    c.source = { type: 'rtsp' };
  } else throw new Invalid('source.type must be go2rtc or rtsp', 'source.type');
  // A different picture has to be looked at again before its view counts as confirmed.
  if (prev && input.view_confirmed === undefined && (input.source !== undefined && JSON.stringify(c.source) !== JSON.stringify(prev.source) || input.role !== undefined && input.role !== prev.role)) c.view_confirmed = false;
  return { id: c.id, name: c.name, role: c.role, source: c.source, protect_id: c.protect_id, enabled: c.enabled, view_confirmed: c.view_confirmed };
}

/**
 * Who watches what. The porch camera watches packages and people. Vehicles belong to the driveway camera; until
 * there is one, the porch camera watches the part of the driveway it can see and the answer is marked limited.
 */
export function assignments(cameras, settings) {
  const on = role => cameras.find(c => c.enabled && c.role === role);
  const porch = on('porch'), driveway = on('driveway'), w = settings.watch;
  const jobs = {};
  if (porch) {
    jobs[porch.id] = [...(w.package ? ['package'] : []), ...(w.person ? ['person'] : [])];
    if (w.vehicle && !driveway && settings.detection.porch_sees_driveway) jobs[porch.id].push('vehicle');
  }
  if (driveway && w.vehicle) jobs[driveway.id] = ['vehicle'];
  const cover = (kind, wanted) => {
    if (!wanted) return { state: 'off', camera: null };
    const id = Object.keys(jobs).find(k => jobs[k].includes(kind));
    if (!id) return { state: 'none', camera: null };
    return { state: kind === 'vehicle' && id === porch?.id ? 'limited' : 'full', camera: id };
  };
  return { jobs, coverage: { package: cover('package', w.package), person: cover('person', w.person), vehicle: cover('vehicle', w.vehicle) } };
}

/** Whether [ms] falls in a quiet window that may cross midnight. No window: never quiet. */
export function isQuiet(from, to, ms, timeZone) {
  if (!from || !to || from === to) return false;
  const t = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
  return from < to ? t >= from && t < to : t >= from || t < to;
}
