// The event pipeline: picture -> free change check -> one look when something changed -> tracker -> event ->
// greeting and notification. Protect's own detections come in beside it and work without a vision model.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assignments, defaults, isQuiet, upgrade } from './config.mjs';
import * as cams from './cameras.mjs';
import * as jpeg from './jpeg.mjs';
import * as track from './tracker.mjs';
import * as vision from './vision.mjs';
import * as outputs from './outputs.mjs';
import { fingerprint, protectClient } from './protect.mjs';

const HOUR = 3600_000;
const FRESH_GREETING = 30_000, FRESH_NOTICE = 600_000, VISIT_LOOK = 20_000;
const IO = { snapshot: cams.snapshot, streams: cams.streams, gray: jpeg.gray, look: vision.look, protect: protectClient, fingerprint, speak: outputs.speak, notify: outputs.notify };

/** What an event says, in a notification or a phone notice. */
export function words(e) {
  const n = e.count, many = (one, more) => n > 1 ? `${n} ${more}` : one;
  if (e.kind === 'package') return { title: many('A package is at the front door', 'packages are at the front door'), text: 'It stays on the list until it is marked as brought in.' };
  if (e.kind === 'person') return { title: 'Someone is at the front door', text: `${e.greeted ? 'They were greeted aloud. ' : ''}${e.photo ? 'The visit is in the history with a photo.' : 'The visit is in the history.'}` };
  const what = many('A vehicle', 'vehicles');
  return { title: e.change === 'left' ? `${what} left` : e.change === 'arrived' ? `${what} arrived` : `${what} moved in the driveway`, text: `Seen by ${e.camera_name}.` };
}

export class Monitor {
  constructor({ db, secrets, dir, now = Date.now, io = {}, log = () => {} }) {
    Object.assign(this, { db, secrets, dir, now, log, io: { ...IO, ...io } });
    mkdirSync(join(dir, 'photos'), { recursive: true, mode: 0o700 });
    this.health = {}; this.watch = {}; this.frames = {}; this.busy = new Set(); this.due = {}; this.pending = new Set();
    this.errors = { vision: null, protect: null, greeting: null, notify: null };
    this.protect = { client: null, key: '', ok_at: null, fails: 0 };
    this.load();
  }

  // ---- settings ----
  load() {
    const c = this.db.getState('config');
    this.cfg = c ? { revision: c.revision, settings: upgrade(c.settings), cameras: c.cameras } : { revision: 0, settings: defaults(), cameras: [] };
    this.plan = assignments(this.cfg.cameras, this.cfg.settings);
  }
  save({ settings = this.cfg.settings, cameras = this.cfg.cameras }, actor, action, detail) {
    const before = this.cfg.cameras;
    this.db.setState('config', { revision: this.cfg.revision + 1, settings, cameras });
    this.db.logChange(this.now(), actor, action, detail);
    this.load();
    for (const old of before) {
      const cur = cameras.find(c => c.id === old.id);
      // Another picture or another job: what this camera last counted no longer means anything.
      if (!cur || JSON.stringify(cur.source) !== JSON.stringify(old.source) || cur.role !== old.role) this.forget(old.id);
    }
  }
  forget(id) { delete this.watch[id]; delete this.frames[id]; delete this.health[id]; this.db.dropState(`track:${id}:`); }
  camera(id) { return this.cfg.cameras.find(c => c.id === id); }
  get visionReady() { return !!(this.cfg.settings.vision.url && this.secrets.get('vision_token')); }
  get protectReady() { const p = this.cfg.settings.protect; return !!(p.host && p.username && p.fingerprint256 && this.secrets.get('protect_password')); }

  // ---- pictures ----
  /** The camera's picture, at most [maxAge] ms old. Viewers and the pipeline share one request. */
  async frame(id, maxAge = 1500) {
    const cam = this.camera(id), f = this.frames[id] ??= {};
    if (f.at && this.now() - f.at <= maxAge) return f;
    f.wait ??= (async () => {
      const h = this.health[id] ??= { ok_at: null, error: null, since: null };
      try {
        const b = await this.io.snapshot(cam, this.cfg.settings, this.secrets);
        f.jpeg = b; f.at = this.now();
        if (h.error) this.log('info', 'camera is back', { camera: id });
        Object.assign(h, { ok_at: f.at, error: null, since: null });
        return f;
      } catch (e) {
        if (!h.error) this.log('warn', 'camera gave no picture', { camera: id, reason: e.message });
        Object.assign(h, { error: e.message, since: h.since ?? this.now() });
        throw e;
      } finally { f.wait = null; }
    })();
    return f.wait;
  }
  photoPath(id) { return join(this.dir, 'photos', id + '.jpg'); }
  photo(id) { try { return readFileSync(this.photoPath(id)); } catch { return null; } }
  keepPhoto(event, b) {
    if (!b) return;
    try { writeFileSync(this.photoPath(event.id), b, { mode: 0o600 }); this.db.setEvent(event.id, { photo: true }); }
    catch (e) { this.log('error', 'photo not saved', { reason: e.code }); }
  }

  // ---- looking ----
  /** Counts looks over the last hour. Routine looks stop at 80% so a real detection still gets one. */
  takeLook(reason) {
    const now = this.now(), used = (this.db.getState('looks') ?? []).filter(t => now - t < HOUR && t <= now), max = this.cfg.settings.detection.max_looks_per_hour;
    const cap = ['change', 'recheck'].includes(reason) ? Math.max(1, Math.floor(max * 0.8)) : max;
    if (used.length >= cap) return false;
    this.db.setState('looks', [...used, now]);
    return true;
  }
  looksUsed() { const now = this.now(); return (this.db.getState('looks') ?? []).filter(t => now - t < HOUR).length; }

  /** One turn for one camera. [detected]: Protect saw something, so look now. Returns what happened. */
  async tick(cam, detected = false) {
    const jobs = this.plan.jobs[cam.id] ?? [], d = this.cfg.settings.detection;
    let f; try { f = await this.frame(cam.id, 0); } catch { return 'offline'; }
    if (!jobs.length) return 'idle';
    const w = this.watch[cam.id] ??= { ref: null, looked: 0, quiet: 0, again: false };
    if (!this.visionReady) return 'no-vision';
    let small; try { small = await this.io.gray(f.jpeg); } catch (e) { this.health[cam.id].error = e.message; return 'offline'; }
    const now = this.now(), since = now - w.looked;
    const present = jobs.includes('person') && this.db.getState(`track:${cam.id}:person`)?.present;
    const moved = jpeg.changed(w.ref, small, d.sensitivity);
    const reason = detected ? 'detected' : w.again ? 'confirm' : present && since > VISIT_LOOK ? 'visit' : moved ? 'change' : d.recheck_s && since > d.recheck_s * 1000 ? 'recheck' : null;
    if (!reason) { w.ref = jpeg.settle(w.ref, small); return 'unchanged'; }
    // Branches in the wind: looks that keep finding nothing new are spaced out, up to a minute apart.
    if (reason === 'change' && w.quiet && since < Math.min(60_000, 5000 * 2 ** w.quiet)) return 'waiting';
    if (!this.takeLook(reason)) return 'capped';
    w.looked = now;
    let seen;
    try { seen = await this.io.look(f.jpeg, jobs, { url: this.cfg.settings.vision.url, token: this.secrets.get('vision_token') }); this.errors.vision = null; }
    catch (e) { this.errors.vision = e.message; w.quiet = Math.min(w.quiet + 1, 5); this.log('warn', 'look failed', { camera: cam.id, reason: e.message }); return 'failed'; }
    if (this.camera(cam.id) !== cam) return 'stale'; // set up differently while the model was looking
    w.ref = small;
    if (!seen.clear) { w.again = false; w.quiet = Math.min(w.quiet + 1, 5); return 'unclear'; }
    const r = this.apply(cam, jobs, seen, f);
    w.again = r.again; w.quiet = r.news || r.again ? 0 : Math.min(w.quiet + 1, 5);
    return 'looked';
  }

  /** What one look saw, turned into events. */
  apply(cam, jobs, seen, f) {
    let again = false, news = false;
    const key = k => `track:${cam.id}:${k}`, limited = this.plan.coverage.vehicle.state === 'limited';
    if (jobs.includes('person') && typeof seen.person === 'boolean') {
      const r = this.person(cam, seen.person, f.at, { at: f.at, photo: f.jpeg, source: 'vision', confidence: seen.confidence?.person });
      again ||= r.again; news ||= r.news;
    }
    for (const kind of ['package', 'vehicle']) {
      if (!jobs.includes(kind) || !Number.isInteger(seen[kind])) continue;
      const r = track.count(this.db.getState(key(kind)), seen[kind], kind === 'package' ? { first: 0, blocked: seen.person === true } : {});
      this.db.setState(key(kind), r.state);
      again ||= r.again;
      if (!r.delta) continue;
      news = true;
      if (kind === 'package' && r.delta < 0) { this.collected(cam, r.state.n, -r.delta, f.at); continue; }
      this.record({ kind, change: kind === 'package' ? 'delivered' : r.delta > 0 ? 'arrived' : 'left', count: Math.abs(r.delta), waiting: kind === 'package', limited: kind === 'vehicle' && limited,
        source: 'vision', confidence: seen.confidence?.[kind], started_at: f.at, ended_at: kind === 'vehicle' ? f.at : null }, cam, f.jpeg);
    }
    return { again, news };
  }

  person(cam, present, at, { at: start, photo, source, confidence }) {
    const key = `track:${cam.id}:person`, prev = this.db.getState(key), r = track.visit(prev, present, at);
    let id = prev?.event ?? null, news = false;
    if (r.change === 'seen' || r.change === 'rejoin') { if (!this.db.setEvent(id, { last_seen_at: r.state.last, ended_at: null })) r.change = r.change === 'rejoin' ? 'open' : 'seen'; }
    if (r.change === 'open') { id = this.record({ kind: 'person', change: 'arrived', source, confidence, started_at: start, last_seen_at: at }, cam, photo).id; news = true; }
    if (r.change === 'close') this.db.setEvent(id, { ended_at: r.state.last });
    this.db.setState(key, { ...r.state, event: id });
    return { again: !!r.again, news };
  }

  /** Fewer parcels than before: the ones that waited longest are the ones brought in. */
  collected(cam, left, gone, at) {
    for (const e of this.db.waitingPackages().filter(e => e.camera_id === cam.id)) {
      if (left > 0 && e.count > gone) break;
      this.db.setEvent(e.id, { waiting: false, ended_at: at, last_seen_at: at });
      gone -= e.count;
      if (left > 0 && gone <= 0) break;
    }
  }

  record(e, cam, photo) {
    const event = this.db.addEvent({ ...e, camera_id: cam.id, camera_name: cam.name });
    if (e.kind !== 'person' || this.cfg.settings.retention.visitor_photos) this.keepPhoto(event, photo);
    this.log('info', 'event', { kind: event.kind, change: event.change, count: event.count, camera: cam.id, source: event.source });
    const p = this.react(event).catch(e => this.log('error', 'reaction failed', { reason: e.message })).finally(() => this.pending.delete(p));
    this.pending.add(p);
    return this.db.getEvent(event.id);
  }

  // ---- greeting and notification ----
  async react(event) {
    const age = this.now() - event.started_at;
    if (event.kind === 'person' && age < FRESH_GREETING) await this.greet(event);
    const n = this.cfg.settings.notify;
    if (!n.enabled || !n[event.kind] || age > FRESH_NOTICE || this.quiet(n)) return;
    await this.sendNotice(this.db.getEvent(event.id) ?? event).then(() => this.db.setEvent(event.id, { notified: 'sent' }), () => this.db.setEvent(event.id, { notified: 'failed' }));
  }
  quiet(g) { return isQuiet(g.quiet_from, g.quiet_to, this.now(), this.cfg.settings.timezone); }
  async greet(event) {
    const g = this.cfg.settings.greeting, last = this.db.getState('greeted_at') ?? 0;
    if (!g.enabled || this.quiet(g) || this.now() - last < g.cooldown_s * 1000) return;
    this.db.setState('greeted_at', this.now()); // before speaking: two sightings never speak twice
    try { await this.io.speak(g); this.errors.greeting = null; this.db.setEvent(event.id, { greeted: true }); }
    catch (e) { this.errors.greeting = e.message; this.db.setState('greeted_at', last); this.log('warn', 'greeting failed', { reason: e.message }); }
  }
  async sendNotice(event, message = words(event)) {
    const url = this.secrets.get('webhook_url');
    try {
      if (!url) throw new Error('Set the notification address in setup');
      await this.io.notify({ url, format: this.cfg.settings.notify.format, secret: this.secrets.get('webhook_secret'), message: { ...message, ...(event ? { event_id: event.id, kind: event.kind, change: event.change, count: event.count, at: new Date(event.started_at).toISOString() } : {}) } });
      this.errors.notify = null;
    } catch (e) { this.errors.notify = e.message; this.log('warn', 'notification failed', { reason: e.message }); throw e; }
  }
  /** What's new since this caller last asked, as one notice for a phone. Held back in quiet hours. */
  news(who) {
    const key = 'news:' + who, last = this.db.getState(key), n = this.cfg.settings.notify, none = { has_news: false };
    if (last === null) { this.db.setState(key, this.db.lastSeq()); return none; }
    if (this.quiet(n)) return none;
    const all = this.db.eventsAfter(last), fresh = all.filter(e => n[e.kind]);
    if (all.length) this.db.setState(key, all.at(-1).seq);
    if (!fresh.length) return none;
    const newest = words(fresh.at(-1));
    return { has_news: true, count: fresh.length, title: newest.title, text: fresh.length === 1 ? newest.text : `${newest.text} ${fresh.length - 1} earlier event${fresh.length > 2 ? 's' : ''} in the history.` };
  }

  // ---- UniFi Protect ----
  async pollProtect() {
    const p = this.cfg.settings.protect, pass = this.secrets.get('protect_password'), key = JSON.stringify([p.host, p.username, p.fingerprint256, pass]);
    if (key !== this.protect.key) this.protect = { client: this.io.protect({ host: p.host, username: p.username, password: pass, fingerprint256: p.fingerprint256 }), key, ok_at: null, fails: 0 };
    const now = this.now(), cursor = this.db.getState('protect:cursor');
    // Reads a minute back, because Protect adds the type to an event after it starts. At most 6 hours after an outage.
    const from = Math.max(cursor ? cursor - 60_000 : now - 30_000, now - 6 * HOUR);
    let list;
    try { list = await this.protect.client.events(from, now); }
    catch (e) { this.errors.protect = cams.why(e); this.protect.fails++; if (this.protect.fails === 1) this.log('warn', 'Protect not answering', { reason: this.errors.protect }); return false; }
    Object.assign(this.protect, { ok_at: now, fails: 0 }); this.errors.protect = null;
    const seen = Object.fromEntries(Object.entries(this.db.getState('protect:seen') ?? {}).filter(([, t]) => now - t < 7 * HOUR));
    const look = new Map();
    for (const e of list.sort((a, b) => a.start - b.start)) {
      const cam = this.cfg.cameras.find(c => c.enabled && c.protect_id && c.protect_id === e.camera), jobs = cam && this.plan.jobs[cam.id];
      if (!jobs) continue;
      for (const kind of ['person', 'package', 'vehicle'].filter(k => jobs.includes(k) && e.types.includes(k))) {
        const id = `${e.id}:${kind}`, first = !seen[id];
        if (kind === 'person') {
          if (e.end ? seen[id + ':end'] : now - e.start > 600_000) continue;
          const photo = first ? await this.protect.client.thumbnail(e.id).catch(() => null) ?? this.frames[cam.id]?.jpeg : null;
          this.person(cam, true, e.end ?? now, { at: e.start, photo, source: 'protect', confidence: e.score / 100 });
          if (e.end) seen[id + ':end'] = now;
        } else if (first) look.set(cam.id, [...(look.get(cam.id) ?? []), { kind, e }]);
        seen[id] ??= now;
      }
    }
    for (const [id, found] of look) {
      const cam = this.camera(id), fresh = found.some(x => now - x.e.start < 120_000);
      if (fresh && this.visionReady && ['looked', 'unclear'].includes(await this.tick(cam, true))) { (this.watch[id] ??= {}).again = true; continue; }
      for (const { kind, e } of found) await this.fromProtect(cam, kind, e); // no look to be had: Protect's word is enough
    }
    this.db.setState('protect:seen', seen);
    this.db.setState('protect:cursor', now);
    return true;
  }
  async fromProtect(cam, kind, e) {
    const recent = this.db.listEvents({ kind, camera: cam.id, since: e.start - 300_000, limit: 1 }).items[0];
    if (recent) return;
    const photo = await this.protect.client.thumbnail(e.id).catch(() => null) ?? this.frames[cam.id]?.jpeg;
    if (kind === 'package') { const k = `track:${cam.id}:package`; this.db.setState(k, { n: (this.db.getState(k)?.n ?? 0) + 1, maybe: null, agree: 0 }); }
    this.record({ kind, change: kind === 'package' ? 'delivered' : 'seen', waiting: kind === 'package', limited: kind === 'vehicle' && this.plan.coverage.vehicle.state === 'limited',
      source: 'protect', confidence: e.score / 100, started_at: e.start, ended_at: kind === 'package' ? null : e.end ?? e.start }, cam, photo);
  }

  // ---- running ----
  /** Starts whatever is due. Called twice a second; every job has its own time limit, so none can block another. */
  pulse() {
    const now = this.now(), once = (key, every, run) => {
      if (this.busy.has(key) || now < (this.due[key] ?? 0)) return;
      this.busy.add(key); this.due[key] = now + every;
      Promise.resolve().then(run).catch(e => this.log('error', 'job failed', { job: key, reason: e.message })).finally(() => this.busy.delete(key));
    };
    once('reload', 2000, () => { this.secrets.reload(); if ((this.db.getState('config')?.revision ?? 0) !== this.cfg.revision) this.load(); });
    for (const cam of this.cfg.cameras) if (cam.enabled) {
      const failing = this.health[cam.id]?.error; // an unplugged camera is retried every 30 s, not every few seconds
      once('camera:' + cam.id, failing ? 30_000 : this.cfg.settings.detection.interval_s * 1000, () => this.tick(cam));
    }
    if (this.protectReady) once('protect', this.cfg.settings.protect.poll_s * 1000, async () => {
      if (!await this.pollProtect()) this.due.protect = this.now() + Math.min(900_000, 15_000 * 2 ** Math.min(this.protect.fails, 6)); // repeated sign-ins would lock the account
    });
    once('visits', 15_000, () => this.closeVisits());
    once('tidy', HOUR, () => this.tidy());
  }
  closeVisits() {
    for (const cam of this.cfg.cameras) {
      const key = `track:${cam.id}:person`, s = this.db.getState(key), r = track.expire(s, this.now());
      if (r) { this.db.setEvent(s.event, { ended_at: r.state.last }); this.db.setState(key, { ...r.state, event: s.event }); }
    }
  }
  tidy() {
    const { days, max_events } = this.cfg.settings.retention;
    for (const id of this.db.prune(this.now() - days * 24 * HOUR, max_events)) rmSync(this.photoPath(id), { force: true });
  }
  removeEvent(id) { rmSync(this.photoPath(id), { force: true }); return this.db.deleteEvent(id); }
  start() { this.timer = setInterval(() => this.pulse(), 500); this.pulse(); }
  async stop() { clearInterval(this.timer); await Promise.race([Promise.allSettled([...this.pending]), new Promise(r => setTimeout(r, 3000).unref())]); }
}
