// Shared Board data layer: the same code on the board page and in the agent API.
// Every table is append-only, because that is what the Bridgit account's record journal stores today:
//   board_notes     a note as first added
//   board_media     a video or audio file added to a note
//   board_changes   everything after that: edit, move, remove, restore, and "configure" for the board's settings
// The board is what you get by folding the changes over the notes, so its history is always complete.
// A change carries rev (1 + the highest rev its writer had seen for that target) and base (the change its writer
// had seen last), so every device folds in the same order and can tell when two people changed the same thing.
// The host adapter moves rows; it must offer find, pull, keep, push, status, waiting, held, info (see host-records.js).
var Board = (function (Settings, Flows, Topology) {
  'use strict';
  var TABLES = ['board_notes', 'board_media', 'board_changes'];
  var LIMIT = { title: 200, body: 2000, row_bytes: 4096 };
  var COLORS = ['yellow', 'blue', 'green', 'pink'];
  var FIELDS = ['title', 'body', 'color'];

  function uuid() {
    var c = (typeof crypto !== 'undefined') && crypto;
    if (c && c.randomUUID) return c.randomUUID();
    var b = new Uint8Array(16);
    c.getRandomValues(b);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  // refused: trying again unchanged can't help, so the change is not kept waiting
  function refuse(code, message, extra) { return Object.assign(new Error(message), { code: code, refused: true }, extra || {}); }
  function bytes(v) { return new TextEncoder().encode(JSON.stringify(v)).length; }
  function text(v) { return v == null ? '' : String(v); }
  function byRev(a, b) {
    return (a.rev || 0) - (b.rev || 0) || text(a.created_at).localeCompare(text(b.created_at)) || text(a.uid).localeCompare(text(b.uid));
  }

  // rows {table: [{uid, ...columns, author, at, seq, waiting}]} -> {notes, removed, loose, board, history, byUid, lastOf}
  function fold(rows) {
    var byUid = {}, media = {}, groups = {}, lastOf = {}, history = [];
    (rows.board_notes || []).forEach(function (n) {
      byUid[n.uid] = { uid: n.uid, title: text(n.title), body: text(n.body), color: COLORS.indexOf(n.color) >= 0 ? n.color : null,
        position: typeof n.position === 'number' ? n.position : 1e9, created_at: n.at || n.created_at, author: n.author || null,
        changed_at: null, changed_by: null, waiting: !!n.waiting, removed: null, conflicts: {}, versions: [], media: [], last: '', rev: 0 };
      byUid[n.uid].versions.push({ uid: n.uid, at: n.at || n.created_at, author: n.author || null, title: text(n.title), body: text(n.body), color: byUid[n.uid].color });
      history.push({ uid: n.uid, op: 'add', target: 'note', target_uid: n.uid, title: text(n.title), detail: text(n.body), at: n.at || n.created_at, seq: n.seq, author: n.author || null, waiting: !!n.waiting });
    });
    (rows.board_media || []).forEach(function (m) {
      media[m.uid] = { uid: m.uid, note_uid: m.note_uid || null, name: text(m.name) || 'File', file: text(m.file).replace(/^file:/, ''), media_type: m.media_type || null,
        size_bytes: m.size_bytes == null ? null : m.size_bytes, created_at: m.at || m.created_at, author: m.author || null, waiting: !!m.waiting, removed: null };
      history.push({ uid: m.uid, op: 'attach', target: 'media', target_uid: m.uid, note_uid: m.note_uid || null, title: text(m.name), detail: '', at: m.at || m.created_at, seq: m.seq, author: m.author || null, waiting: !!m.waiting });
    });
    (rows.board_changes || []).forEach(function (c) {
      var key = c.target + ':' + text(c.target_uid);
      (groups[key] = groups[key] || []).push(c);
      history.push({ uid: c.uid, op: c.op, target: c.target, target_uid: c.target_uid || null, title: text(c.title), set: c.set || {}, at: c.at || c.created_at, seq: c.seq, author: c.author || null, waiting: !!c.waiting });
    });
    var board = {};
    Object.keys(groups).forEach(function (key) {
      var list = groups[key].sort(byRev), at = {}, top = list[list.length - 1];
      list.forEach(function (c, i) { at[c.uid] = i; });
      lastOf[key] = { uid: top.uid, rev: top.rev || list.length };
      var target = list[0].target, note = target === 'note' ? byUid[list[0].target_uid] : null, file = target === 'media' ? media[list[0].target_uid] : null;
      list.forEach(function (c, i) {
        var set = c.set || {};
        if (target === 'board') { Object.keys(set).forEach(function (k) { board[k] = set[k]; }); return; }
        if (file) { if (c.op === 'remove') file.removed = { at: c.at || c.created_at, author: c.author || null }; return; }
        if (!note) return; // its note has not arrived yet
        if (c.op === 'remove') note.removed = { at: c.at || c.created_at, author: c.author || null };
        if (c.op === 'restore') note.removed = null;
        if (c.op === 'move' && typeof set.position === 'number') note.position = set.position;
        if (c.op === 'edit') {
          var seen = c.base && at[c.base] != null ? at[c.base] : -1, unseen = list.slice(seen + 1, i);
          FIELDS.forEach(function (f) {
            if (!Object.prototype.hasOwnProperty.call(set, f)) return;
            var other = unseen.filter(function (d) { return d.op === 'edit' && d.set && Object.prototype.hasOwnProperty.call(d.set, f) && text(d.set[f]) !== text(set[f]); }).pop();
            if (other) note.conflicts[f] = { shown: { value: set[f], author: c.author || null }, other: { value: other.set[f], author: other.author || null } };
            else delete note.conflicts[f];
            note[f] = f === 'color' ? (COLORS.indexOf(set[f]) >= 0 ? set[f] : null) : text(set[f]);
          });
          note.changed_at = c.at || c.created_at; note.changed_by = c.author || null;
          note.versions.push({ uid: c.uid, at: c.at || c.created_at, author: c.author || null, title: note.title, body: note.body, color: note.color });
        }
        if (c.waiting) note.waiting = true;
      });
      if (note) { note.last = top.uid; note.rev = lastOf[key].rev; }
    });
    var loose = [];
    Object.keys(media).forEach(function (id) {
      var m = media[id]; if (m.removed) return;
      if (m.note_uid && byUid[m.note_uid]) byUid[m.note_uid].media.push(m); else loose.push(m);
    });
    var order = function (a, b) { return a.position - b.position || text(a.created_at).localeCompare(text(b.created_at)) || a.uid.localeCompare(b.uid); };
    var all = Object.keys(byUid).map(function (k) { byUid[k].media.sort(function (a, b) { return text(a.created_at).localeCompare(text(b.created_at)); }); return byUid[k]; });
    history.sort(function (a, b) { return (b.seq == null ? Infinity : b.seq) - (a.seq == null ? Infinity : a.seq) || text(b.at).localeCompare(text(a.at)); });
    return { notes: all.filter(function (n) { return !n.removed; }).sort(order), removed: all.filter(function (n) { return n.removed; }), loose: loose,
      board: board, history: history, byUid: byUid, media: media, lastOf: lastOf };
  }

  // Which of the fields in `set` someone else changed since `base`
  function clash(rows, uid, base, set) {
    var list = (rows.board_changes || []).filter(function (c) { return c.target === 'note' && c.target_uid === uid; }).sort(byRev), from = -1;
    list.forEach(function (c, i) { if (c.uid === base) from = i; });
    var out = {};
    list.slice(from + 1).forEach(function (c) {
      if (c.op === 'edit') FIELDS.forEach(function (f) { if (c.set && f in c.set && f in set && text(c.set[f]) !== text(set[f])) out[f] = 1; });
    });
    return Object.keys(out);
  }

  function create(host, o) {
    o = o || {};
    var rows = { board_notes: {}, board_media: {}, board_changes: {} }, state = fold({}), loaded = false, files = null, loadError = null, lastRead = null;
    var runner = Flows.runner({ now: o.now });
    var settings = Settings.resolve(null);

    function plain() {
      var out = {};
      TABLES.forEach(function (t) {
        var have = rows[t];
        out[t] = Object.keys(have).map(function (k) { return have[k]; });
        host.waiting().forEach(function (w) { if (w.table === t && !have[w.uid]) out[t].push(Object.assign({}, w.values, { uid: w.uid, at: w.at, author: null, waiting: true })); });
      });
      return out;
    }
    function refold() {
      state = fold(plain());
      if (files) Object.keys(state.media).forEach(function (k) { var m = state.media[k]; m.gone = !m.waiting && !files[m.file]; if (files[m.file]) { m.size_bytes = files[m.file].bytes; m.media_type = files[m.file].content_type; m.mine = files[m.file].mine; } });
      settings = Settings.resolve(state.board);
      return state;
    }
    async function read() {
      var got = await host.pull();
      if (got.reset) TABLES.forEach(function (t) { rows[t] = {}; });
      got.rows.forEach(function (r) { if (rows[r.table]) rows[r.table][r.uid] = r; });
      loaded = true; loadError = null; lastRead = Date.now();
      refold();
    }
    function value(k) { return Settings.values(settings)[k]; }
    function mayWrite() { if (host.info().role === 'viewer') throw refuse('read_only', 'You can view this board but not change it.'); }
    function change(target, uid, op, set, title) {
      var last = state.lastOf[target + ':' + text(uid)];
      var v = { uid: uuid(), target: target, op: op, title: text(title).slice(0, LIMIT.title), set: set || {}, base: last ? last.uid : '', rev: last ? last.rev + 1 : 1, created_at: new Date().toISOString() };
      if (uid) v.target_uid = uid;
      return { table: 'board_changes', uid: v.uid, values: v };
    }
    function fits(row) {
      if (bytes(row.values) > LIMIT.row_bytes) throw refuse('row_too_large', 'This note is too long. Shorten it, or split it into two notes.');
      return row;
    }
    function noteOf(uid) { var n = state.byUid[uid]; if (!n) throw refuse('not_found', 'That note isn’t on the board.'); return n; }
    function cleanSet(set) {
      var out = {};
      Object.keys(set).forEach(function (f) {
        if (FIELDS.indexOf(f) < 0) throw refuse('invalid_field', 'A note has a title, a body and a colour.');
        if (f === 'color') { if (set.color != null && COLORS.indexOf(set.color) < 0) throw refuse('invalid_color', 'Colour must be one of ' + COLORS.join(', ') + '.'); out.color = set.color || ''; return; }
        out[f] = text(set[f]);
        if (out[f].length > LIMIT[f]) throw refuse('too_long', (f === 'title' ? 'A title' : 'A note') + ' is at most ' + LIMIT[f] + ' characters.');
      });
      return out;
    }

    // The steps every saved change shares. `made` is filled by make() once the newest version has been read.
    function saving(ctx, make) {
      return {
        keep: async function () { ctx.made = make().map(fits); ctx.ops = ctx.made.map(function (r) { return host.keep(r.table, r.uid, r.values); }); refold(); },
        send: async function () { await host.push(); },
        read_back: async function () {
          await read();
          ctx.ops.forEach(function (op, i) {
            var s = host.status(op);
            if (s.held) throw refuse(s.held, s.message);
            if (s.waiting || !rows[ctx.made[i].table][ctx.made[i].uid]) throw new Error('It wasn’t there when read back.');
          });
        }
      };
    }
    function result(run, uid) {
      refold();
      if (run.state === 'done') return { state: 'saved', uid: uid, message: run.partial ? 'Saved, but ' + run.partial : 'Saved.', run: run };
      var e = run.error;
      if (run.state === 'waiting') return { state: 'waiting', uid: uid, code: e.code || null, message: 'Not confirmed yet. It is kept on this device until it is. ' + e.message, run: run };
      return { state: 'stopped', uid: uid, code: e.code || null, message: e.message, error: e, run: run };
    }
    async function save(trigger, check, make, uid) {
      var ctx = {}, h = saving(ctx, make);
      h.check_input = async function () { mayWrite(); if (check.input) check.input(); };
      h.check_latest = async function () {
        try { await read(); } catch (e) { if (e.refused) throw e; return { skip: 'Couldn’t read the newest version: ' + e.message }; }
        if (check.latest) check.latest();
      };
      return result(await runner.run('save_change', trigger, h, ctx), uid);
    }

    var api = {
      get state() { return state; }, get settings() { return settings; }, get loaded() { return loaded; }, get loadError() { return loadError; }, get lastRead() { return lastRead; },
      value: value, runs: runner.runs, host: host,
      open: async function (trigger) {
        var run = await runner.run('open_board', trigger || 'opened', {
          find_board: function () { return host.find(); },
          read_new: read,
          send_waiting: async function () { if (!host.waiting().length) return { skip: 'Nothing is waiting' }; await host.push(); await read(); },
          read_files: async function () { files = await host.files(); refold(); if (!files) return { skip: 'Files can’t be read from here' }; }
        });
        if (run.state === 'stopped') loadError = run.error;
        refold();
        return run;
      },
      turnOn: async function () {
        var run = await runner.run('turn_on', 'started by the owner', { create_copy: function () { return host.create(); }, read_new: read });
        if (run.state === 'done') loadError = null;
        return result(run);
      },
      addNote: function (n, trigger) {
        var uid = uuid(), v;
        return save(trigger || 'note added', { input: function () {
          v = cleanSet({ title: text(n.title).trim(), body: text(n.body).trim(), color: n.color || value('default_color') });
          if (!v.title && !v.body) throw refuse('empty', 'Write a title or a note first.');
        } }, function () {
          var top = state.notes.reduce(function (m, x) { return x.position < 1e9 ? Math.max(m, x.position) : m; }, 0);
          return [{ table: 'board_notes', uid: uid, values: { uid: uid, title: v.title, body: v.body, color: v.color, position: typeof n.position === 'number' ? n.position : top + 1, created_at: new Date().toISOString() } }];
        }, uid);
      },
      // base: the note's `last` when the person started editing. A clash stops the save, so nobody's text is lost.
      editNote: function (uid, set, opt, trigger) {
        opt = opt || {}; var clean;
        return save(trigger || 'note changed', {
          input: function () { noteOf(uid); clean = cleanSet(set); if (!Object.keys(clean).length) throw refuse('empty', 'Nothing was changed.'); },
          latest: function () {
            var n = noteOf(uid);
            if (n.removed) throw refuse('removed', 'Someone removed this note. Restore it from History to change it.');
            var both = opt.base === undefined || opt.force ? [] : clash(plain(), uid, opt.base, clean);
            if (both.length) throw refuse('revision_conflict', 'Someone else changed this note while you were editing.', { fields: both, theirs: { title: n.title, body: n.body, color: n.color, author: n.changed_by }, latest: n.last });
          }
        }, function () { return [change('note', uid, 'edit', clean, clean.title != null ? clean.title : noteOf(uid).title)]; }, uid);
      },
      moveNote: function (uid, by, trigger) {
        return save(trigger || 'note moved', { input: function () { noteOf(uid); if (by !== -1 && by !== 1) throw refuse('invalid_move', 'Move up (-1) or down (1).'); } }, function () {
          var list = state.notes, i = list.indexOf(state.byUid[uid]), j = i + by;
          if (i < 0 || j < 0 || j >= list.length) throw refuse('invalid_move', by < 0 ? 'It is already first.' : 'It is already last.');
          var near = list[j].position, far = list[j + by] ? list[j + by].position : near + by, mid = (near + far) / 2, before = by < 0 ? mid < near : mid > near;
          if (before && near < 1e9 && (list[j + by] ? mid !== far : true)) return [change('note', uid, 'move', { position: mid }, list[i].title)];
          // two notes share a place: number the whole list again
          var next = list.slice(); next.splice(j, 0, next.splice(i, 1)[0]);
          return next.map(function (n, k) { return n.position === k + 1 ? null : change('note', n.uid, 'move', { position: k + 1 }, n.title); }).filter(Boolean);
        }, uid);
      },
      removeNote: function (uid, trigger) {
        return save(trigger || 'note removed', { input: function () { noteOf(uid); } }, function () { return [change('note', uid, 'remove', null, noteOf(uid).title)]; }, uid);
      },
      restoreNote: function (uid, trigger) {
        return save(trigger || 'note restored', { input: function () { if (!noteOf(uid).removed) throw refuse('not_removed', 'That note is on the board already.'); } }, function () { return [change('note', uid, 'restore', null, noteOf(uid).title)]; }, uid);
      },
      // {key: value}; null goes back to the default
      configure: function (set, trigger) {
        return save(trigger || 'settings changed', { input: function () {
          if (!set || !Object.keys(set).length) throw refuse('empty', 'Nothing was changed.');
          Object.keys(set).forEach(function (k) {
            var why = set[k] === null && Settings.LIST.some(function (s) { return s.key === k; }) ? null : Settings.problem(k, set[k]);
            if (why) throw refuse('invalid_setting', why);
          });
        } }, function () { return [change('board', null, 'configure', set, 'Settings')]; });
      },
      attach: async function (noteUid, file, progress, trigger) {
        var ctx = {}, h = saving(ctx, function () {
          var uid = ctx.uid = uuid(), v = { uid: uid, name: text(file.name).slice(0, LIMIT.title) || 'File', file: 'file:' + ctx.stored.file_id, media_type: ctx.stored.content_type, size_bytes: ctx.stored.bytes, created_at: new Date().toISOString() };
          if (noteUid) v.note_uid = noteUid;
          return [{ table: 'board_media', uid: uid, values: v }];
        });
        h.check_file = async function () {
          mayWrite();
          if (noteUid) noteOf(noteUid);
          var max = value('max_file_mb');
          if (!value('attachments')) throw refuse('attachments_off', 'Video and audio are switched off in Setup.');
          if (!file || !file.size) throw refuse('empty_file', 'That file is empty.');
          if (!/^(video|audio)\//.test(text(file.media_type))) throw refuse('invalid_media_type', 'Only video and audio files can be added.');
          if (file.size > max * 1048576) throw refuse('file_too_large', 'That file is ' + (file.size / 1048576).toFixed(1) + ' MB. The limit is ' + max + ' MB.');
        };
        h.upload = async function () { ctx.stored = await host.upload(file, progress || function () {}); if (files) files[ctx.stored.file_id] = Object.assign({ mine: true }, ctx.stored); };
        return result(await runner.run('attach_file', trigger || 'file chosen', h, ctx), ctx.uid);
      },
      detach: async function (mediaUid, trigger) {
        var ctx = {}, m = state.media[mediaUid], h = saving(ctx, function () { mayWrite(); if (!m) throw refuse('not_found', 'That file isn’t on the board.'); return [change('media', mediaUid, 'remove', null, m.name)]; });
        h.delete_bytes = async function () {
          if (files && !files[m.file]) return { skip: 'The file was already gone' };
          try { await host.deleteFile(m.file); } catch (e) { throw new Error('the file is still stored: ' + e.message); }
          if (files) delete files[m.file];
        };
        return result(await runner.run('remove_file', trigger || 'file removed', h, ctx), mediaUid);
      },
      // Everything about the board in one reply: what the Setup tab draws and what the agent API returns.
      describe: function () {
        var i = host.info();
        return { applet: 'shared-board', name: value('board_name'), here: host.node,
          status: { state: loadError ? 'unavailable' : loaded ? 'ready' : 'loading', error: loadError ? { code: loadError.code || null, message: loadError.message } : null,
            role: i.role, scope: i.scope, boards: i.boards, last_read_at: lastRead, waiting: host.waiting().length, held: host.held().length, files_available: !!files },
          counts: { notes: state.notes.length, removed_notes: state.removed.length, files: Object.keys(state.media).filter(function (k) { return !state.media[k].removed; }).length,
            changes: state.history.length, stored_bytes: files ? Object.keys(files).reduce(function (s, k) { return s + files[k].bytes; }, 0) : null },
          settings: settings, orchestration: Flows.LIST, runs: runner.runs(), topology: { nodes: Topology.NODES, links: Topology.LINKS } };
      }
    };
    return api;
  }

  return { TABLES: TABLES, LIMIT: LIMIT, COLORS: COLORS, uuid: uuid, fold: fold, refuse: refuse, create: create };
})(typeof Settings !== 'undefined' ? Settings : require('./settings.js'), typeof Flows !== 'undefined' ? Flows : require('./flows.js'), typeof Topology !== 'undefined' ? Topology : require('./topology.js'));
if (typeof module !== 'undefined') module.exports = Board;
