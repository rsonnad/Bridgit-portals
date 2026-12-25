// Every operation, once. The REST API, the page and the discovery document come from this table.
import { Invalid, applyPatch, defaults, schema, style as checkStyle, BUILT_IN, EFFECTS } from './config.mjs';
import { NAMES } from './secrets.mjs';
import { FLOW } from './flow.mjs';
import { PAINTERS, dogWords } from './painters.mjs';
import { topology, deviceFor } from './topology.mjs';
import { typeOf } from './images.mjs';

export const VERSION = '1.0.0';
const missing = w => new Invalid(`No such ${w}`, 'id', 'not_found');
const iso = t => t ? new Date(t).toISOString() : null;
const P = (type, about, extra = {}) => ({ type, about, ...extra });
const id = P('string', 'Id', { required: true, max: 64 });
const one = (m, i) => { const p = m.db.get(i); if (!p) throw missing('portrait'); return p; };
const now = m => m.now();

export function view(m, p) {
  return { id: p.id, title: p.title, style: p.style, state: p.state, state_label: FLOW.states[p.state], ...(p.reason ? { reason: p.reason, code: p.code } : {}), started_by: p.origin, requested_by: p.requested_by, favorite: p.favorite, note: p.note,
    photo: !!p.photo_type, picture: !!p.picture_type, ...(p.picture_type ? { picture_type: p.picture_type } : {}), photo_at: iso(p.photo_at), created_at: iso(p.created_at), updated_at: iso(p.updated_at), finished_at: iso(p.finished_at), painter: p.painter, model: p.model, cost_usd: p.cost_usd, cost_estimated: p.cost_estimated,
    step: p.state === 'working' ? p.step : null, steps: FLOW.steps.map(s => { const x = p.steps[s.id]; return { id: s.id, label: s.label, status: x?.status ?? 'waiting', ...(x ? { started_at: iso(x.started_at), ms: x.ms ?? null, ...(x.detail ? { detail: x.detail } : {}), ...(x.tries ? { tries: x.tries } : {}) } : {}) }; }),
    ...(p.phone ? { phone_row: p.phone.row } : {}) };
}
export function status(m) {
  const s = m.s, l = m.link, c = m.db.counts(), painter = PAINTERS[s.painter.kind], todo = [], no = m.full();
  if (!m.phone.ready) todo.push({ id: 'phone', text: 'Connect the camera phone.', go: 'phone' });
  else if (l.error) todo.push({ id: 'phone', text: l.error, go: 'phone' });
  if (!painter.sees && !dogWords(s.dog, null).described) todo.push({ id: 'dog', text: 'Describe the dog, so the painter knows what it looks like.', go: 'dog' });
  if (c.unsure) todo.push({ id: 'unsure', text: c.unsure === 1 ? 'One portrait needs you.' : `${c.unsure} portraits need you.`, go: 'history' });
  const current = m.db.inState('working')[0];
  return { version: VERSION, now: iso(now(m)), enabled: s.studio.enabled, can_start: !no, ...(no ? { why_not: no.message } : {}), todo,
    counts: { painted: c.painted ?? 0, queued: c.queued ?? 0, needs_you: c.unsure ?? 0, failed: c.failed ?? 0, stopped: c.stopped ?? 0 }, current: current ? view(m, current) : null,
    waiting_on_phone: { count: l.waiting, ...(l.waiting && l.waiting_reason ? { reason: l.waiting_reason } : {}) }, limits: m.limits(),
    phone: { connected: !!l.ok_at && !l.error, looked_at: iso(l.looked_at), applet: l.applet ?? null } };
}
const start = (m, a, who, more) => {
  const key = a.request_key ? `${who.id}:${a.request_key}` : null, had = key && m.db.by('request_key', key);
  if (had) return view(m, had);
  return view(m, m.create({ style: a.style, title: a.title, who: who.name, request_key: key, ...more }));
};
const request_key = P('string', 'Optional. The same key returns the same portrait instead of starting another', { max: 100 });
const title = P('string', 'Title, up to 80 characters', { max: 80 });
const styleId = P('string', 'A style id from GET /v1/styles', { required: true, max: 32 });

export const OPS = {
  status: { access: 'view', rest: 'GET /v1/status', about: 'What is being made, what is left to set up, limits used and the phone', run: status },
  flow: { access: 'view', rest: 'GET /v1/flow', about: 'The flow: triggers, steps in order, what each needs, what happens on failure, where each runs now', run: m => ({ ...FLOW, steps: FLOW.steps.map(s => ({ ...s, runs_on: deviceFor(m, s.id) })), current: m.db.inState('working').map(p => view(m, p))[0] ?? null }) },
  topology: { access: 'view', rest: 'GET /v1/topology', about: 'The devices, their roles and state, and what travels between them', run: topology },

  portraits: { access: 'view', rest: 'GET /v1/portraits', about: 'Portraits, newest first', args: { state: P('string', 'Only this state', { enum: Object.keys(FLOW.states) }), style: P('string', 'Only this style', { max: 32 }), favorite: P('boolean', 'Only favourites (true) or the rest (false)'), limit: P('integer', '1 to 100, default 50', { min: 1, max: 100 }), cursor: P('string', 'next from the previous page') },
    run(m, a) { const c = a.cursor === undefined ? undefined : /^(\d{1,15})_([0-9a-f-]{36})$/.exec(a.cursor); if (c === null) throw new Invalid('cursor must be next from an earlier page', 'cursor');
      const r = m.db.list({ ...a, cursor: c && { at: Number(c[1]), id: c[2] } }); return { items: r.items.map(p => view(m, p)), next: r.next }; } },
  portrait: { access: 'view', rest: 'GET /v1/portraits/{id}', about: 'One portrait with its step log and painting instructions', args: { id }, run: (m, a) => { const p = one(m, a.id); return { ...view(m, p), prompt: p.prompt, look: p.look, box: p.box }; } },
  make: { access: 'manage', rest: 'POST /v1/portraits', about: 'Take a photo now and make a portrait', args: { style: styleId, title, camera: P('string', 'rear, front or house. Default: the camera in the settings', { enum: ['rear', 'front', 'house'] }), house_id: P('string', 'With camera house: its id', { max: 80 }), request_key },
    run(m, a, who) { const c = m.s.camera, kind = a.camera ?? c.kind, house_id = a.house_id ?? c.house_id; if (kind === 'house' && !house_id) throw new Invalid('Choose which house camera to use', 'house_id'); return start(m, a, who, { origin: 'studio', camera: { kind, house_id: kind === 'house' ? house_id : null } }); } },
  upload: { access: 'manage', rest: 'POST /v1/portraits/upload', about: 'Make a portrait from a photo you send. The body is the JPEG or PNG itself, up to 12 MB; the rest goes in the query', binary: true, args: { style: styleId, title, request_key }, run: (m, a, who, body) => start(m, a, who, { origin: 'upload', photo: body }) },
  portrait_set: { access: 'manage', rest: 'PATCH /v1/portraits/{id}', about: 'Change the title, note or favourite', args: { id, title, note: P('string', 'Up to 500 characters; null clears it', { max: 500, nullable: true }), favorite: P('boolean', 'Favourites are never deleted by age') },
    run(m, a) { one(m, a.id); const { id: i, ...set } = a; if (set.title !== undefined && !set.title.trim()) throw new Invalid('Give the portrait a title', 'title'); return view(m, Object.keys(set).length ? m.db.set(i, set, now(m)) : one(m, i)); } },
  retry: { access: 'manage', rest: 'POST /v1/portraits/{id}/retry', about: 'Try again. When a painted answer was lost, this asks for the same picture and pays nothing extra; start_over buys a new one', args: { id, start_over: P('boolean', 'Pay for a new picture') }, run: (m, a) => view(m, m.retry(a.id, a.start_over === true)) },
  cancel: { access: 'manage', rest: 'POST /v1/portraits/{id}/cancel', about: 'Stop a portrait that is not being painted yet', args: { id }, run(m, a) { const p = m.cancel(a.id); if (p.phone) m.tell(p.id); return view(m, p); } },
  portrait_delete: { access: 'manage', rest: 'DELETE /v1/portraits/{id}', about: 'Delete a portrait and its photo', args: { id }, run(m, a, who) { m.remove(a.id); m.db.log(who.name, 'portrait_delete', { id: a.id }, now(m)); return { deleted: a.id }; } },
  picture: { access: 'view', rest: 'GET /v1/portraits/{id}/picture', about: 'The painted portrait (JPEG or PNG)', args: { id, size: P('string', 'small for a copy up to 480 pixels', { enum: ['small', 'full'] }) }, run: (m, a) => image(m, a, 'picture') },
  photo: { access: 'view', rest: 'GET /v1/portraits/{id}/photo', about: 'The dog photo it was made from', args: { id, size: P('string', 'small for a copy up to 480 pixels', { enum: ['small', 'full'] }) }, run: (m, a) => image(m, a, 'photo') },

  styles: { access: 'view', rest: 'GET /v1/styles', about: 'The styles, with their painting instructions', run: m => ({ styles: m.db.styles().map(s => ({ ...s, built_in: BUILT_IN.some(b => b.id === s.id) })), effects: EFFECTS }) },
  style_set: { access: 'manage', rest: 'PUT /v1/styles/{id}', about: 'Add or change a style: {name, prompt, effect, enabled}. The phone buttons use oil, watercolour, pop-art and pencil', args: { id, style: P('object', 'The style, or the fields to change', { required: true }) },
    run(m, a, who) { const all = m.db.styles(), prev = all.find(s => s.id === a.id), s = checkStyle(a.id, a.style, prev); if (!prev && all.length >= 24) throw new Invalid('At most 24 styles', 'id', 'conflict'); m.db.put('styles', prev ? all.map(x => x.id === s.id ? s : x) : [...all, s]); m.db.log(who.name, 'style_set', { id: s.id, fields: Object.keys(a.style) }, now(m)); return s; } },
  style_delete: { access: 'manage', rest: 'DELETE /v1/styles/{id}', about: 'Remove an added style. A built-in one goes back to how it came', args: { id },
    run(m, a, who) { const all = m.db.styles(), b = BUILT_IN.find(s => s.id === a.id); if (!all.some(s => s.id === a.id)) throw missing('style'); m.db.put('styles', b ? all.map(s => s.id === b.id ? { ...b } : s) : all.filter(s => s.id !== a.id)); m.db.log(who.name, b ? 'style_reset' : 'style_delete', { id: a.id }, now(m)); return b ? { reset: a.id } : { deleted: a.id }; } },

  config: { access: 'view', rest: 'GET /v1/config', about: 'All settings, their defaults, how each is described and checked, and which keys are set (never the keys)', run: m => ({ ...m.cfg, defaults: defaults(), schema: schema(), keys: m.secrets.status() }) },
  config_set: { access: 'manage', rest: 'PATCH /v1/config', about: 'Change settings: send only what changes, null resets one', args: { set: P('object', 'Like {"painter": {"quality": "high"}}', { required: true }), if_revision: P('integer', 'Refuse if the settings changed since this revision', { min: 0 }) },
    run(m, a, who) {
      const c = m.cfg; if (a.if_revision !== undefined && a.if_revision !== c.revision) throw new Invalid('Someone else changed the settings. Load them again.', 'if_revision', 'revision_conflict');
      const settings = applyPatch(c.settings, a.set), fields = Object.keys(settings).flatMap(g => Object.keys(settings[g]).filter(k => settings[g][k] !== c.settings[g][k]).map(k => `${g}.${k}`));
      if (fields.length) { m.db.saveConfig({ revision: c.revision + 1, settings }); m.db.log(who.name, 'config_set', { fields }, now(m)); if (fields.some(f => f.startsWith('phone.'))) { m.link.ok_at = null; m.link.error = null; m.sync().then(() => m.kick()); } else m.kick(); }
      return m.cfg;
    } },
  key_set: { access: 'manage', rest: 'PUT /v1/keys/{name}', about: `Set a key: ${Object.keys(NAMES).join(' or ')}. Never shown again`, args: { name: P('string', 'Which one', { required: true }), value: P('string', 'The key', { required: true, max: 2048 }) }, run(m, a, who) { m.secrets.set(a.name, a.value); m.db.log(who.name, 'key_set', { name: a.name }, now(m)); if (a.name === 'phone_key') m.sync().then(() => m.kick()); return { name: a.name, configured: true }; } },
  key_clear: { access: 'manage', rest: 'DELETE /v1/keys/{name}', about: 'Remove a key', args: { name: P('string', 'Which one', { required: true }) }, run(m, a, who) { m.secrets.set(a.name, null); m.db.log(who.name, 'key_clear', { name: a.name }, now(m)); return { name: a.name, configured: false }; } },

  sync: { access: 'manage', rest: 'POST /v1/sync', about: 'Look at the phone now: test the connection and pick up waiting photos', async run(m) { await m.sync(); m.kick(); const s = status(m); return { phone: s.phone, waiting_on_phone: s.waiting_on_phone, ...(m.link.error ? { problem: m.link.error } : m.phone.ready ? {} : { problem: 'The phone is not set up.' }) }; } },
  cameras: { access: 'view', rest: 'GET /v1/cameras', about: 'Cameras the phone can use', async run(m) { try { return await m.phone.cameras(); } catch (e) { throw new Invalid(e.message, 'phone', 'phone_unreachable'); } } },
  allowance: { access: 'view', rest: 'GET /v1/allowance', about: "Pictures left this month on the Bridgit account", async run(m) { try { return await m.phone.allowance(); } catch (e) { throw new Invalid(e.message, 'phone', 'phone_unreachable'); } } },

  access: { access: 'manage', rest: 'GET /v1/access', about: 'Who has an access key', run: m => ({ items: m.db.access().map(x => ({ ...x, created_at: iso(x.created_at), used_at: iso(x.used_at) })) }) },
  access_add: { access: 'manage', rest: 'POST /v1/access', about: 'Make an access key. It is shown once', args: { name: P('string', 'Who it is for', { required: true, max: 60 }), role: P('string', 'view looks, manage also changes things', { required: true, enum: ['view', 'manage'] }) }, run(m, a, who) { const r = m.db.addAccess(a.name, a.role, now(m)); m.db.log(who.name, 'access_add', { name: a.name, role: a.role }, now(m)); return r; } },
  access_remove: { access: 'manage', rest: 'DELETE /v1/access/{id}', about: 'Take an access key away', args: { id }, run(m, a, who) {
    const all = m.db.access(), x = all.find(k => k.id === a.id); if (!x) throw missing('access key');
    if (x.role === 'manage' && all.filter(k => k.role === 'manage').length === 1) throw new Invalid('This is the last key that can change things', 'id', 'conflict');
    m.db.removeAccess(a.id); m.db.log(who.name, 'access_remove', { name: x.name }, now(m)); return { removed: a.id }; } },
  changes: { access: 'manage', rest: 'GET /v1/changes', about: 'Who changed what, and when', args: { limit: P('integer', '1 to 200, default 50', { min: 1, max: 200 }) }, run: (m, a) => ({ items: m.db.changes(a.limit ?? 50).map(c => ({ ...c, at: iso(c.at) })) }) }
};
async function image(m, a, kind) {
  const p = one(m, a.id), b = a.size === 'small' ? await m.small(p, kind) : m.read(p, kind);
  if (!b) throw missing(kind); return { image: b, type: typeOf(b) };
}

/** Checks [raw] against the operation's arguments. [loose]: they came from the address, so "5" is a number. */
export function checkArgs(op, raw, loose = new Set()) {
  const args = {}, spec = op.args ?? {};
  for (const [k, v0] of Object.entries(raw)) {
    if (!Object.hasOwn(spec, k)) throw new Invalid(`${k} isn't a parameter`, k);
    const p = spec[k]; let v = v0;
    if (loose.has(k)) { if (p.type === 'integer' && /^-?\d{1,12}$/.test(v)) v = Number(v); else if (p.type === 'boolean' && ['true', 'false'].includes(v)) v = v === 'true'; }
    const fine = v === null ? p.nullable : p.type === 'integer' ? Number.isInteger(v) : p.type === 'object' ? v && typeof v === 'object' && !Array.isArray(v) : typeof v === p.type;
    if (!fine) throw new Invalid(`${k} must be ${{ integer: 'a whole number', boolean: 'true or false', object: 'an object', string: 'text' }[p.type]}`, k);
    if (p.enum && !p.enum.includes(v)) throw new Invalid(`${k} must be one of ${p.enum.join(', ')}`, k);
    if (p.type === 'integer' && (v < p.min || v > (p.max ?? Infinity))) throw new Invalid(`${k} must be ${p.min} or more${p.max ? `, up to ${p.max}` : ''}`, k);
    if (typeof v === 'string' && (v.length > (p.max ?? 200) || (p.required && !v.trim()))) throw new Invalid(v.trim() ? `${k} is too long` : `${k} is required`, k);
    args[k] = v;
  }
  for (const [k, p] of Object.entries(spec)) if (p.required && args[k] === undefined) throw new Invalid(`${k} is required`, k);
  return args;
}
export const discovery = () => ({ service: 'Doggy Portrait Maker studio', version: VERSION,
  auth: 'Authorization: Bearer <access key>. A view key looks, a manage key also changes things. The first key is made on the studio computer: node service/main.mjs access add <name> --manage',
  start: ['GET /v1/status and follow todo', 'GET /v1/config, then PATCH /v1/config', 'PUT /v1/keys/phone_key', 'POST /v1/sync', 'POST /v1/portraits {"style":"oil"}', 'GET /v1/portraits/{id} until state is no longer queued or working'],
  operations: Object.entries(OPS).map(([name, o]) => ({ name, request: o.rest, access: o.access, about: o.about, ...(o.args ? { parameters: o.args } : {}) })),
  errors: 'JSON {error, message, field?}. 400 invalid_parameter; 401 unauthorized; 403 forbidden; 404 not_found; 409 conflict, revision_conflict, confirm_needed, dog_not_described, phone_not_set_up, switched_off; 413 too_big; 429 limit_reached, rate_limited; 502 phone_unreachable' });
