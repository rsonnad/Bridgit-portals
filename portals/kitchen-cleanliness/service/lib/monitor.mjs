// The monitor: schedule -> picture -> free change check -> one look -> verdict -> history -> notice.
// With no camera it does everything else, and keeps looking for a Tapo camera on the network.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AREAS, Invalid, defaults, inSchedule, local, upgrade, within } from './config.mjs';
import * as cam from './camera.mjs';
import * as jpeg from './jpeg.mjs';
import { discover } from './discover.mjs';
import { look } from './vision.mjs';
import { notify } from './notify.mjs';
import { JUDGED, dirtyNotice, judge, nightNotice } from './verdict.mjs';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, SEARCH = 5 * MIN, RETRY = MIN;
const IO = { frame: cam.frame, info: cam.info, knock: cam.knock, gray: jpeg.gray, look, discover, notify };

export class Monitor {
  constructor({ db, secrets, dir, now = Date.now, io = {}, log = () => {} }) {
    Object.assign(this, { db, secrets, dir, now, log, io: { ...IO, ...io } });
    mkdirSync(join(dir, 'photos'), { recursive: true, mode: 0o700 });
    this.health = { ok_at: null, error: null, since: null };
    this.errors = { vision: null, notify: null, search: null };
    this.pic = {}; this.nearby = []; this.searched_at = null; this.busy = new Set(); this.due = {}; this.pending = new Set(); this.last = null; this.pageUrl = null;
    this.load();
  }

  // ---- settings and camera ----
  load() {
    const c = this.db.getState('config');
    this.cfg = c ? { revision: c.revision, settings: upgrade(c.settings), camera: c.camera ?? null } : { revision: 0, settings: defaults(), camera: null };
  }
  save({ settings = this.cfg.settings, camera = this.cfg.camera }, actor, action, detail) {
    const old = this.cfg;
    this.db.setState('config', { revision: old.revision + 1, settings, camera });
    this.db.logChange(this.now(), actor, action, detail);
    this.load();
    const place = c => c && [c.host, c.port, c.stream, c.enabled, c.added_at].join();
    if (place(old.camera) !== place(camera)) this.newPicture();
    else if (JSON.stringify(old.settings.checks) !== JSON.stringify(settings.checks) || old.settings.detection.wait_for_empty !== settings.detection.wait_for_empty) this.db.setState('ref', null);
    if (old.settings.paused && !settings.paused || JSON.stringify(old.settings.schedule) !== JSON.stringify(settings.schedule)) this.due.check = 0;
  }
  /** Another camera or another stream: what the last picture showed no longer counts. */
  newPicture() { this.pic = {}; this.health = { ok_at: null, error: null, since: null }; this.db.setState('ref', null); this.due.check = 0; }
  get account() { const username = this.secrets.get('camera_username'), password = this.secrets.get('camera_password'); return username && password ? { username, password } : null; }
  get visionReady() { return !!(this.cfg.settings.vision.url && this.secrets.get('vision_token')); }
  get checking() { return AREAS.some(a => this.cfg.settings.checks[a]); }

  // ---- pictures ----
  /** The camera's picture, at most [maxAge] ms old. Viewers and the check share one request, so the camera serves one stream. */
  async frame(maxAge = 3000) {
    const c = this.cfg.camera, f = this.pic;
    if (!c) throw new Invalid('No camera has been added yet', undefined, 'no_camera');
    if (!c.enabled) throw new Invalid('The camera is switched off here', undefined, 'conflict');
    if (f.at && this.now() - f.at <= maxAge) return f;
    f.wait ??= (async () => {
      try {
        if (!this.account) throw new cam.CameraError('account', 'The camera account is missing. Add the camera again.');
        const b = await this.io.frame(c, this.account);
        if (f !== this.pic) throw new Error('The camera was changed');
        f.jpeg = b; f.at = this.now();
        if (this.health.error) this.log('info', 'camera is back');
        this.health = { ok_at: f.at, error: null, since: null };
        return f;
      } catch (e) {
        if (f === this.pic) {
          if (!this.health.error) this.log('warn', 'camera gave no picture', { reason: e.message });
          this.health = { ...this.health, error: e.message, since: this.health.since ?? this.now() };
        }
        throw new Invalid(e.message, undefined, 'camera_offline');
      } finally { f.wait = null; }
    })();
    return f.wait;
  }
  photoPath(id) { return join(this.dir, 'photos', id + '.jpg'); }
  photo(id) { try { return readFileSync(this.photoPath(id)); } catch { return null; } }

  // ---- checking ----
  looks() { const now = this.now(); return (this.db.getState('looks') ?? []).filter(t => now - t < HOUR && t <= now); }

  /** One check. Only one runs at a time; a second request gets the first one's result. */
  check(reason = 'schedule') { return this.running ??= this.#check(reason).finally(() => { this.running = null; }); }
  async #check(reason) {
    const steps = [], step = (id, ok, text) => steps.push({ id, ok, text });
    const done = (result, check = null) => { this.last = { at: this.now(), reason, result, steps, check_id: check?.id ?? null }; return { result, check }; };
    const s = this.cfg.settings, camera = this.cfg.camera, manual = reason === 'manual';
    step('schedule', true, manual ? 'Asked for' : 'Due');
    if (!camera) { step('picture', null, 'No camera yet'); return done('no_camera'); }
    let f; try { f = await this.frame(manual ? 1000 : 0); } catch (e) { step('picture', false, e.message); return done('offline'); }
    step('picture', true, 'Picture received');
    if (!this.checking) { step('look', null, 'Nothing is chosen to check'); return done('nothing_chosen'); }
    if (!this.visionReady) { step('look', null, 'The vision service isn’t set up'); return done('no_vision'); }

    const at = f.at, now = local(at, s.timezone), ref = this.db.getState('ref'), prev = ref && this.db.getCheck(ref.check);
    let small; try { small = await this.io.gray(f.jpeg); } catch (e) { step('change', false, e.message); return done('failed'); }
    const moved = jpeg.changed(ref && Buffer.from(ref.gray, 'base64'), small, s.detection.sensitivity);
    if (!manual && prev && !moved && prev.day === now.day && prev.verdict !== 'busy' && at - ref.looked < s.detection.reuse_min * MIN) {
      const c = this.db.extendCheck(prev.id, at);
      step('change', true, 'Same picture as before: the last answer holds, at no cost');
      this.settle(c); step('record', true, 'Added to the last check');
      return done('same', c);
    }
    step('change', true, manual ? 'Skipped' : moved ? 'The picture changed' : 'Time for a fresh look');

    const used = this.looks();
    if (used.length >= s.detection.max_looks_per_hour) { step('look', null, `The limit of ${s.detection.max_looks_per_hour} looks an hour is used up`); return done('capped'); }
    this.db.setState('looks', [...used, this.now()]); // counted before asking: a failed look can still cost money
    let seen;
    try { seen = await this.io.look(f.jpeg, s.checks, { url: s.vision.url, token: this.secrets.get('vision_token') }); this.errors.vision = null; }
    catch (e) { this.errors.vision = e.message; this.log('warn', 'look failed', { reason: e.message }); step('look', false, e.message); return done('failed'); }
    if (f !== this.pic || s.checks !== this.cfg.settings.checks) { step('look', null, 'The setup changed meanwhile'); return done('stale'); }
    const j = judge(seen, s.detection);
    step('look', true, { clean: 'Clean', messy: 'A bit messy', dirty: 'Needs cleaning', busy: 'Someone is in the kitchen: no verdict', unclear: 'The kitchen can’t be judged from this picture' }[j.verdict]);

    let c = this.db.addCheck({ at, day: now.day, verdict: j.verdict, areas: j.areas, items: j.items, reason: manual ? 'manual' : 'schedule' });
    const keep = s.retention.photos === 'all' || (s.retention.photos === 'needs_cleaning' && ['messy', 'dirty'].includes(j.verdict));
    if (keep && !j.private) try { writeFileSync(this.photoPath(c.id), f.jpeg, { mode: 0o600 }); this.db.setPhoto(c.id, true); c = this.db.getCheck(c.id); } catch (e) { this.log('error', 'photo not saved', { reason: e.code }); }
    this.db.setState('ref', { gray: small.toString('base64'), check: c.id, looked: at });
    this.log('info', 'check', { verdict: c.verdict, reason: c.reason });
    step('record', true, c.photo ? 'Saved with its picture' : 'Saved without a picture');
    this.settle(c);
    return done('looked', c);
  }

  /** Follows how long the kitchen has been dirty, and says so once it has stayed that way. */
  settle(c) {
    if (!JUDGED.includes(c.verdict)) return;
    const d = this.db.getState('dirty') ?? { since: null, told: null };
    if (c.verdict !== 'dirty') { if (d.since) this.db.setState('dirty', { ...d, since: null }); return; }
    d.since ??= c.at;
    const n = this.cfg.settings.notify, now = this.now();
    if (n.needs_cleaning && c.until - d.since >= n.dirty_for_min * MIN && !this.quiet() && (!d.told || now - d.told >= n.repeat_h * HOUR)) { d.told = now; this.tell('needs_cleaning', dirtyNotice(c), c.id); }
    this.db.setState('dirty', d);
  }
  quiet() { const n = this.cfg.settings.notify; return within(n.quiet_from, n.quiet_to, this.now(), this.cfg.settings.timezone); }
  /** Once an evening: no clean kitchen seen all day. Says nothing on a day the camera saw nothing. */
  evening() {
    const { notify: n, timezone } = this.cfg.settings, now = local(this.now(), timezone);
    if (!n.not_clean_yet || now.time < n.clean_by || this.quiet() || this.db.getState('evening') === now.day) return;
    this.db.setState('evening', now.day);
    const late = local(this.now() - HOUR, timezone); // started long after the hour: too late to ask
    if (late.day === now.day && late.time >= n.clean_by) return;
    const t = this.tally(now.day)[now.day];
    if (t && t.messy + t.dirty > 0 && t.clean === 0) this.tell('not_clean_yet', nightNotice(), this.db.lastCheck(true)?.id);
  }
  tally(fromDay) {
    const out = {};
    for (const r of this.db.tally(fromDay)) (out[r.day] ??= { clean: 0, messy: 0, dirty: 0, busy: 0, unclear: 0 })[r.verdict] = r.n;
    return out;
  }

  // ---- notices ----
  tell(kind, words, check_id) {
    const n = this.db.addNotice({ at: this.now(), kind, ...words, check_id });
    this.log('info', 'notice', { kind });
    if (!this.cfg.settings.notify.enabled) return;
    const p = this.send(n).then(() => this.db.noticeSent(n.seq, 'sent'), () => this.db.noticeSent(n.seq, 'failed')).finally(() => this.pending.delete(p));
    this.pending.add(p);
  }
  async send({ title, text, kind, at }) {
    try {
      const url = this.secrets.get('webhook_url');
      if (!url) throw new Error('Set the notification address in setup');
      await this.io.notify({ url, format: this.cfg.settings.notify.format, secret: this.secrets.get('webhook_secret'), message: { title, text, ...(kind ? { kind, at: new Date(at).toISOString() } : {}) } });
      this.errors.notify = null;
    } catch (e) { this.errors.notify = e.message; this.log('warn', 'notification failed', { reason: e.message }); throw e; }
  }
  /** What's new since this caller last asked, as one notice for a phone. */
  news(who) {
    const key = 'news:' + who, last = this.db.getState(key), none = { has_news: false, title: '', text: '' };
    if (last === null) { this.db.setState(key, this.db.lastNoticeSeq()); return none; }
    const all = this.db.noticesAfter(last); if (!all.length) return none;
    const n = all.at(-1); this.db.setState(key, n.seq);
    return { has_news: true, title: n.title, text: n.text, at: new Date(n.at).toISOString(), count: all.length };
  }

  // ---- finding the camera ----
  /** Tapo cameras on the network. Runs by itself while no camera is added, or while the added one isn't answering. */
  search() {
    return this.searching ??= this.io.discover().then(l => { this.nearby = l; this.errors.search = null; }, e => { this.nearby = []; if (this.errors.search !== e.message) this.log('warn', 'network search failed', { reason: e.message }); this.errors.search = e.message; })
      .then(() => { this.searched_at = this.now(); return this.nearby; }).finally(() => { this.searching = null; });
  }
  /** The same camera, answering at another address: the router gave it a new one. */
  get movedTo() { const c = this.cfg.camera; return c && this.health.error && c.device_id ? this.nearby.find(n => n.device_id === c.device_id && n.host !== c.host)?.host ?? null : null; }

  // ---- running ----
  every() { return this.cfg.settings.schedule.every_min * MIN; }
  pulse() {
    const now = this.now(), s = this.cfg.settings, c = this.cfg.camera;
    const once = (key, every, run) => {
      if (this.busy.has(key) || now < (this.due[key] ?? 0)) return;
      this.busy.add(key); this.due[key] = now + every;
      Promise.resolve().then(run).catch(e => this.log('error', 'job failed', { job: key, reason: e.message })).finally(() => this.busy.delete(key));
    };
    once('reload', 2000, () => { this.secrets.reload(); if ((this.db.getState('config')?.revision ?? 0) !== this.cfg.revision) { this.load(); this.newPicture(); } });
    if (this.visionReady !== this.couldLook) { this.couldLook = this.visionReady; this.due.check = 0; } // rate the kitchen as soon as it's possible
    if (s.camera_search && (!c || (c.enabled && this.health.error))) once('search', SEARCH, () => this.search());
    if (c?.enabled && !s.paused && inSchedule(s.schedule, now, s.timezone)) once('check', this.every(), async () => {
      const { result, check } = await this.check();
      // An unplugged camera is tried again soon; a kitchen in use is looked at again before the next full interval.
      if (result === 'offline') this.due.check = Math.min(this.due.check, this.now() + RETRY);
      else if (check?.verdict === 'busy') this.due.check = Math.min(this.due.check, this.now() + 5 * MIN);
    });
    once('evening', 30_000, () => { if (!s.paused) this.evening(); });
    once('tidy', HOUR, () => this.tidy());
  }
  tidy() {
    const r = this.cfg.settings.retention, now = this.now();
    for (const id of this.db.prune(now - r.days * DAY, now - Math.min(r.photo_days, r.days) * DAY)) rmSync(this.photoPath(id), { force: true });
    const known = this.db.photoIds(); // a picture left behind by a crash
    for (const f of readdirSync(join(this.dir, 'photos'))) if (!known.has(f.replace(/\.jpg$/, '')) && !this.running) rmSync(join(this.dir, 'photos', f), { force: true });
  }
  removeCheck(id) { rmSync(this.photoPath(id), { force: true }); if (this.db.getState('ref')?.check === id) this.db.setState('ref', null); return this.db.deleteCheck(id); }
  start() { this.timer = setInterval(() => this.pulse(), 500); this.pulse(); }
  async stop() { clearInterval(this.timer); await Promise.race([Promise.allSettled([...this.pending, this.running]), new Promise(r => setTimeout(r, 3000).unref())]); }
}
