// Host adapter for the board page and the agent API: the Bridgit account's record journal, /v1/records.
//   GET  /scopes                      the boards this account owns or was invited to, with its role
//   POST /scopes                      the owner starts a board (or adds columns); never sent for an invited account
//   GET  /{scope}/changes?after=      everything after the last change read, with who and when
//   POST /{scope}/changes             up to 200 inserts from this origin, numbered without gaps
//   POST|GET|DELETE /{scope}/files    video and audio, up to 30 MB each
//   GET|PUT|DELETE /{scope}/members   the owner's list of invited people
// A change stays in `store` until it is read back from the journal, and is sent again with the same id and number, so
// a lost reply never adds anything twice. A change the journal refuses for good moves to "held", with the reason.
// cfg: {base, instance, tables, store: {get, set}, fetch, headers, node, lock}
var RecordsHost = (function () {
  'use strict';
  var APPLET = 'shared-board', BATCH = 200;
  var NETWORK = 'Couldn’t reach Bridgit. Check your connection.';
  // refusals about the whole copy, not one change
  var ALL = { read_only: 'You can view this board but not change it.', scope_deleting: 'The owner is deleting this board.', grant_changed: 'Your access to this board changed before it could be sent.', other_board: 'It was written for a different board.' };
  // refusals that will pass: the change stays waiting
  var LATER = { erasure_pending: 1, link_changed: 1, signed_out: 1, reservation_expired: 1 };
  var HELD = { row_too_large: 'It is too long to save.', file_unavailable: 'Its file is no longer stored. Add the file again.', parent_held: 'It belongs to something that couldn’t be saved.' };

  function err(code, message, refused, extra) { var e = new Error(message); e.code = code; e.refused = !!refused; return Object.assign(e, extra || {}); }

  function create(cfg, uuid) {
    var KEY = 'bridgit.shared-board.' + (cfg.instance || 'default');
    var scope = null, role = null, grant = null, cursor = 0, seen = {}, resetNext = false, boards = [];
    var base = (cfg.base || '') + '/v1/records', doFetch = cfg.fetch || function (u, i) { return fetch(u, i); };

    function load() {
      var s = null;
      try { s = JSON.parse(cfg.store.get(KEY) || 'null'); } catch (e) { s = null; }
      return s && s.origin ? s : { origin: uuid(), generation: 1, last: 0, outbox: [], held: [] };
    }
    function save(s) {
      try { cfg.store.set(KEY, JSON.stringify(s)); }
      catch (e) { throw err('storage_unavailable', 'This device couldn’t keep the change. Free some space or allow storage for this page.', true); }
    }
    function lock(fn) { return cfg.lock ? cfg.lock(KEY, fn) : fn(); }

    async function call(method, path, body, headers, raw) {
      var init = { method: method, credentials: 'include', headers: Object.assign({}, cfg.headers || {}, headers || {}) }, r;
      if (body !== undefined && !headers) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); } else if (body !== undefined) init.body = body;
      try { r = await doFetch(base + path, init); } catch (e) { throw err('offline', NETWORK); }
      if (raw && r.ok) return r;
      var j = await r.json().catch(function () { return null; });
      if (r.ok && j) return j;
      if (r.status === 401) throw err('signed_out', 'Sign in to Bridgit to use this board.');
      var code = j && (j.error || j.code);
      if (!code) throw err(r.status === 404 ? 'route_missing' : 'offline', r.status === 404 ? 'This address doesn’t offer shared boards yet.' : NETWORK, r.status === 404, { status: r.status });
      throw err(code, ALL[code] || j.message || code, false, { status: r.status, body: j });
    }
    function tables() {
      return cfg.tables.map(function (t) {
        var c = {}; Object.keys(t.columns).forEach(function (k) { c[k] = t.columns[k].type; });
        return { id: t.id, mode: 'insert_only', columns: c };
      });
    }
    function ended() { return err('access_ended', 'This board was deleted or is no longer shared with you.', true); }
    function use(s) {
      if (scope !== s.scope_id) { cursor = 0; resetNext = true; }
      scope = s.scope_id; role = s.role || 'owner'; grant = s.grant_rev || 1;
      var st = load(), dirty = false;
      st.outbox.forEach(function (it) { if (!it.scope) { it.scope = scope; it.grant = grant; dirty = true; } });
      if (dirty) save(st);
    }
    // The chosen or already open board, else the one this account owns, else one it was invited to. When access to an
    // open board ends this stops instead of opening another one, so nothing is ever added to the wrong board.
    async function find() {
      var list = (await call('GET', '/scopes')).scopes.filter(function (s) { return s.applet === APPLET && (s.instance || 'default') === (cfg.instance || 'default') && s.state === 'active'; });
      boards = list.map(function (s) { return { scope_id: s.scope_id, role: s.role }; });
      var want = scope || cfg.scope || load().scope, pick = list.filter(function (s) { return s.scope_id === want; })[0];
      if (want && !pick) throw ended();
      pick = pick || list.filter(function (s) { return s.role === 'owner'; })[0] || list[0];
      if (!pick) { throw err('no_board', 'This account has no shared board yet.', true); }
      use(pick);
      if (role === 'owner' && missing(pick.tables)) use(await call('POST', '/scopes', { applet: APPLET, instance: cfg.instance || 'default', tables: union(pick.tables) }));
    }
    // a newer edition may already have added columns: a later call may add, never remove
    function union(have) {
      return tables().map(function (t) { var h = (have || []).filter(function (x) { return x.id === t.id; })[0]; return h ? { id: t.id, mode: h.mode, columns: Object.assign({}, h.columns, t.columns) } : t; });
    }
    function missing(have) {
      return tables().some(function (t) { var h = (have || []).filter(function (x) { return x.id === t.id; })[0]; return !h || Object.keys(t.columns).some(function (c) { return !(c in h.columns); }); });
    }
    async function ensure() { if (!scope) await find(); }

    async function pull() {
      await ensure();
      var rows = [], reset = resetNext, j;
      do {
        try { j = await call('GET', '/' + scope + '/changes?after=' + cursor + '&limit=500'); }
        catch (e) { throw e.status === 404 ? ended() : e; }
        j.changes.forEach(function (c) {
          cursor = Math.max(cursor, c.seq);
          if (c.op !== 'insert') return;
          seen[c.op_id] = 1;
          rows.push(Object.assign({}, c.values, { table: c.table, uid: c.row_id, author: c.author, at: new Date(c.created_at).toISOString(), seq: c.seq }));
        });
      } while (j.next != null);
      resetNext = false;
      settle();
      return { rows: rows, reset: reset };
    }

    // Forget what has been read back, also when its reply was lost or it was thought refused
    function settle() {
      var s = load(), n = s.outbox.length + s.held.length, open = function (it) { return !seen[it.op_id]; };
      s.outbox.forEach(function (it) { if (!open(it) && it.n) s.last = Math.max(s.last, it.n); });
      s.outbox = s.outbox.filter(open); s.held = s.held.filter(open);
      if (s.outbox.length + s.held.length !== n) save(s);
    }
    function keep(table, uid, values) {
      var s = load(), op = uuid();
      s.outbox.push({ op_id: op, table: table, uid: uid, values: values, at: new Date().toISOString(), scope: scope, grant: grant });
      save(s);
      return op;
    }
    // Move changes to held, with everything that depends on them, and number the rest again when they are sent
    function hold(s, pick, reason) {
      var gone = {}, parents = {}, grew = true;
      s.outbox.forEach(function (it) { if (pick(it) && !it.stored) gone[it.op_id] = reason; });
      while (grew) {
        grew = false;
        s.outbox.forEach(function (it) { if (gone[it.op_id] && it.table !== 'board_changes') parents[it.uid] = 1; });
        s.outbox.forEach(function (it) { if (!gone[it.op_id] && !it.stored && (parents[it.values.note_uid] || parents[it.values.target_uid])) { gone[it.op_id] = 'parent_held'; grew = true; } });
      }
      s.held = s.held.concat(s.outbox.filter(function (it) { return gone[it.op_id]; }).map(function (it) { return Object.assign({}, it, { reason: gone[it.op_id], n: undefined }); }));
      s.outbox = s.outbox.filter(function (it) { return !gone[it.op_id]; });
      renumber(s);
    }
    function renumber(s) { s.outbox.forEach(function (it) { if (!it.stored) delete it.n; }); save(s); }
    function push() { return lock(flush); }
    async function flush() {
      if (!load().outbox.length) return;
      await ensure();
      var alone = false, renumbered = 0;
      for (var guard = 0; guard < 1000; guard++) {
        var s = load();
        if (s.outbox.some(function (it) { return it.scope !== scope && !it.stored; })) { hold(s, function (it) { return it.scope !== scope; }, 'other_board'); s = load(); }
        var todo = s.outbox.filter(function (it) { return !it.stored; });
        if (!todo.length) return;
        var g = todo[0].grant, batch = [];
        for (var i = 0; i < todo.length && batch.length < (alone ? 1 : BATCH) && todo[i].grant === g; i++) batch.push(todo[i]);
        // numbers are stored before the first send, so a resend after a lost reply is exactly the same change
        batch.forEach(function (it, k) { if (it.n == null) it.n = (k ? batch[k - 1].n : s.last) + 1; });
        save(s);
        try {
          await call('POST', '/' + scope + '/changes', { origin: s.origin, generation: s.generation, grant_rev: g, changes: batch.map(function (it) { return { op_id: it.op_id, origin_seq: it.n, table: it.table, row_id: it.uid, op: 'insert', values: it.values }; }) });
          var ids = {}; batch.forEach(function (it) { ids[it.op_id] = 1; });
          var done = load(); done.last = Math.max(done.last, batch[batch.length - 1].n); done.outbox.forEach(function (it) { if (ids[it.op_id]) it.stored = 1; }); save(done);
          alone = false;
        } catch (e) {
          if (!e.status || e.status >= 500 || e.status === 429 || LATER[e.code]) throw e;
          var now = load();
          if (e.code === 'origin_gap' && e.body && e.body.expected && renumbered++ < 3) { now.last = e.body.expected - 1; renumber(now); continue; }
          if ((e.code === 'origin_taken' || e.code === 'generation_retired') && renumbered++ < 3) { now.origin = uuid(); now.generation = 1; now.last = 0; renumber(now); continue; }
          if (e.code === 'grant_changed') { hold(now, function (it) { return it.grant === g; }, 'grant_changed'); if (e.body && e.body.grant_rev) grant = e.body.grant_rev; await find(); continue; }
          if (ALL[e.code]) { hold(now, function () { return true; }, e.code); if (e.code === 'read_only') role = 'viewer'; return; }
          if (e.status === 404) throw ended();
          // nothing of a refused batch is stored: send one at a time to find the change it is about
          renumber(now);
          if (batch.length > 1 && !alone) { alone = true; continue; }
          hold(load(), function (it) { return it.op_id === batch[0].op_id; }, e.code || 'refused');
        }
      }
    }
    function choose(id) { var s = load(); s.scope = id; save(s); scope = role = null; }
    function reason(h) { return ALL[h.reason] || HELD[h.reason] || 'Bridgit refused it (' + h.reason + ').'; }

    async function upload(file, progress) {
      await ensure();
      var id = uuid(), h = { 'content-type': file.media_type, 'x-file-id': id }, body = file.blob || file.bytes;
      if (typeof XMLHttpRequest === 'undefined' || cfg.fetch) return call('POST', '/' + scope + '/files', body, h);
      return new Promise(function (ok, no) {
        var x = new XMLHttpRequest();
        x.open('POST', base + '/' + scope + '/files'); x.withCredentials = true;
        Object.keys(h).forEach(function (k) { x.setRequestHeader(k, h[k]); });
        x.upload.onprogress = function (e) { if (e.lengthComputable) progress(e.loaded / e.total); };
        x.onerror = function () { no(err('offline', NETWORK)); };
        x.onload = function () {
          var j = null; try { j = JSON.parse(x.responseText); } catch (e) { j = null; }
          if (x.status >= 200 && x.status < 300 && j) return ok(j);
          no(err((j && j.error) || (x.status === 404 ? 'route_missing' : 'upload_failed'), x.status === 404 ? 'Files can’t be added from this page yet.' : (j && j.message) || 'The upload didn’t finish. Try again.', true));
        };
        x.send(body);
      });
    }

    return {
      node: cfg.node || 'web',
      find: find, pull: pull, keep: keep, push: push, upload: upload,
      create: async function () { use(await call('POST', '/scopes', { applet: APPLET, instance: cfg.instance || 'default', tables: tables() })); boards = [{ scope_id: scope, role: role }]; },
      status: function (op) {
        var s = load(), h = s.held.filter(function (x) { return x.op_id === op; })[0];
        if (h) return { held: h.reason, message: 'Not saved. ' + reason(h) };
        return { waiting: !seen[op] };
      },
      waiting: function () { return load().outbox; },
      held: function () { return load().held.map(function (h) { return Object.assign({ message: reason(h) }, h); }); },
      discardHeld: function () { var s = load(); s.held = []; save(s); },
      info: function () { return { role: role, scope: scope, boards: boards }; },
      choose: choose,
      // {file id: {file_id, bytes, content_type, mine}}, or null when files can't be reached from here
      files: async function () {
        var out = {}, after = '', j;
        do {
          try { j = await call('GET', '/' + scope + '/files?limit=500' + (after ? '&after=' + after : '')); }
          catch (e) { if (e.status === 404) return null; throw e; }
          j.files.forEach(function (f) { out[f.file_id] = f; }); after = j.next;
        } while (after);
        return out;
      },
      fileUrl: function (id) { return base + '/' + scope + '/files/' + id; },
      readFile: async function (id) { var r = await call('GET', '/' + scope + '/files/' + id, undefined, null, true); return { media_type: r.headers.get('content-type'), bytes: new Uint8Array(await r.arrayBuffer()) }; },
      deleteFile: function (id) { return call('DELETE', '/' + scope + '/files/' + id); },
      members: async function () { await ensure(); return (await call('GET', '/' + scope + '/members')).members; },
      setMember: async function (email, r) { await ensure(); return call('PUT', '/' + scope + '/members', { email: email, role: r }); },
      removeMember: async function (email) { await ensure(); return call('DELETE', '/' + scope + '/members?email=' + encodeURIComponent(email)); },
      deleteBoard: async function () { await ensure(); var r = await call('DELETE', '/scopes/' + scope); choose(null); return r; }
    };
  }
  return { create: create };
})();
if (typeof module !== 'undefined') module.exports = RecordsHost;
