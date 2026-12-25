// SQLite store: events, tracker state, settings, access keys and the change log. State survives restarts, so a
// reboot doesn't announce the same parcel twice.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const MIGRATIONS = [`
  CREATE TABLE events (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, kind TEXT NOT NULL, change TEXT NOT NULL, camera_id TEXT NOT NULL, camera_name TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL, confidence REAL, started_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
    ended_at INTEGER, waiting INTEGER NOT NULL DEFAULT 0, greeted INTEGER NOT NULL DEFAULT 0, notified TEXT, photo INTEGER NOT NULL DEFAULT 0, note TEXT, limited INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX events_time ON events (started_at DESC, id DESC);
  CREATE INDEX events_waiting ON events (waiting) WHERE waiting = 1;
  CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE access (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_used_at INTEGER);
  CREATE TABLE changes (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);`];

const COLUMNS = ['kind', 'change', 'camera_id', 'camera_name', 'count', 'source', 'confidence', 'started_at', 'last_seen_at', 'ended_at', 'waiting', 'greeted', 'notified', 'photo', 'note', 'limited'];
const FLAGS = ['waiting', 'greeted', 'photo', 'limited'];
const out = r => r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, FLAGS.includes(k) ? !!v : v]));
const val = v => typeof v === 'boolean' ? Number(v) : v ?? null;
const sha = s => createHash('sha256').update(s).digest('hex');

export function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000;');
  const from = db.prepare('PRAGMA user_version').get().user_version;
  if (from > MIGRATIONS.length) throw new Error(`The database is from a newer version (${from}). Install that version again.`);
  for (let v = from; v < MIGRATIONS.length; v++) { db.exec('BEGIN'); db.exec(MIGRATIONS[v]); db.exec(`PRAGMA user_version = ${v + 1}`); db.exec('COMMIT'); }

  const q = {}; // prepared once
  const sql = s => (q[s] ??= db.prepare(s));
  const get = id => out(sql('SELECT * FROM events WHERE id = ?').get(id));
  return {
    close: () => db.close(),
    getState: k => { const r = sql('SELECT value FROM state WHERE key = ?').get(k); return r ? JSON.parse(r.value) : null; },
    setState: (k, v) => { sql('INSERT INTO state VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v)); },
    dropState: prefix => { sql('DELETE FROM state WHERE substr(key, 1, ?) = ?').run(prefix.length, prefix); },

    addEvent(e) {
      const id = randomUUID();
      // A counter that never goes back, even when the newest event is deleted: "what's new" depends on it.
      const seq = Number(sql("INSERT INTO state VALUES ('seq', '1') ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value").get().value);
      sql(`INSERT INTO events (id, seq, ${COLUMNS.join(', ')}) VALUES (?, ?${', ?'.repeat(COLUMNS.length)})`)
        .run(id, seq, ...COLUMNS.map(c => val(e[c] ?? ({ count: 1, waiting: 0, greeted: 0, photo: 0, limited: 0, last_seen_at: e.started_at })[c])));
      return get(id);
    },
    setEvent(id, set) {
      const keys = Object.keys(set).filter(k => COLUMNS.includes(k));
      if (keys.length) sql(`UPDATE events SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`).run(...keys.map(k => val(set[k])), id);
      return get(id);
    },
    getEvent: get,
    eventsAfter: seq => sql('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT 200').all(seq).map(out),
    lastSeq: () => sql('SELECT coalesce(max(seq), 0) n FROM events').get().n,
    latest: kind => out(sql('SELECT * FROM events WHERE kind = ? ORDER BY started_at DESC LIMIT 1').get(kind)),
    deleteEvent: id => sql('DELETE FROM events WHERE id = ?').run(id).changes > 0,
    listEvents({ kind, camera, waiting, since, until, cursor, limit = 50 } = {}) {
      const w = [], a = [];
      if (kind) { w.push('kind = ?'); a.push(kind); }
      if (camera) { w.push('camera_id = ?'); a.push(camera); }
      if (waiting !== undefined) { w.push('waiting = ?'); a.push(Number(waiting)); }
      if (since) { w.push('started_at >= ?'); a.push(since); }
      if (until) { w.push('started_at < ?'); a.push(until); }
      if (cursor) { w.push('(started_at < ? OR (started_at = ? AND id < ?))'); a.push(cursor.at, cursor.at, cursor.id); }
      const rows = sql(`SELECT * FROM events ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY started_at DESC, id DESC LIMIT ?`).all(...a, limit + 1).map(out);
      const more = rows.length > limit, items = rows.slice(0, limit), l = items.at(-1);
      return { items, next: more ? `${l.started_at}_${l.id}` : null };
    },
    waitingPackages: () => sql("SELECT * FROM events WHERE kind = 'package' AND waiting = 1 ORDER BY started_at").all().map(out),
    openEvent: (kind, camera) => out(sql('SELECT * FROM events WHERE kind = ? AND camera_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1').get(kind, camera)),
    /** Finished events past the limits, removed oldest first. A parcel still waiting is never removed. Returns their ids. */
    prune(before, max) {
      const old = sql('SELECT id FROM events WHERE waiting = 0 AND started_at < ?').all(before);
      const extra = sql('SELECT id FROM events WHERE waiting = 0 ORDER BY started_at DESC, id DESC LIMIT -1 OFFSET ?').all(max);
      const ids = [...new Set([...old, ...extra].map(r => r.id))];
      for (const id of ids) sql('DELETE FROM events WHERE id = ?').run(id);
      return ids;
    },

    addAccess(name, role, now) {
      const token = 'fdm_' + randomBytes(24).toString('base64url'), id = randomUUID();
      sql('INSERT INTO access VALUES (?, ?, ?, ?, ?, NULL)').run(id, name, role, sha(token), now);
      return { id, name, role, token };
    },
    /** The key a caller sent, looked up by hash: the key itself is never stored. */
    findAccess(token, now) {
      const r = sql('SELECT id, name, role, last_used_at FROM access WHERE hash = ?').get(sha(token));
      if (r && now - (r.last_used_at ?? 0) > 60000) sql('UPDATE access SET last_used_at = ? WHERE id = ?').run(now, r.id);
      return r ? { id: r.id, name: r.name, role: r.role } : null;
    },
    listAccess: () => sql('SELECT id, name, role, created_at, last_used_at FROM access ORDER BY created_at').all().map(r => ({ ...r })),
    removeAccess(id) { sql('DELETE FROM state WHERE key = ?').run('news:' + id); return sql('DELETE FROM access WHERE id = ?').run(id).changes > 0; },

    logChange: (at, actor, action, detail) => { sql('INSERT INTO changes (at, actor, action, detail) VALUES (?, ?, ?, ?)').run(at, actor, action, JSON.stringify(detail)); sql('DELETE FROM changes WHERE id <= (SELECT max(id) - 2000 FROM changes)').run(); },
    listChanges: limit => sql('SELECT * FROM changes ORDER BY id DESC LIMIT ?').all(limit).map(r => ({ ...r, detail: JSON.parse(r.detail) }))
  };
}
