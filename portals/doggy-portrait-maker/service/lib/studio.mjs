// Runs the flow. One portrait at a time; every step's result is saved before the next starts, so a restart carries on.
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Db } from './db.mjs';
import { Secrets } from './secrets.mjs';
import { Phone } from './phone.mjs';
import { PAINTERS, promptFor, dogWords } from './painters.mjs';
import { FLOW, STEP_IDS } from './flow.mjs';
import { Fault } from './fault.mjs';
import { grow, shrink, typeOf } from './images.mjs';
import { Invalid } from './config.mjs';

const WAITS = [2000, 5000, 10_000], LOST = [15_000, 30_000, 60_000];
const LOOK = ['coat', 'coat_length', 'ears', 'pose'];

/** The start of today and of this month in [zone], as milliseconds. */
export function periods(now, zone) {
  const parts = t => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(t).map(p => [p.type, Number(p.value)]));
  const at = (y, m, d) => { let t = Date.UTC(y, m - 1, d); for (let i = 0; i < 2; i++) { const p = parts(t); t += Date.UTC(y, m - 1, d) - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second); } return t; };
  const p = parts(now); return { day: at(p.year, p.month, p.day), month: at(p.year, p.month, 1) };
}

export class Studio {
  constructor({ dir, now = Date.now, sleep, fetch: f = fetch, log = () => {} }) {
    for (const d of ['', 'photos', 'portraits', 'small']) mkdirSync(join(dir, d), { recursive: true, mode: 0o700 });
    this.dir = dir; this.now = now; this.fetch = f; this.logLine = log;
    this.stop = new AbortController();
    this.sleep = sleep ?? (ms => new Promise(r => { const t = setTimeout(r, ms); this.stop.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); }));
    this.db = new Db(join(dir, 'studio.sqlite')); this.secrets = new Secrets(dir);
    this.phone = new Phone({ settings: () => this.s, key: () => this.secrets.get('phone_key'), fetch: f });
    this.link = { ok_at: null, error: null, health: null, applet: undefined, waiting: 0, looked_at: null };
    this.running = null; this.syncing = null; this.smalls = new Map();
    // A portrait cut off by a restart goes back in the queue. Its finished steps are kept.
    for (const p of this.db.inState('working')) {
      if (p.step === 'paint' && !PAINTERS[p.painter]?.sameKey) this.db.set(p.id, { state: 'unsure', code: 'restarted', reason: 'The studio restarted while your image service was painting. It may have charged for the picture.', finished_at: now(), report_due: !!p.phone }, now());
      else this.db.set(p.id, { state: 'queued' }, now());
    }
  }
  get cfg() { return this.db.config(); }
  get s() { return this.cfg.settings; }
  file(p, kind) { return join(this.dir, kind === 'photo' ? 'photos' : 'portraits', p.id); }
  read(p, kind) { const f = this.file(p, kind); return p[kind + '_type'] && existsSync(f) ? readFileSync(f) : null; }
  write(p, kind, bytes) { const f = this.file(p, kind); writeFileSync(f + '.tmp', bytes, { mode: 0o600 }); renameSync(f + '.tmp', f); this.forget(p.id, kind); }
  forget(id, kind) { rmSync(join(this.dir, 'small', `${id}-${kind}`), { force: true }); }
  /** A copy small enough for a grid. Falls back to the full picture when ffmpeg isn't there. */
  async small(p, kind) {
    const f = join(this.dir, 'small', `${p.id}-${kind}`), full = this.read(p, kind);
    if (!full) return null; if (existsSync(f)) return readFileSync(f);
    if (!this.smalls.has(f)) this.smalls.set(f, shrink(full, 480).then(b => { if (existsSync(this.file(p, kind))) writeFileSync(f, b, { mode: 0o600 }); return b; }, () => full).finally(() => this.smalls.delete(f)));
    return this.smalls.get(f);
  }

  limits() {
    const s = this.s, now = this.now(), t = periods(now, s.studio.timezone), day = this.db.spent(t.day), month = this.db.spent(t.month);
    return { today: { portraits: day.n, of: s.limits.per_day, usd: +day.usd.toFixed(4), of_usd: s.limits.day_usd }, month: { usd: +month.usd.toFixed(4), of_usd: s.limits.month_usd } };
  }
  /** Why no new portrait may start now, or null. */
  full() {
    const l = this.limits(), s = this.s, price = PAINTERS[s.painter.kind].paid ? s.painter.price_usd : 0;
    if (!s.studio.enabled) return new Invalid('Portraits are switched off.', undefined, 'switched_off');
    if (l.today.portraits >= l.today.of) return new Invalid(`Today's ${l.today.of} portraits are used up.`, undefined, 'limit_reached');
    return this.overMoney(price);
  }
  overMoney(price) {
    const l = this.limits();
    if (price && l.today.usd + price > l.today.of_usd + 1e-9) return new Invalid("Today's painting budget is used up.", undefined, 'limit_reached');
    if (price && l.month.usd + price > l.month.of_usd + 1e-9) return new Invalid("This month's painting budget is used up.", undefined, 'limit_reached');
    return null;
  }

  create({ style, title, origin, who, camera, photo, photo_at, phone, look, request_key }) {
    const st = this.db.styles().find(x => x.id === style), s = this.s;
    if (!st || !st.enabled) throw new Invalid(`There is no style called ${style}`, 'style');
    const no = this.full(); if (no) throw no;
    if (!PAINTERS[s.painter.kind].sees && !dogWords(s.dog, look).described) throw new Invalid("This painter never sees the photo. Describe the dog in Setup first.", 'dog.description', 'dog_not_described');
    if (!phone && !this.phone.ready && (!photo || s.check.enabled)) throw new Invalid(photo ? 'The dog check runs through the camera phone. Set up the phone, or switch the check off.' : 'Set up the camera phone first, or add a photo.', 'phone', 'phone_not_set_up');
    if (photo && !typeOf(photo)) throw new Invalid('Add a JPEG or PNG photo', 'photo');
    const now = this.now(), name = s.dog.name;
    const p = this.db.add({ title: title?.trim() || (name ? `${name}, ${st.name.toLowerCase()}` : `${st.name} portrait`), style, origin, requested_by: who, state: 'queued', camera: camera ?? null, phone: phone ?? null, phone_row: phone ? `${phone.applet}/${phone.row}` : null, look: look ?? null, request_key: request_key ?? null, photo_at: photo_at ?? null }, now);
    if (phone) this.db.see(p.phone_row, now);
    this.db.charge('start', p.id, 0, now);
    if (photo) { this.write(p, 'photo', photo); this.db.set(p.id, { photo_type: typeOf(photo) }, now); }
    this.kick();
    return this.db.get(p.id);
  }

  kick() { if (!this.running && !this.stop.signal.aborted) this.running = this.work().catch(e => this.logLine('worker: ' + e.message)).finally(() => { this.running = null; }); return this.running; }
  async work() { for (let p; !this.stop.signal.aborted && this.s.studio.enabled && (p = this.db.inState('queued')[0]);) await this.run(p.id); }
  async idle() { while (this.running || this.syncing) await (this.running ?? this.syncing); }

  async run(id) {
    this.db.set(id, { state: 'working', reason: null, code: null, finished_at: null }, this.now());
    for (const step of STEP_IDS) {
      let p = this.db.get(id); if (!p || p.state === 'cancelled') return;
      if (['done', 'skipped'].includes(p.steps[step]?.status)) continue;
      const spec = FLOW.steps.find(x => x.id === step), started = this.now();
      this.db.set(id, { step, steps: { ...p.steps, [step]: { status: 'working', started_at: started } } }, started);
      let end;
      for (let n = 1; ; n++) {
        try { const r = await this[step](this.db.get(id)); end = { status: r?.skipped ? 'skipped' : 'done', detail: r?.skipped ?? r?.detail ?? null, set: r?.set }; }
        catch (e) {
          const x = e instanceof Fault ? e : new Fault('internal', 'Something went wrong in the studio.');
          if (!(e instanceof Fault)) this.logLine(`${step}: ${e.stack}`);
          const lost = step === 'paint' && x.unsure && PAINTERS[this.db.get(id)?.painter]?.sameKey;
          if (n < spec.tries && !this.stop.signal.aborted && this.db.get(id)?.state === 'working' && (lost || (x.again && !x.unsure))) { await this.sleep((lost ? LOST : WAITS)[n - 1]); if (!this.stop.signal.aborted) continue; }
          // Shutting down mid-wait: leave it "working" so the next start puts it back in the queue.
          if (this.stop.signal.aborted && (lost || x.again)) return;
          end = { status: x.stop ? 'stopped' : x.unsure ? 'unsure' : 'failed', detail: x.message, code: x.code };
        }
        end.tries = n; break;
      }
      p = this.db.get(id); if (!p) return;
      const now = this.now(), log = { status: end.status, started_at: started, ms: now - started, ...(end.detail ? { detail: end.detail } : {}), ...(end.code ? { code: end.code } : {}), ...(end.tries > 1 ? { tries: end.tries } : {}) };
      const bad = ['stopped', 'unsure', 'failed'].includes(end.status) && step !== 'report';
      this.db.set(id, { ...end.set, steps: { ...p.steps, [step]: log }, ...(bad && p.state !== 'cancelled' ? { state: end.status, reason: end.detail, code: end.code, finished_at: now, report_due: !!p.phone } : {}) }, now);
      if (bad) { if (p.phone) await this.tell(id); return; }
    }
    const p = this.db.get(id);
    if (p?.state === 'working') { this.db.set(id, { state: 'painted', step: null, finished_at: this.now() }, this.now()); this.tidy(); }
  }

  async photo(p) {
    if (p.photo_type) return { skipped: p.origin === 'upload' ? 'The photo was added' : 'The photo is already here' };
    let bytes, at = p.photo_at;
    if (p.phone) bytes = await this.phone.photo(p.phone.applet, p.phone.photo);
    else { const r = await this.phone.snapshot(p.camera); bytes = r.bytes; at = r.at ?? this.now(); }
    this.write(p, 'photo', bytes);
    return { set: { photo_type: typeOf(bytes), photo_at: at }, detail: p.phone ? 'Copied from the phone' : null };
  }
  async check(p) {
    const s = this.s.check;
    if (p.phone) return { skipped: 'The phone already checked this photo' };
    if (!s.enabled) return { skipped: 'The check is switched off' };
    const photo = this.read(p, 'photo');
    // The phone takes about 1.5 MB. Its own photos are smaller; a big added one is made smaller first.
    const r = await this.phone.find(photo.length > 1_200_000 ? await shrink(photo, 1568) : photo, s.where);
    if (r.cost_usd) this.db.charge('check', p.id, r.cost_usd, this.now());
    if (!r.box) throw new Fault('no_dog', 'No dog could be seen in the photo.', { stop: true });
    const size = Math.round((r.box.x1 - r.box.x0) * (r.box.y1 - r.box.y0) * 100);
    if (size < s.min_size_percent) throw new Fault('dog_too_small', `The dog fills only ${size}% of the photo.`, { stop: true });
    return { set: { box: r.box }, detail: `The dog fills ${size}% of the photo` };
  }
  async describe(p) {
    const s = this.s, style = this.db.styles().find(x => x.id === p.style), painter = PAINTERS[s.painter.kind];
    if (!style) throw new Fault('no_style', 'The style was removed.');
    if (!painter.sees && !dogWords(s.dog, p.look).described) throw new Fault('dog_not_described', 'Nothing describes the dog. Add a description in Setup.');
    return { set: { painter: s.painter.kind, prompt: promptFor({ style, dog: s.dog, look: p.look, sees: painter.sees }) } };
  }
  async paint(p) {
    const s = this.s, painter = PAINTERS[p.painter], price = painter.paid ? s.painter.price_usd : 0;
    // One key per paid attempt: asking again with it returns the same picture instead of buying another.
    const key = `portrait-${p.id}-${p.paint_try}`, holds = this.db.kv('hold:' + key);
    if (!holds) { const no = this.overMoney(price); if (no) throw new Fault(no.code, no.message); if (painter.paid) this.db.put('hold:' + key, { charge: this.db.charge('paint', p.id, price, this.now()) }); }
    const charge = this.db.kv('hold:' + key)?.charge;
    let r;
    try {
      r = await painter.paint({ phone: this.phone, photo: this.read(p, 'photo'), box: p.box && s.check.crop ? grow(p.box, s.check.margin_percent) : null, prompt: p.prompt, key, style: this.db.styles().find(x => x.id === p.style), s: s.painter, secret: this.secrets.get('painter_key'), fetch: this.fetch });
      if (!typeOf(r.bytes)) throw new Fault('no_picture', "The painter's answer had no picture in it.");
    } catch (e) { if (charge && e instanceof Fault && !e.unsure && e.code !== 'no_picture') { this.db.settle(charge, 0); this.db.put('hold:' + key, null); } throw e; }
    if (charge && r.cost_usd !== null) this.db.settle(charge, r.cost_usd);
    if (!this.db.get(p.id)) return {};
    this.write(p, 'picture', r.bytes);
    return { set: { picture_type: typeOf(r.bytes), model: r.model, cost_usd: r.cost_usd ?? price, cost_estimated: r.cost_usd === null || !!r.estimated } };
  }
  async report(p) {
    if (!p.phone) return { skipped: 'It was not started on the phone' };
    this.db.set(p.id, { report_due: true }, this.now());
    if (!await this.tell(p.id, 'painted')) throw new Fault('phone_unreachable', "The phone couldn't be told yet. It is told at the next look.");
  }
  /** Writes a portrait's status to its row on the phone. True when the phone took it. */
  async tell(id, as) {
    const p = this.db.get(id); if (!p?.phone) return true;
    const state = as ?? p.state, now = this.now();
    const status = { painted: 'painted', stopped: 'skipped', cancelled: 'skipped', failed: 'failed', unsure: 'failed' }[state] ?? 'painting';
    try {
      await this.phone.report(p.phone.applet, p.phone.row, { status, portrait_id: p.id, note: state === 'painted' ? null : p.reason?.slice(0, 300) ?? null, painted_at: state === 'painted' ? new Date(now).toISOString() : null });
      this.db.set(id, { report_due: false }, now); return true;
    } catch (e) {
      if (['row_not_found', 'not_found', 'invalid_parameter'].includes(e.code)) { this.db.set(id, { report_due: false }, now); return true; } // the row or the applet was removed, or can't take it
      return false;
    }
  }

  /** Looks at the phone: is it there, does it have waiting photos, does it still need to hear about finished ones. */
  sync() { return this.syncing ??= this.look().finally(() => { this.syncing = null; }); }
  async look() {
    const l = this.link, now = this.now(); l.looked_at = now;
    if (!this.phone.ready) { Object.assign(l, { ok_at: null, error: null, health: null, applet: undefined, waiting: 0 }); return l; }
    try {
      l.health = await this.phone.health(); l.applet = await this.phone.applet(); l.waiting = 0;
      if (l.applet && this.s.phone.import_taps) await this.take(l.applet);
      for (const p of this.db.reportsDue()) if (await this.tell(p.id)) { const q = this.db.get(p.id); if (q.steps.report?.status === 'failed') this.db.set(p.id, { steps: { ...q.steps, report: { ...q.steps.report, status: 'done', detail: 'Told later' } } }, this.now()); }
      l.ok_at = this.now(); l.error = null;
    } catch (e) { l.error = e instanceof Fault ? e.message : 'The camera phone could not be read.'; if (!(e instanceof Fault)) this.logLine('sync: ' + e.stack); }
    this.tidy(); return l;
  }
  async take(applet) {
    const rows = await this.phone.rows(applet.id), styles = this.db.styles();
    for (const p of this.db.inState('queued')) if (p.phone?.applet === applet.id && rows.find(r => r.id === p.phone.row)?.status === 'skipped') this.db.set(p.id, { state: 'cancelled', reason: 'Skipped on the phone', finished_at: this.now() }, this.now());
    for (const r of rows.filter(r => r.status === 'to_paint')) {
      const key = `${applet.id}/${r.id}`; if (this.db.seen(key)) continue;
      if (!r.source || !styles.some(x => x.id === r.style && x.enabled) || this.full()) { this.link.waiting++; continue; }
      const look = Object.fromEntries(LOOK.filter(k => typeof r[k] === 'string').map(k => [k, r[k]])), at = typeof r.taken_at === 'number' ? r.taken_at : Date.parse(r.taken_at);
      try { const p = this.create({ style: r.style, title: typeof r.title === 'string' ? r.title.slice(0, 80) : null, origin: 'phone', who: 'Phone', phone: { applet: applet.id, row: String(r.id), photo: r.source }, look: Object.keys(look).length ? look : null, photo_at: Number.isFinite(at) ? at : null }); await this.tell(p.id); }
      catch (e) { if (!(e instanceof Invalid)) throw e; this.link.waiting++; this.link.waiting_reason = e.message; }
    }
    if (!this.link.waiting) this.link.waiting_reason = null; else { const no = this.full(); if (no) this.link.waiting_reason = no.message; }
  }

  retry(id, again) {
    const p = this.db.get(id); if (!p) throw new Invalid('No such portrait', 'id', 'not_found');
    if (!['failed', 'stopped', 'unsure', 'cancelled'].includes(p.state)) throw new Invalid('Only a portrait that ended without a picture can be tried again', 'id', 'conflict');
    if (!this.s.studio.enabled) throw new Invalid('Portraits are switched off.', undefined, 'switched_off');
    // A lost answer is asked for again with the same key. Buying a new picture has to be said out loud.
    const same = p.state === 'unsure' && PAINTERS[p.painter]?.sameKey && !again;
    if (p.state === 'unsure' && !same && !again) throw new Invalid('This picture may already have been charged for. Send start_over: true to pay for a new one.', 'start_over', 'confirm_needed');
    const steps = { ...p.steps }; const from = p.state === 'stopped' ? 'photo' : Object.keys(steps).find(k => !['done', 'skipped'].includes(steps[k].status)) ?? 'photo';
    for (const k of STEP_IDS.slice(same ? STEP_IDS.indexOf('paint') : Math.min(STEP_IDS.indexOf(from), STEP_IDS.indexOf('describe')))) delete steps[k];
    // A photo without a dog in it needs a new photo; one taken on the phone or added by hand is all there is.
    const fresh = p.state === 'stopped' && p.origin === 'studio';
    if (fresh) delete steps.photo;
    this.db.set(id, { state: 'queued', step: null, reason: null, code: null, steps, finished_at: null, paint_try: p.paint_try + (same ? 0 : 1), ...(fresh ? { photo_type: null, photo_at: null, box: null } : {}) }, this.now());
    this.kick(); return this.db.get(id);
  }
  cancel(id) {
    const p = this.db.get(id); if (!p) throw new Invalid('No such portrait', 'id', 'not_found');
    if (p.state !== 'queued' && !(p.state === 'working' && ['photo', 'check', 'describe'].includes(p.step))) throw new Invalid(p.state === 'working' ? 'It is already being painted' : 'It has already ended', 'id', 'conflict');
    return this.db.set(id, { state: 'cancelled', reason: 'Cancelled', finished_at: this.now(), report_due: !!p.phone }, this.now());
  }
  remove(id) {
    const p = this.db.get(id); if (!p) throw new Invalid('No such portrait', 'id', 'not_found');
    if (p.state === 'working') throw new Invalid('Wait until it has finished', 'id', 'conflict');
    this.db.remove(id); for (const k of ['photo', 'picture']) { rmSync(this.file(p, k), { force: true }); this.forget(id, k); }
  }
  tidy() { const k = this.s.keep; for (const id of this.db.expired(this.now() - k.days * 86_400_000, k.max)) this.remove(id); }

  start() { const loop = async () => { while (!this.stop.signal.aborted) { await this.sync(); this.kick(); await this.sleep(this.s.phone.poll_s * 1000); } }; this.loop = loop(); }
  async close() { this.stop.abort(); await this.running; await this.syncing; await this.loop; this.db.close(); }
}
