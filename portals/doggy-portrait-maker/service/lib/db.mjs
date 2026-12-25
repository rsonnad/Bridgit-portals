// One SQLite file: portraits with their step log, styles, settings, spending, access keys and the change log.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BUILT_IN, upgrade } from './config.mjs';
const sha = s => createHash('sha256').update(s).digest('hex');
const JSONS = ['steps', 'box', 'look', 'camera', 'phone'], BOOLS = ['favorite', 'report_due', 'cost_estimated'];
const COLS = ['title', 'style', 'origin', 'requested_by', 'state', 'step', 'reason', 'code', 'note', 'favorite', 'steps', 'box', 'look', 'camera', 'phone', 'phone_row', 'request_key', 'prompt', 'painter', 'model', 'cost_usd', 'cost_estimated', 'paint_try', 'report_due', 'photo_type', 'picture_type', 'photo_at', 'created_at', 'updated_at', 'finished_at'];

export class Db {
  constructor(file) {
    this.d = new DatabaseSync(file);
    this.d.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000;
      CREATE TABLE IF NOT EXISTS portraits(id TEXT PRIMARY KEY, title TEXT, style TEXT NOT NULL, origin TEXT NOT NULL, requested_by TEXT, state TEXT NOT NULL, step TEXT, reason TEXT, code TEXT, note TEXT, favorite INTEGER NOT NULL DEFAULT 0,
        steps TEXT NOT NULL DEFAULT '{}', box TEXT, look TEXT, camera TEXT, phone TEXT, phone_row TEXT UNIQUE, request_key TEXT UNIQUE, prompt TEXT, painter TEXT, model TEXT, cost_usd REAL, cost_estimated INTEGER, paint_try INTEGER NOT NULL DEFAULT 1,
        report_due INTEGER NOT NULL DEFAULT 0, photo_type TEXT, picture_type TEXT, photo_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER);
      CREATE INDEX IF NOT EXISTS portraits_time ON portraits(created_at, id);
      CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, portrait TEXT, usd REAL NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS seen_rows(phone_row TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS access(id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, used_at INTEGER);
      CREATE TABLE IF NOT EXISTS changes(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, who TEXT, what TEXT NOT NULL, detail TEXT);`);
  }
  close() { this.d.close(); }
  kv(k) { const r = this.d.prepare('SELECT v FROM kv WHERE k=?').get(k); return r && JSON.parse(r.v); }
  put(k, v) { this.d.prepare('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v)); }
  config() { const c = this.kv('config'); return { revision: c?.revision ?? 0, settings: upgrade(c?.settings) }; }
  saveConfig(c) { this.put('config', c); }
  styles() { return this.kv('styles') ?? structuredClone(BUILT_IN); }

  row(r) {
    if (!r) return null; const o = { ...r };
    for (const k of JSONS) o[k] = o[k] === null ? null : JSON.parse(o[k]);
    for (const k of BOOLS) o[k] = !!o[k];
    return o;
  }
  pack(set) { return Object.fromEntries(Object.entries(set).map(([k, v]) => { if (!COLS.includes(k)) throw new Error('column ' + k); return [k, v === undefined || v === null ? null : JSONS.includes(k) ? JSON.stringify(v) : typeof v === 'boolean' ? +v : v]; })); }
  add(set, now) {
    const id = randomUUID(), v = this.pack({ ...set, created_at: now, updated_at: now }), k = Object.keys(v);
    this.d.prepare(`INSERT INTO portraits(id,${k}) VALUES(?,${k.map(() => '?')})`).run(id, ...Object.values(v));
    return this.get(id);
  }
  set(id, set, now) {
    const v = this.pack({ ...set, updated_at: now });
    this.d.prepare(`UPDATE portraits SET ${Object.keys(v).map(k => k + '=?')} WHERE id=?`).run(...Object.values(v), id);
    return this.get(id);
  }
  get(id) { return this.row(this.d.prepare('SELECT * FROM portraits WHERE id=?').get(id)); }
  by(col, v) { if (!['phone_row', 'request_key'].includes(col)) throw new Error('column'); return this.row(this.d.prepare(`SELECT * FROM portraits WHERE ${col}=?`).get(v)); }
  remove(id) { this.d.prepare('DELETE FROM portraits WHERE id=?').run(id); }
  inState(...s) { return this.d.prepare(`SELECT * FROM portraits WHERE state IN (${s.map(() => '?')}) ORDER BY created_at, id`).all(...s).map(r => this.row(r)); }
  reportsDue() { return this.d.prepare('SELECT * FROM portraits WHERE report_due=1 ORDER BY updated_at LIMIT 20').all().map(r => this.row(r)); }
  list({ state, style, favorite, limit = 50, cursor } = {}) {
    const w = [], a = [];
    if (state) { w.push('state=?'); a.push(state); } if (style) { w.push('style=?'); a.push(style); }
    if (favorite !== undefined) { w.push('favorite=?'); a.push(+favorite); }
    if (cursor) { w.push('(created_at<? OR (created_at=? AND id<?))'); a.push(cursor.at, cursor.at, cursor.id); }
    const r = this.d.prepare(`SELECT * FROM portraits ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...a, limit + 1).map(x => this.row(x));
    const items = r.slice(0, limit), last = items.at(-1);
    return { items, next: r.length > limit ? `${last.created_at}_${last.id}` : null };
  }
  counts() { return Object.fromEntries(this.d.prepare('SELECT state, COUNT(*) n FROM portraits GROUP BY state').all().map(r => [r.state, r.n])); }
  expired(before, max) {
    const old = this.d.prepare("SELECT id FROM portraits WHERE favorite=0 AND finished_at IS NOT NULL AND report_due=0 AND created_at<?").all(before);
    const over = this.d.prepare('SELECT id FROM (SELECT id, favorite, finished_at, report_due FROM portraits ORDER BY created_at DESC LIMIT -1 OFFSET ?) WHERE favorite=0 AND finished_at IS NOT NULL AND report_due=0').all(max);
    return [...new Set([...old, ...over].map(r => r.id))];
  }

  /** Rows already taken from the phone, remembered after a portrait is deleted so it isn't painted twice. */
  seen(row) { return !!this.d.prepare('SELECT 1 FROM seen_rows WHERE phone_row=?').get(row); }
  see(row, now) { this.d.prepare('INSERT OR IGNORE INTO seen_rows(phone_row,at) VALUES(?,?)').run(row, now); }

  charge(kind, portrait, usd, now) { return Number(this.d.prepare('INSERT INTO ledger(at,kind,portrait,usd) VALUES(?,?,?,?)').run(now, kind, portrait, usd).lastInsertRowid); }
  settle(id, usd) { this.d.prepare('UPDATE ledger SET usd=? WHERE id=?').run(usd, id); }
  spent(since) { return this.d.prepare("SELECT COALESCE(SUM(usd),0) usd, COALESCE(SUM(kind='start'),0) n FROM ledger WHERE at>=?").get(since); }

  addAccess(name, role, now) {
    const key = 'dpm_' + randomBytes(24).toString('base64url'), id = randomBytes(6).toString('hex');
    this.d.prepare('INSERT INTO access(id,name,role,hash,created_at) VALUES(?,?,?,?,?)').run(id, name, role, sha(key), now);
    return { id, name, role, key };
  }
  access() { return this.d.prepare('SELECT id,name,role,created_at,used_at FROM access ORDER BY created_at').all().map(r => ({ ...r })); }
  removeAccess(id) { return this.d.prepare('DELETE FROM access WHERE id=?').run(id).changes > 0; }
  findAccess(key, now) {
    const r = this.d.prepare('SELECT id,name,role,used_at FROM access WHERE hash=?').get(sha(key));
    if (r && now - (r.used_at ?? 0) > 60_000) this.d.prepare('UPDATE access SET used_at=? WHERE id=?').run(now, r.id);
    return r && { id: r.id, name: r.name, role: r.role };
  }
  log(who, what, detail, now) {
    this.d.prepare('INSERT INTO changes(at,who,what,detail) VALUES(?,?,?,?)').run(now, who, what, detail === undefined ? null : JSON.stringify(detail));
    this.d.prepare('DELETE FROM changes WHERE id <= (SELECT MAX(id) FROM changes) - 2000').run();
  }
  changes(limit) { return this.d.prepare('SELECT * FROM changes ORDER BY id DESC LIMIT ?').all(limit).map(r => ({ ...r, detail: r.detail && JSON.parse(r.detail) })); }
}
