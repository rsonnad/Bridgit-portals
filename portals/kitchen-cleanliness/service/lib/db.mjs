// SQLite store: checks, notices, settings, access keys and the change log. All state survives a restart.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const MIGRATIONS = [`
  CREATE TABLE checks (id TEXT PRIMARY KEY, at INTEGER NOT NULL, until INTEGER NOT NULL, day TEXT NOT NULL, verdict TEXT NOT NULL, areas TEXT NOT NULL, items TEXT NOT NULL,
    readings INTEGER NOT NULL DEFAULT 1, reason TEXT NOT NULL, photo INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX checks_time ON checks (at DESC, id DESC);
  CREATE INDEX checks_day ON checks (day, verdict);
  CREATE TABLE notices (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, check_id TEXT, sent TEXT);
  CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE access (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_used_at INTEGER);
  CREATE TABLE changes (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);`];
const row = r => r && { ...r, areas: JSON.parse(r.areas), items: JSON.parse(r.items), photo: !!r.photo };
const sha = s => createHash('sha256').update(s).digest('hex');

/** [durable] false skips waiting for the disk: for tests only. */
export function openDb(path, durable = true) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = ${durable ? 'FULL' : 'OFF'}; PRAGMA busy_timeout = 3000;`);
  const from = db.prepare('PRAGMA user_version').get().user_version;
  if (from > MIGRATIONS.length) throw new Error(`The database is from a newer version (${from}). Install that version again.`);
  for (let v = from; v < MIGRATIONS.length; v++) { db.exec('BEGIN'); db.exec(MIGRATIONS[v]); db.exec(`PRAGMA user_version = ${v + 1}`); db.exec('COMMIT'); }
  const q = {}, sql = s => (q[s] ??= db.prepare(s));
  const get = id => row(sql('SELECT * FROM checks WHERE id = ?').get(id));
  return {
    close: () => db.close(),
    getState: k => { const r = sql('SELECT value FROM state WHERE key = ?').get(k); return r ? JSON.parse(r.value) : null; },
    setState: (k, v) => { sql('INSERT INTO state VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v)); },

    addCheck(c) {
      const id = randomUUID();
      sql('INSERT INTO checks (id, at, until, day, verdict, areas, items, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, c.at, c.at, c.day, c.verdict, JSON.stringify(c.areas), JSON.stringify(c.items), c.reason);
      return get(id);
    },
    /** The same picture again: the last check still holds. */
    extendCheck(id, at, n = 1) { sql('UPDATE checks SET until = ?, readings = readings + ? WHERE id = ?').run(at, n, id); return get(id); },
    setPhoto(id, on) { sql('UPDATE checks SET photo = ? WHERE id = ?').run(Number(on), id); },
    getCheck: get,
    lastCheck: (judged = false) => row(sql(`SELECT * FROM checks ${judged ? "WHERE verdict IN ('clean', 'messy', 'dirty')" : ''} ORDER BY at DESC, id DESC LIMIT 1`).get()),
    deleteCheck: id => sql('DELETE FROM checks WHERE id = ?').run(id).changes > 0,
    listChecks({ verdicts, since, until, cursor, limit = 50 } = {}) {
      const w = [], a = [];
      if (verdicts) { w.push(`verdict IN (${verdicts.map(() => '?').join(', ')})`); a.push(...verdicts); }
      if (since !== undefined) { w.push('until >= ?'); a.push(since); }
      if (until !== undefined) { w.push('at < ?'); a.push(until); }
      if (cursor) { w.push('(at < ? OR (at = ? AND id < ?))'); a.push(cursor.at, cursor.at, cursor.id); }
      const rows = sql(`SELECT * FROM checks ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY at DESC, id DESC LIMIT ?`).all(...a, limit + 1).map(row);
      const items = rows.slice(0, limit), l = items.at(-1);
      return { items, next: rows.length > limit ? `${l.at}_${l.id}` : null };
    },
    /** Readings per verdict per local day, from [day] on. */
    tally: day => sql('SELECT day, verdict, sum(readings) n FROM checks WHERE day >= ? GROUP BY day, verdict').all(day),
    /** Ids whose photo is due to go, and ids removed altogether. */
    prune(before, photoBefore) {
      const gone = sql('SELECT id FROM checks WHERE until < ?').all(before).map(r => r.id), photos = sql('SELECT id FROM checks WHERE photo = 1 AND at < ?').all(photoBefore).map(r => r.id);
      sql('DELETE FROM checks WHERE until < ?').run(before); sql('UPDATE checks SET photo = 0 WHERE photo = 1 AND at < ?').run(photoBefore); sql('DELETE FROM notices WHERE at < ?').run(before);
      return [...new Set([...gone, ...photos])];
    },
    photoIds: () => new Set(sql('SELECT id FROM checks WHERE photo = 1').all().map(r => r.id)),

    addNotice(n) { const seq = Number(sql('INSERT INTO notices (at, kind, title, text, check_id) VALUES (?, ?, ?, ?, ?)').run(n.at, n.kind, n.title, n.text, n.check_id ?? null).lastInsertRowid); return { seq, ...n }; },
    noticeSent: (seq, sent) => { sql('UPDATE notices SET sent = ? WHERE seq = ?').run(sent, seq); },
    noticesAfter: seq => sql('SELECT * FROM notices WHERE seq > ? ORDER BY seq').all(seq).map(r => ({ ...r })),
    lastNotice: () => { const r = sql('SELECT * FROM notices ORDER BY seq DESC LIMIT 1').get(); return r ? { ...r } : null; },
    // The counter never goes back, even when old notices are removed.
    lastNoticeSeq: () => sql("SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name = 'notices'), 0) n").get().n,

    addAccess(name, role, now) { const token = 'kcm_' + randomBytes(24).toString('base64url'), id = randomUUID(); sql('INSERT INTO access VALUES (?, ?, ?, ?, ?, NULL)').run(id, name, role, sha(token), now); return { id, name, role, token }; },
    /** Looked up by hash: the key itself is never stored. */
    findAccess(token, now) {
      const r = sql('SELECT id, name, role, last_used_at FROM access WHERE hash = ?').get(sha(token));
      if (r && now - (r.last_used_at ?? 0) > 60_000) sql('UPDATE access SET last_used_at = ? WHERE id = ?').run(now, r.id);
      return r ? { id: r.id, name: r.name, role: r.role } : null;
    },
    listAccess: () => sql('SELECT id, name, role, created_at, last_used_at FROM access ORDER BY created_at').all().map(r => ({ ...r })),
    removeAccess(id) { sql('DELETE FROM state WHERE key = ?').run('news:' + id); return sql('DELETE FROM access WHERE id = ?').run(id).changes > 0; },
    logChange(at, actor, action, detail) { sql('INSERT INTO changes (at, actor, action, detail) VALUES (?, ?, ?, ?)').run(at, actor, action, JSON.stringify(detail)); sql('DELETE FROM changes WHERE id <= (SELECT max(id) - 2000 FROM changes)').run(); },
    listChanges: limit => sql('SELECT * FROM changes ORDER BY id DESC LIMIT ?').all(limit).map(r => ({ ...r, detail: JSON.parse(r.detail) }))
  };
}
