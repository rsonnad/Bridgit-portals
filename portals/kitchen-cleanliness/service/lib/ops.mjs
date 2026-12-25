// Every operation, once. The REST API for agents, the bridge for the phone card and the discovery document come from
// this table, so nothing can be changed on a screen that an agent can't read and change through the same checks.
import { AREAS, FIELDS, Invalid, applyPatch, camera as checkCamera, defaults, inSchedule, local } from './config.mjs';
import { NAMES, account } from './secrets.mjs';
import { tryCamera } from './camera.mjs';
import { shrink, testCard } from './jpeg.mjs';
import { AREA_WORDS, JUDGED, todo } from './verdict.mjs';

export const VERSION = '2.0.0';
const VERDICTS = [...JUDGED, 'busy', 'unclear'];
const iso = ms => ms ? new Date(ms).toISOString() : null;
const missing = what => new Invalid(`No such ${what}`, 'id', 'not_found');
const when = (v, k) => { if (v === undefined) return undefined; const t = typeof v === 'number' || /^\d{12,}$/.test(v) ? Number(v) : Date.parse(v); if (!Number.isFinite(t)) throw new Invalid(`${k} must be a time`, k); return t; };
const view = c => c ? { id: c.id, at: iso(c.at), until: iso(c.until), day: c.day, verdict: c.verdict, areas: c.areas, items: c.items, needs_cleaning: todo(c), readings: c.readings, reason: c.reason, photo: c.photo } : null;
const nearby = m => m.nearby.filter(n => n.tapo).map(n => ({ host: n.host, model: n.model }));

export function status(m) {
  const now = m.now(), s = m.cfg.settings, c = m.cfg.camera, h = m.health, last = m.db.lastCheck(), judged = m.db.lastCheck(true), today = local(now, s.timezone).day;
  const camera = !c ? { state: 'not_added', searching: s.camera_search, searched_at: iso(m.searched_at), ...(m.errors.search ? { search_problem: m.errors.search } : {}), nearby: nearby(m) }
    : { state: !c.enabled ? 'off' : h.error ? 'offline' : h.ok_at ? 'online' : 'connecting', name: c.name, model: c.model, host: c.host, last_picture_at: iso(h.ok_at), ...(h.error ? { problem: h.error, since: iso(h.since) } : {}), ...(m.movedTo ? { moved_to: m.movedTo } : {}) };
  const open = inSchedule(s.schedule, now, s.timezone), looks = m.looks().length;
  const state = !c || !c.enabled ? 'waiting_for_camera' : s.paused ? 'paused' : !m.checking ? 'nothing_chosen' : !m.visionReady ? 'waiting_for_vision' : h.error || m.errors.vision ? 'problem' : !open ? 'outside_hours' : 'watching';
  const tasks = [];
  if (!c) tasks.push({ id: 'add_camera', text: 'Add the Tapo camera.' });
  if (!m.visionReady) tasks.push({ id: 'add_vision', text: 'Set up the vision service. Without it the camera can be watched, but nothing is rated.' });
  if (!m.checking) tasks.push({ id: 'choose_checks', text: 'Choose at least one thing to check.' });
  if (m.movedTo) tasks.push({ id: 'camera_moved', text: `The camera now answers at ${m.movedTo}. Use the new address.` });
  // Three looks in a row without seeing an area: the camera points past it.
  const recent = m.db.listChecks({ verdicts: JUDGED, limit: 3 }).items;
  for (const a of AREAS) if (c && s.checks[a] && recent.length === 3 && recent.every(x => x.areas[a]?.state === 'not_in_view')) tasks.push({ id: 'not_in_view:' + a, text: `The camera doesn’t show the ${AREA_WORDS[a].toLowerCase()}. Turn it, or stop checking the ${AREA_WORDS[a].toLowerCase()}.` });
  const n = m.db.lastNotice();
  return {
    version: VERSION, now: iso(now), camera,
    monitor: { state, next_check_at: ['watching', 'problem', 'waiting_for_vision'].includes(state) && open ? iso(Math.max(m.due.check ?? now, now)) : null, looks_last_hour: looks, max_looks_per_hour: s.detection.max_looks_per_hour },
    kitchen: view(judged), last_check: last && last.id !== judged?.id ? view(last) : null,
    today: { clean: 0, messy: 0, dirty: 0, busy: 0, unclear: 0, ...m.tally(today)[today] },
    checks: s.checks,
    vision: { state: !m.visionReady ? 'not_set_up' : m.errors.vision ? 'problem' : 'ready', ...(m.errors.vision ? { problem: m.errors.vision } : {}) },
    notify: { enabled: s.notify.enabled, ...(m.errors.notify ? { problem: m.errors.notify } : {}) },
    last_notice: n && { at: iso(n.at), kind: n.kind, title: n.title, text: n.text, sent: n.sent },
    todo: tasks, page_url: m.pageUrl
  };
}

/** The devices this runs on and the steps it takes, with their present state. */
export function how(m) {
  const t = status(m), s = m.cfg.settings, last = m.last, of = id => { const x = last?.steps.find(x => x.id === id); return x ? { ok: x.ok, text: x.text, at: iso(last.at) } : null; };
  const good = { online: 'working', connecting: 'starting', offline: 'problem', off: 'off', not_added: 'not_added' };
  return {
    devices: [
      { id: 'camera', name: m.cfg.camera?.name ?? 'Tapo camera', role: 'Takes the pictures', runs_in: 'The kitchen', link: 'Home Wi-Fi, straight to the house computer (RTSP and ONVIF)', state: good[t.camera.state], ...(t.camera.problem ? { problem: t.camera.problem } : {}) },
      { id: 'house', name: 'House computer', role: 'Runs the checks, keeps the history and serves this page', runs_in: 'The house', link: 'Home network', state: 'working' },
      { id: 'vision', name: 'Vision service', role: 'Rates a picture when it changed', runs_in: 'The cloud', link: 'Internet, encrypted', state: { ready: 'working', problem: 'problem', not_set_up: 'not_set_up' }[t.vision.state], ...(t.vision.problem ? { problem: t.vision.problem } : {}) },
      { id: 'phone', name: 'Phone with Bridgit', role: 'Shows the card and the notices', runs_in: 'With you', link: 'Home network or VPN', state: m.db.getState('phone_at') ? 'working' : 'not_set_up', last_asked_at: iso(m.db.getState('phone_at')) },
      { id: 'notices', name: 'Notification address', role: 'Gets a message when the kitchen needs cleaning', runs_in: 'Where you choose', link: 'Internet', state: !s.notify.enabled ? 'off' : t.notify.problem ? 'problem' : 'on' }
    ],
    steps: [
      { id: 'schedule', name: 'Wait for the next check', needs: 'Nothing', on_failure: 'Paused, or outside the chosen hours: nothing runs', last: of('schedule') },
      { id: 'picture', name: 'Take a picture', needs: 'Camera', on_failure: 'Tried again every minute, and the network is searched for the camera', last: of('picture') },
      { id: 'change', name: 'Compare it with the last one', needs: 'Nothing', on_failure: 'This check is skipped', last: of('change') },
      { id: 'look', name: 'Ask the vision service', needs: `Vision service, at most ${s.detection.max_looks_per_hour} times an hour`, on_failure: 'No verdict is made up; the next check tries again', last: of('look') },
      { id: 'record', name: 'Save the verdict', needs: 'Nothing', on_failure: 'The verdict is saved even if its picture can’t be', last: of('record') },
      { id: 'notice', name: 'Say so when it stays dirty', needs: 'Nothing for the phone; an address for notifications', on_failure: 'Sent again twice, then marked as failed', last: t.last_notice && { ok: t.last_notice.sent !== 'failed', text: t.last_notice.title, at: t.last_notice.at } }
    ],
    last_run: last && { at: iso(last.at), reason: last.reason, result: last.result }
  };
}

const P = (type, about, extra = {}) => ({ type, about, ...extra }), id = P('string', 'Id', { required: true });
const CAMERA = {
  host: P('string', 'The camera’s address in the house, like 192.168.1.85', { required: true }), username: P('string', 'User name of the Camera Account made in the Tapo app', { required: true, max: 64 }), password: P('string', 'Its password. Never returned', { required: true, max: 128, secret: true }),
  name: P('string', 'What to call it', { max: 60 }), stream: P('string', 'stream1 (best picture, default) or stream2'), port: P('integer', 'RTSP port, default 554', { min: 1, max: 65535 }), onvif_port: P('integer', 'ONVIF port, default 2020', { min: 1, max: 65535 })
};
const given = a => Object.fromEntries(['name', 'host', 'stream', 'port', 'onvif_port'].filter(k => a[k] !== undefined).map(k => [k, a[k]]));

export const OPS = {
  status: { access: 'view', rest: 'GET /v1/status', about: 'Camera state, the latest verdict, what needs cleaning, today’s tally and what is left to set up', run: m => status(m) },
  screen: { access: 'view', about: 'Status plus a small still, in one reply (for the phone card)', async run(m) {
    let still = null; try { const f = await m.frame(30_000); still = { at: iso(f.at), jpeg_base64: (await shrink(f.jpeg, 480, 7500)).toString('base64') }; } catch { /* status says why */ }
    return { status: status(m), still };
  } },
  how: { access: 'view', rest: 'GET /v1/how', about: 'The devices involved, the steps of a check, what each needs and does on failure, and how the last one went', run: m => how(m) },
  checks: { access: 'view', rest: 'GET /v1/checks', about: 'Check history, newest first', args: { verdict: P('string', `One of ${VERDICTS.join(', ')}, or needs_cleaning for messy and dirty`, { enum: [...VERDICTS, 'needs_cleaning'] }), since: P('time', 'From this time (ISO 8601)'), until: P('time', 'Before this time'), limit: P('integer', '1 to 200, default 50', { min: 1, max: 200 }), cursor: P('string', 'next from the previous page') }, run(m, a) {
    const c = a.cursor === undefined ? undefined : /^(\d+)_([0-9a-f-]{36})$/.exec(a.cursor);
    if (c === null) throw new Invalid('cursor must be next from an earlier page', 'cursor');
    const r = m.db.listChecks({ verdicts: a.verdict && (a.verdict === 'needs_cleaning' ? ['messy', 'dirty'] : [a.verdict]), since: when(a.since, 'since'), until: when(a.until, 'until'), limit: a.limit ?? 50, cursor: c && { at: Number(c[1]), id: c[2] } });
    return { items: r.items.map(view), next: r.next };
  } },
  check: { access: 'view', rest: 'GET /v1/checks/{id}', about: 'One check', args: { id }, run(m, a) { const c = m.db.getCheck(a.id); if (!c) throw missing('check'); return view(c); } },
  photo: { access: 'view', rest: 'GET /v1/checks/{id}/photo.jpeg', about: 'The picture a check was made from', args: { id }, run(m, a) { const c = m.db.getCheck(a.id), b = c?.photo && m.photo(c.id); if (!b) throw missing('photo'); return { jpeg: b, at: iso(c.at) }; } },
  check_delete: { access: 'configure', rest: 'DELETE /v1/checks/{id}', about: 'Delete a check and its picture', args: { id }, run(m, a, who) { if (!m.db.getCheck(a.id)) throw missing('check'); m.removeCheck(a.id); m.db.logChange(m.now(), who.name, 'check_delete', { id: a.id }); return { deleted: a.id }; } },
  check_now: { access: 'configure', rest: 'POST /v1/checks', about: 'Look at the kitchen now, also outside the schedule. Counts towards the hourly limit', async run(m) {
    const r = await m.check('manual'), why = m.last?.steps.at(-1)?.text;
    if (!r.check) throw new Invalid(why, undefined, { no_camera: 'no_camera', offline: 'camera_offline', capped: 'rate_limited', failed: 'upstream_failed' }[r.result] ?? 'conflict');
    return view(r.check);
  } },
  summary: { access: 'view', rest: 'GET /v1/summary', about: 'Readings per verdict for each of the last days', args: { days: P('integer', '1 to 31, default 7', { min: 1, max: 31 }) }, run(m, a) {
    const z = m.cfg.settings.timezone, noon = Date.parse(local(m.now(), z).day + 'T12:00:00Z'), days = Array.from({ length: a.days ?? 7 }, (_, i, n = (a.days ?? 7) - 1 - i) => new Date(noon - n * 86400_000).toISOString().slice(0, 10)), t = m.tally(days[0]);
    return { timezone: z, days: days.map(day => ({ day, clean: 0, messy: 0, dirty: 0, busy: 0, unclear: 0, ...t[day] })) };
  } },
  news: { access: 'view', rest: 'GET /v1/news', about: 'What’s new since this key last asked, as one notice. The first call only marks the starting point', run: (m, a, who) => m.news(who.id) },

  camera: { access: 'view', rest: 'GET /v1/camera', about: 'The camera’s record, or null while none is added. Never its account', run: m => ({ camera: m.cfg.camera, account_configured: !!m.account }) },
  frame: { access: 'view', rest: 'GET /v1/camera/frame.jpeg', about: 'The current picture', async run(m) { const f = await m.frame(); return { jpeg: f.jpeg, at: iso(f.at) }; } },
  camera_find: { access: 'configure', rest: 'POST /v1/camera/find', about: 'Look for cameras on the home network now (about 3 seconds). Signs in to nothing', async run(m) { const l = await m.search(); if (m.errors.search) throw new Invalid('The network could not be searched: ' + m.errors.search, undefined, 'upstream_failed'); return { cameras: l.map(({ host, model, tapo }) => ({ host, model, tapo })) }; } },
  camera_test: { access: 'configure', rest: 'POST /v1/camera/test', direct: true, about: 'Try an address and account without saving them. Says which step failed', args: CAMERA, async run(m, a) { const { jpeg, ...r } = await tryCamera(checkCamera(given(a)), account(a.username, a.password), m.io); return r; } },
  camera_set: { access: 'configure', rest: 'PUT /v1/camera', direct: true, about: 'Add the camera, or replace it. Saved only after it sent a picture; checks then start by themselves', args: CAMERA, async run(m, a, who) {
    const c = checkCamera(given(a)), acc = account(a.username, a.password), r = await tryCamera(c, acc, m.io);
    if (!r.ok) throw new Invalid(r.problem, r.field, 'camera_offline');
    const known = m.nearby.find(n => n.host === c.host) ?? (await m.search().catch(() => []))?.find?.(n => n.host === c.host);
    const saved = checkCamera({ ...c, model: r.model ?? known?.model ?? null, firmware: r.firmware, device_id: known?.device_id ?? null, added_at: m.now() });
    m.secrets.setCamera(acc.username, acc.password);
    m.save({ camera: saved }, who.name, 'camera_set', { name: saved.name, host: saved.host, model: saved.model });
    return { camera: saved, steps: r.steps };
  } },
  camera_update: { access: 'configure', rest: 'PATCH /v1/camera', about: 'Rename the camera, switch it off or on, or give its new address or stream', args: { name: CAMERA.name, enabled: P('boolean', 'false stops all pictures'), host: P('string', 'New address'), stream: CAMERA.stream, port: CAMERA.port, onvif_port: CAMERA.onvif_port }, run(m, a, who) {
    if (!m.cfg.camera) throw new Invalid('No camera has been added yet', undefined, 'no_camera');
    const c = checkCamera({ ...given(a), ...(a.enabled !== undefined ? { enabled: a.enabled } : {}) }, m.cfg.camera);
    m.save({ camera: c }, who.name, 'camera_update', a); return { camera: c };
  } },
  camera_remove: { access: 'configure', rest: 'DELETE /v1/camera', about: 'Forget the camera and its account. The history stays', run(m, a, who) { if (!m.cfg.camera) throw new Invalid('No camera has been added yet', undefined, 'no_camera'); m.save({ camera: null }, who.name, 'camera_remove', {}); m.secrets.clearCamera(); return { removed: true }; } },

  config: { access: 'view', rest: 'GET /v1/config', about: 'All settings, their defaults and which credentials are set (never their values)', run: (m, a, who) => ({ revision: m.cfg.revision, access: who.role, settings: m.cfg.settings, defaults: defaults(), secrets: m.secrets.status() }) },
  config_set: { access: 'configure', rest: 'PATCH /v1/config', about: 'Change settings: send only the fields to change. null resets a field, or means “no time” for a time that may be empty', args: { set: P('object', 'Partial settings, nested as GET /v1/config returns them', { required: true }), if_revision: P('integer', 'Refuse if the settings changed since this revision') }, run(m, a, who) {
    if (a.if_revision !== undefined && a.if_revision !== m.cfg.revision) throw new Invalid('The settings were changed by someone else. Load them again.', 'if_revision', 'revision_conflict');
    const settings = applyPatch(m.cfg.settings, a.set);
    if (JSON.stringify(settings) !== JSON.stringify(m.cfg.settings)) m.save({ settings }, who.name, 'config_set', a.set);
    return { revision: m.cfg.revision, settings: m.cfg.settings };
  } },
  secret_set: { access: 'configure', rest: 'PUT /v1/secrets/{name}', direct: true, about: `Set a credential: ${Object.keys(NAMES).join(', ')}. Never returned`, args: { name: P('string', 'Which one', { required: true }), value: P('string', 'The new value', { required: true, max: 2048, secret: true }) }, run(m, a, who) { m.secrets.set(a.name, a.value); m.db.logChange(m.now(), who.name, 'secret_set', { name: a.name }); return { name: a.name, configured: true }; } },
  secret_clear: { access: 'configure', rest: 'DELETE /v1/secrets/{name}', about: 'Remove a credential', args: { name: P('string', 'Which one', { required: true }) }, run(m, a, who) { m.secrets.clear(a.name); m.db.logChange(m.now(), who.name, 'secret_clear', { name: a.name }); return { name: a.name, configured: false }; } },
  vision_test: { access: 'configure', rest: 'POST /v1/vision/test', about: 'Send the vision service one picture (a test card while there is no camera) to prove address and token work. Counts towards the hourly limit', async run(m) {
    if (!m.visionReady) throw new Invalid('Set the vision service’s address and token first', 'vision.url', 'conflict');
    const used = m.looks(); if (used.length >= m.cfg.settings.detection.max_looks_per_hour) throw new Invalid('The hourly limit of looks is used up', undefined, 'rate_limited');
    m.db.setState('looks', [...used, m.now()]);
    try { await m.io.look(m.pic.jpeg ?? await testCard(), m.cfg.settings.checks, { url: m.cfg.settings.vision.url, token: m.secrets.get('vision_token') }); m.errors.vision = null; return { works: true }; }
    catch (e) { m.errors.vision = e.message; throw new Invalid(e.message, 'vision.url', 'upstream_failed'); }
  } },
  test_notification: { access: 'configure', rest: 'POST /v1/notify/test', about: 'Send a test notification now', async run(m) { try { await m.send({ title: 'Kitchen Cleaning Monitor test', text: 'Notifications work.' }); return { sent: true }; } catch (e) { throw new Invalid(e.message, 'notify', 'upstream_failed'); } } },
  changes: { access: 'configure', rest: 'GET /v1/changes', about: 'Who changed what and when', args: { limit: P('integer', '1 to 200, default 50', { min: 1, max: 200 }) }, run: (m, a) => ({ items: m.db.listChanges(a.limit ?? 50).map(c => ({ ...c, at: iso(c.at) })) }) }
};

/** Checks [raw] against the operation's arguments. [loose]: values came from a URL, so "5" is a number. */
export function checkArgs(op, raw, loose = false) {
  const args = {}, spec = op.args ?? {};
  for (const [k, v0] of Object.entries(raw)) {
    const p = Object.hasOwn(spec, k) && spec[k]; let v = v0;
    if (!p) throw new Invalid(`${k} isn't a parameter`, k);
    if (loose && typeof v === 'string') { if (p.type === 'integer' && /^-?\d{1,15}$/.test(v)) v = Number(v); else if (p.type === 'boolean' && ['true', 'false'].includes(v)) v = v === 'true'; }
    const fine = p.type === 'integer' ? Number.isInteger(v) : p.type === 'object' ? v && typeof v === 'object' && !Array.isArray(v) : p.type === 'time' ? ['string', 'number'].includes(typeof v) : typeof v === p.type;
    if (!fine) throw new Invalid(`${k} must be ${{ integer: 'a whole number', boolean: 'true or false', time: 'a time', object: 'an object', string: 'text' }[p.type]}`, k);
    if (p.enum && !p.enum.includes(v)) throw new Invalid(`${k} must be one of ${p.enum.join(', ')}`, k);
    if (p.type === 'integer' && (v < (p.min ?? -Infinity) || v > (p.max ?? Infinity))) throw new Invalid(`${k} must be ${p.min} to ${p.max}`, k);
    if (typeof v === 'string' && v.length > (p.max ?? 200)) throw new Invalid(`${k} is too long`, k);
    args[k] = v;
  }
  for (const [k, p] of Object.entries(spec)) if (p.required && args[k] === undefined) throw new Invalid(`${k} is required`, k);
  return args;
}

const list = (f, at = '') => Object.entries(f).flatMap(([k, v]) => typeof v.check === 'function' ? [{ field: at + k, default: v.d }] : list(v, at + k + '.'));
/** GET /v1: what an agent needs to use this, made from the table above. */
export const discovery = () => ({
  service: 'Kitchen Cleaning Monitor', version: VERSION, auth: 'Authorization: Bearer <access key>. A view key reads; a configure key also changes things. Keys are made on the house computer: kitchen-monitor access add <name> [--configure]',
  operations: Object.entries(OPS).filter(([, o]) => o.rest).map(([name, o]) => ({ name, request: o.rest, access: o.access, about: o.about, ...(o.args ? { parameters: o.args } : {}) })),
  settings: list(FIELDS), errors: 'JSON {error, message, field?}: 400 invalid_parameter, 401 unauthorized, 403 forbidden, 404 not_found, 409 conflict, no_camera or revision_conflict, 429 rate_limited, 502 upstream_failed, 503 camera_offline'
});
