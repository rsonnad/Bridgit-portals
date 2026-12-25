// Every operation, once. The REST API for agents, the bridge for the phone card and the discovery document all come
// from this table, so nothing can be edited on a screen that an agent can't read and set, and the checks are the same.
import { Invalid, FIELDS, applyPatch, camera as checkCamera, defaults } from './config.mjs';
import { NAMES } from './secrets.mjs';
import { shrink } from './jpeg.mjs';

export const VERSION = '1.0.0';
const missing = what => new Invalid(`No such ${what}`, 'id', 'not_found');
const iso = ms => ms ? new Date(ms).toISOString() : null;
const when = (v, k) => { if (v === undefined) return undefined; const t = typeof v === 'number' || /^\d{12,}$/.test(v) ? Number(v) : Date.parse(v); if (!Number.isFinite(t)) throw new Invalid(`${k} must be a time`, k); return t; };
const eventView = e => ({ id: e.id, kind: e.kind, change: e.change, count: e.count, camera: e.camera_id, camera_name: e.camera_name, started_at: iso(e.started_at), last_seen_at: iso(e.last_seen_at), ended_at: iso(e.ended_at),
  waiting: e.waiting, greeted: e.greeted, notified: e.notified, photo: e.photo, note: e.note, limited: e.limited, source: e.source, confidence: e.confidence });

export function status(m) {
  const now = m.now(), s = m.cfg.settings, { jobs, coverage } = m.plan;
  const cameras = m.cfg.cameras.map(c => {
    const h = m.health[c.id];
    return { id: c.id, name: c.name, role: c.role, state: !c.enabled ? 'off' : h?.error ? 'offline' : h?.ok_at ? 'online' : 'starting', last_picture_at: iso(h?.ok_at), ...(h?.error ? { problem: h.error, since: iso(h.since) } : {}), watches: c.enabled ? jobs[c.id] ?? [] : [], view_confirmed: c.view_confirmed };
  });
  const waiting = m.db.waitingPackages(), porch = m.cfg.cameras.find(c => c.role === 'porch' && c.enabled), driveway = m.cfg.cameras.find(c => c.role === 'driveway');
  const visit = porch && m.db.getState(`track:${porch.id}:person`);
  const todo = [];
  if (!porch) todo.push({ id: 'add_porch', text: 'Add the front porch camera.' });
  else if (!porch.view_confirmed) todo.push({ id: 'confirm_porch', text: `Check that ${porch.name} shows the front door, then confirm its view.` });
  if (!m.protectReady && !m.visionReady) todo.push({ id: 'add_detector', text: 'Connect UniFi Protect or a vision service. Until then the cameras can be viewed but nothing is detected.' });
  if (!driveway) todo.push({ id: 'add_driveway', text: coverage.vehicle.state === 'limited' ? 'Add a driveway camera. Until then the porch camera reports the vehicles it can see.' : 'Add a driveway camera to follow vehicles.' });
  else if (driveway.enabled && !driveway.view_confirmed) todo.push({ id: 'confirm_driveway', text: `Check that ${driveway.name} shows the driveway, then confirm its view.` });
  const latest = k => { const e = m.db.latest(k); return e ? { id: e.id, change: e.change, at: iso(e.started_at) } : null; };
  return {
    version: VERSION, now: iso(now), cameras, coverage,
    packages_waiting: waiting.reduce((n, e) => n + e.count, 0), person_at_door: !!visit?.present,
    latest: { package: latest('package'), person: latest('person'), vehicle: latest('vehicle') },
    detectors: {
      protect: { state: !m.protectReady ? 'not_set_up' : m.errors.protect ? 'problem' : m.protect.ok_at ? 'working' : 'starting', ...(m.errors.protect ? { problem: m.errors.protect } : {}) },
      vision: { state: !m.visionReady ? 'not_set_up' : m.errors.vision ? 'problem' : 'ready', ...(m.errors.vision ? { problem: m.errors.vision } : {}), looks_last_hour: m.looksUsed(), max_per_hour: s.detection.max_looks_per_hour }
    },
    greeting: { enabled: s.greeting.enabled, quiet_now: m.quiet(s.greeting), ...(m.errors.greeting ? { problem: m.errors.greeting } : {}) },
    notify: { enabled: s.notify.enabled, ...(m.errors.notify ? { problem: m.errors.notify } : {}) },
    todo
  };
}

const P = (type, about, extra = {}) => ({ type, about, ...extra });
const id = P('string', 'Id', { required: true });

export const OPS = {
  status: { access: 'view', rest: 'GET /v1/status', about: 'Cameras, what each job is covered by, parcels waiting, detector health and what is left to set up', run: m => status(m) },
  screen: { access: 'view', about: 'Status plus a small still from each assigned camera, in one reply (for the phone card)', async run(m) {
    const cams = m.cfg.cameras.filter(c => c.enabled && c.role), stills = {};
    await Promise.all(cams.map(async c => { try { const f = await m.frame(c.id, 20_000); stills[c.id] = { at: iso(f.at), jpeg_base64: (await shrink(f.jpeg, 320, cams.length > 1 ? 4500 : 8500)).toString('base64') }; } catch { /* status says why */ } }));
    return { status: status(m), stills };
  } },
  cameras: { access: 'view', rest: 'GET /v1/cameras', about: 'Configured cameras and their roles', run: m => ({ cameras: m.cfg.cameras.map(c => ({ ...c, ...(c.source.type === 'rtsp' ? { address_configured: !!m.secrets.get('rtsp:' + c.id) } : {}) })), revision: m.cfg.revision }) },
  frame: { access: 'view', rest: 'GET /v1/cameras/{id}/frame.jpeg', about: 'The current picture', args: { id }, async run(m, a) {
    const c = m.camera(a.id); if (!c) throw missing('camera');
    if (!c.enabled) throw new Invalid('This camera is switched off', 'id', 'conflict');
    try { const f = await m.frame(c.id); return { jpeg: f.jpeg, at: iso(f.at) }; } catch (e) { throw new Invalid(e.message, 'id', 'camera_offline'); }
  } },
  events: { access: 'view', rest: 'GET /v1/events', about: 'Event history, newest first', args: {
    kind: P('string', 'package, person or vehicle', { enum: ['package', 'person', 'vehicle'] }), camera: P('string', 'Camera id'), waiting: P('boolean', 'Parcels not brought in yet (true) or everything else (false)'),
    since: P('time', 'From this time (ISO 8601)'), until: P('time', 'Before this time'), limit: P('integer', '1 to 200, default 50', { min: 1, max: 200 }), cursor: P('string', 'next from the previous page') },
  run(m, a) {
    const c = a.cursor === undefined ? undefined : /^(\d+)_([0-9a-f-]{36})$/.exec(a.cursor);
    if (c === null) throw new Invalid('cursor must be next from an earlier page', 'cursor');
    const r = m.db.listEvents({ kind: a.kind, camera: a.camera, waiting: a.waiting, since: when(a.since, 'since'), until: when(a.until, 'until'), limit: a.limit ?? 50, cursor: c && { at: Number(c[1]), id: c[2] } });
    return { items: r.items.map(eventView), next: r.next };
  } },
  event: { access: 'view', rest: 'GET /v1/events/{id}', about: 'One event', args: { id }, run(m, a) { const e = m.db.getEvent(a.id); if (!e) throw missing('event'); return eventView(e); } },
  photo: { access: 'view', rest: 'GET /v1/events/{id}/photo.jpeg', about: "The event's photo", args: { id }, run(m, a) { const e = m.db.getEvent(a.id), b = e?.photo && m.photo(e.id); if (!b) throw missing('photo'); return { jpeg: b, at: iso(e.started_at) }; } },
  event_update: { access: 'configure', rest: 'PATCH /v1/events/{id}', about: 'Mark a parcel brought in (waiting: false) or still waiting, or add a note', args: { id, waiting: P('boolean', 'Only for parcels'), note: P('string', 'Up to 500 characters; null clears it', { max: 500, nullable: true }) }, run(m, a, who) {
    const e = m.db.getEvent(a.id); if (!e) throw missing('event');
    if (a.waiting !== undefined && e.kind !== 'package') throw new Invalid('Only a parcel can be waiting', 'waiting');
    const set = { ...(a.note !== undefined ? { note: a.note } : {}), ...(a.waiting !== undefined && a.waiting !== e.waiting ? { waiting: a.waiting, ended_at: a.waiting ? null : m.now() } : {}) };
    if (Object.keys(set).length) m.db.logChange(m.now(), who.name, 'event_update', { id: e.id, fields: Object.keys(set) });
    return eventView(m.db.setEvent(e.id, set));
  } },
  event_delete: { access: 'configure', rest: 'DELETE /v1/events/{id}', about: 'Delete an event and its photo', args: { id }, run(m, a, who) { if (!m.db.getEvent(a.id)) throw missing('event'); m.removeEvent(a.id); m.db.logChange(m.now(), who.name, 'event_delete', { id: a.id }); return { deleted: a.id }; } },
  news: { access: 'view', rest: 'GET /v1/news', about: "What's new since this key last asked, as one notice. The first call only marks the starting point", run: (m, a, who) => m.news(who.id) },

  config: { access: 'view', rest: 'GET /v1/config', about: 'All settings, their defaults and which credentials are set (never their values)', run: m => ({ revision: m.cfg.revision, settings: m.cfg.settings, defaults: defaults(), secrets: m.secrets.status() }) },
  config_set: { access: 'configure', rest: 'PATCH /v1/config', about: 'Change settings: send only the fields to change, null resets one to its default', args: { set: P('object', 'Partial settings, nested as GET /v1/config returns them', { required: true }), if_revision: P('integer', 'Refuse if the settings changed since this revision') }, run(m, a, who) {
    if (a.if_revision !== undefined && a.if_revision !== m.cfg.revision) throw new Invalid('The settings were changed by someone else. Load them again.', 'if_revision', 'revision_conflict');
    const settings = applyPatch(m.cfg.settings, a.set);
    if (JSON.stringify(settings) !== JSON.stringify(m.cfg.settings)) m.save({ settings }, who.name, 'config_set', { fields: a.set });
    return { revision: m.cfg.revision, settings: m.cfg.settings };
  } },
  camera_add: { access: 'configure', rest: 'POST /v1/cameras', about: 'Add a camera: {name, role: porch|driveway|null, source: {type: go2rtc, stream} | {type: rtsp}, protect_id?}', args: { camera: P('object', 'The camera', { required: true }) }, run(m, a, who) {
    const c = checkCamera(a.camera);
    if (m.camera(c.id)) throw new Invalid(`There is already a camera with the id ${c.id}`, 'id', 'conflict');
    if (m.cfg.cameras.length >= 8) throw new Invalid('At most 8 cameras', 'camera', 'conflict');
    roleFree(m, c); m.save({ cameras: [...m.cfg.cameras, c] }, who.name, 'camera_add', c);
    return c;
  } },
  camera_update: { access: 'configure', rest: 'PATCH /v1/cameras/{id}', about: 'Change a camera. A new source or role needs its view confirmed again', args: { id, camera: P('object', 'The fields to change', { required: true }) }, run(m, a, who) {
    const prev = m.camera(a.id); if (!prev) throw missing('camera');
    const c = checkCamera(a.camera, prev); roleFree(m, c);
    m.save({ cameras: m.cfg.cameras.map(x => x.id === c.id ? c : x) }, who.name, 'camera_update', { id: c.id, fields: a.camera });
    return c;
  } },
  camera_remove: { access: 'configure', rest: 'DELETE /v1/cameras/{id}', about: 'Remove a camera and its stored address. Its events stay in the history', args: { id }, run(m, a, who) {
    if (!m.camera(a.id)) throw missing('camera');
    m.save({ cameras: m.cfg.cameras.filter(x => x.id !== a.id) }, who.name, 'camera_remove', { id: a.id });
    m.secrets.clear('rtsp:' + a.id); return { removed: a.id };
  } },
  streams: { access: 'configure', rest: 'GET /v1/streams', about: 'Stream names the house camera server (go2rtc) offers', async run(m) { try { return { streams: await m.io.streams(m.cfg.settings) }; } catch (e) { throw new Invalid(e.message, 'go2rtc_url', 'upstream_failed'); } } },
  protect_fingerprint: { access: 'configure', rest: 'POST /v1/protect/fingerprint', about: "Read a UniFi console's certificate fingerprint, to compare and then save as protect.fingerprint256. Nothing is signed in", args: { host: P('string', 'Console address', { required: true }) }, async run(m, a) { if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(a.host)) throw new Invalid('host must be a name or address, with an optional port', 'protect.host'); try { return { fingerprint256: await m.io.fingerprint(a.host) }; } catch (e) { throw new Invalid('The console did not answer: ' + (e.code ?? e.message), 'protect.host', 'upstream_failed'); } } },
  secret_set: { access: 'configure', rest: 'PUT /v1/secrets/{name}', direct: true, about: `Set a credential: ${Object.keys(NAMES).join(', ')} or rtsp:<camera id>. Never returned`, args: { name: P('string', 'Which one', { required: true }), value: P('string', 'The new value', { required: true, max: 2048, secret: true }) }, run(m, a, who) { m.secrets.set(a.name, a.value); m.db.logChange(m.now(), who.name, 'secret_set', { name: a.name }); return { name: a.name, configured: true }; } },
  secret_clear: { access: 'configure', rest: 'DELETE /v1/secrets/{name}', about: 'Remove a credential', args: { name: P('string', 'Which one', { required: true }) }, run(m, a, who) { m.secrets.clear(a.name); m.db.logChange(m.now(), who.name, 'secret_clear', { name: a.name }); return { name: a.name, configured: false }; } },
  test_greeting: { access: 'configure', rest: 'POST /v1/test/greeting', about: 'Say the greeting now, on the chosen speaker', async run(m) { try { await m.io.speak(m.cfg.settings.greeting); m.errors.greeting = null; return { spoken: true }; } catch (e) { throw new Invalid(e.message, 'greeting', 'upstream_failed'); } } },
  test_notification: { access: 'configure', rest: 'POST /v1/test/notification', about: 'Send a test notification now', async run(m) { try { await m.sendNotice(null, { title: 'Front Door Monitor test', text: 'Notifications work.' }); return { sent: true }; } catch (e) { throw new Invalid(e.message, 'notify', 'upstream_failed'); } } },
  changes: { access: 'configure', rest: 'GET /v1/changes', about: 'Who changed which setting and when', args: { limit: P('integer', '1 to 200, default 50', { min: 1, max: 200 }) }, run: (m, a) => ({ items: m.db.listChanges(a.limit ?? 50).map(c => ({ ...c, at: iso(c.at) })) }) }
};
function roleFree(m, c) {
  const other = c.role && c.enabled && m.cfg.cameras.find(x => x.id !== c.id && x.enabled && x.role === c.role);
  if (other) throw new Invalid(`${other.name} is already the ${c.role} camera. Change its role first.`, 'role', 'role_taken');
}

/** Checks [raw] against the operation's arguments. [loose]: values came from a URL, so "5" is a number. */
export function checkArgs(op, raw, loose = false) {
  const args = {}, spec = op.args ?? {};
  for (const [k, v0] of Object.entries(raw)) {
    const p = spec[k]; let v = v0;
    if (!p) throw new Invalid(`${k} isn't a parameter`, k);
    if (loose && typeof v === 'string') { if (p.type === 'integer' && /^-?\d{1,15}$/.test(v)) v = Number(v); else if (p.type === 'boolean' && ['true', 'false'].includes(v)) v = v === 'true'; }
    const fine = v === null ? p.nullable : p.type === 'integer' ? Number.isInteger(v) : p.type === 'object' ? v && typeof v === 'object' && !Array.isArray(v) : p.type === 'time' ? ['string', 'number'].includes(typeof v) : typeof v === p.type;
    if (!fine) throw new Invalid(`${k} must be ${p.type === 'integer' ? 'a whole number' : p.type === 'boolean' ? 'true or false' : p.type === 'time' ? 'a time' : 'a ' + p.type}`, k);
    if (p.enum && !p.enum.includes(v)) throw new Invalid(`${k} must be one of ${p.enum.join(', ')}`, k);
    if (p.type === 'integer' && (v < (p.min ?? -Infinity) || v > (p.max ?? Infinity))) throw new Invalid(`${k} must be ${p.min} to ${p.max}`, k);
    if (typeof v === 'string' && v.length > (p.max ?? 200)) throw new Invalid(`${k} is too long`, k);
    args[k] = v;
  }
  for (const [k, p] of Object.entries(spec)) if (p.required && args[k] === undefined) throw new Invalid(`${k} is required`, k);
  return args;
}

/** GET /v1: what an agent needs to use this, made from the table above. */
export const discovery = () => ({
  service: 'Front Door Monitor', version: VERSION, auth: 'Authorization: Bearer <access key>. A view key reads; a configure key also changes settings. Keys are made on the host with: front-door-monitor access add <name> [--configure]',
  operations: Object.entries(OPS).filter(([, o]) => o.rest).map(([name, o]) => ({ name, request: o.rest, access: o.access, about: o.about, ...(o.args ? { parameters: o.args } : {}) })),
  settings: list(FIELDS), errors: 'JSON {error, message, field?}. 400 invalid_parameter, 401 unauthorized, 403 forbidden, 404 not_found, 409 conflict, revision_conflict or role_taken, 502 upstream_failed, 503 camera_offline'
});
const list = (f, at = '') => Object.entries(f).flatMap(([k, v]) => typeof v.check === 'function' ? [{ field: at + k, default: v.d }] : list(v, at + k + '.'));
