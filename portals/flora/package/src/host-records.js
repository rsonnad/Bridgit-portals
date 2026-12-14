// Host adapter — web, backed by the Bridgit cloud record journal
// (bridgit-cloud docs/architecture/54-cloud-record-journal.md): Feedback's D1,
// scoped to the owner's account and this applet instance, reached with the
// bridgit.cc session. Insert-only changes keyed by UUID, from a browser origin
// with contiguous sequence numbers; unsent changes wait in a localStorage outbox
// and are resent with the same op_id (the server reports them as duplicates).
// A save counts as saved only after the row is read back from the cloud.
// Tables match the phone (3 tables): a move is a care-log row "moved".
// A change the server refuses for good is moved to "held" (with its reason),
// together with the other rows of the same save, so it never blocks the rest.
var Host = (function () {
  'use strict';
  var CFG = window.FLORA_RECORDS || {};
  var BASE = (CFG.base || '') + '/v1/records';
  var INSTANCE = CFG.instance || 'default';
  var TABLES = (typeof FLORA_TABLES !== 'undefined') ? FLORA_TABLES : [];
  var PHOTO_BASE = (typeof FLORA_PHOTO_BASE !== 'undefined') ? FLORA_PHOTO_BASE : 'img/';
  var KEY = 'flora.records.' + INSTANCE;
  var CHOICE_KEY = 'flora.records.scope.' + INSTANCE;
  var ROW_BYTES = 4096, BATCH = 200;
  var cloud = { ok: null, err: null, error: null, scope: CFG.scope || null, role: null, scopes: [], seqs: {}, loaded: false };
  var photoIds = {}; // group + data URL -> photo_id: one upload per picture within one save
  var VIEW_ONLY = 'You can view Plant Care but not add to it.';
  var NOT_INVITED = 'This account hasn’t been invited to this Plant Care. Ask the owner to add your email address.';
  var OFFLINE = 'Saved on this device. It will upload when you’re back online.';
  // refusals that will not change on a resend
  var PERMANENT = { row_too_large: 1, invalid_values: 1, invalid_change: 1, unknown_table: 1, invalid_table: 1, row_exists: 1, op_conflict: 1,
    quota_exceeded: 1, invalid_photo: 1, digest_mismatch: 1, read_only: 1, scope_deleting: 1, schema_conflict: 1 };
  // refusals that are about the moment, not the change: keep it queued
  var TRANSIENT = { erasure_pending: 1, link_changed: 1, origin_gap: 1, origin_taken: 1, grant_changed: 1, photo_unavailable: 1, photo_storage_unavailable: 1 };
  // refusals that apply to every change in this copy
  var EVERYTHING = { read_only: 1, scope_deleting: 1 };

  function store() {
    try { var s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && s.origin) return s; } catch (e) { /* fall through */ }
    return { origin: uuid(), generation: 1, next_seq: 1, outbox: [] };
  }
  function save(s) { localStorage.setItem(KEY, JSON.stringify(s)); }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }
  function byOp(list, id) { for (var i = 0; i < list.length; i++) if (list[i].op_id === id) return list[i]; return null; }
  function groupOf(it) { return it.group || it.op_id; }
  function plural(n, one, many) { return n + ' ' + (n > 1 ? many : one); }
  // what the person can do about a sync failure, in plain words
  function remedy(e) {
    if (e && e.status === 401) return 'Sign in to continue.';
    if (e && e.code === 'not_invited') return NOT_INVITED;
    return 'Couldn’t reach Bridgit. Your changes are kept on this device.';
  }
  function waiting(n) { return n ? ' ' + n + (n > 1 ? ' changes are' : ' change is') + ' waiting on this device.' : ''; }
  function heldSentence(reason, n) {
    var v = n > 1;
    if (reason === 'grant_changed') return plural(n, 'note', 'notes') + ' stayed on this device because your access to Plant Care changed before ' + (v ? 'they' : 'it') + ' could be sent.';
    if (reason === 'quota_exceeded') return plural(n, 'photo', 'photos') + ' couldn’t upload because photo storage for this account is full.';
    if (reason === 'row_too_large') return plural(n, 'note is', 'notes are') + ' too long to upload.';
    if (reason === 'read_only') return plural(n, 'note', 'notes') + (v ? ' weren’t' : ' wasn’t') + ' sent because you can only view this Plant Care.';
    if (reason === 'other_copy') return plural(n, 'change was', 'changes were') + ' written for a different cloud copy and ' + (v ? 'weren’t' : 'wasn’t') + ' sent.';
    if (reason === 'scope_deleting') return plural(n, 'note', 'notes') + (v ? ' weren’t' : ' wasn’t') + ' sent because the owner is deleting this cloud copy.';
    return plural(n, 'change', 'changes') + ' couldn’t be uploaded.';
  }
  // Held changes by reason; a change held only because it belongs to the same save is not counted on its own
  function heldText(list) {
    var by = {}, order = [], total = 0;
    list.forEach(function (h) {
      var r = h.reason || 'grant_changed';
      if (!(r in by)) { by[r] = 0; order.push(r); }
      if (!h.follower) by[r]++;
    });
    var parts = order.map(function (r) { var n = by[r] || 1; total += n; return heldSentence(r, n); });
    return parts.join(' ') + ' You can discard ' + (total > 1 ? 'them.' : 'it.');
  }
  async function api(method, path, body, headers) {
    var init = { method: method, credentials: 'include', headers: headers || {} };
    if (body !== undefined && !(body instanceof Blob)) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    else if (body) init.body = body;
    var r = await fetch(BASE + path, init);
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) {
      var e = new Error(j.message || j.error || ('HTTP ' + r.status));
      e.status = r.status; e.code = j.code || j.error; e.body = j; throw e;
    }
    return j;
  }
  function tableDefs() {
    return TABLES.map(function (t) {
      var cols = {}; for (var k in t.columns) cols[k] = t.columns[k].type;
      return { id: t.id, mode: 'insert_only', columns: cols };
    });
  }
  // Which cloud copy: the one this account owns; else the only one shared with it; else the one chosen here.
  // Only the owner's setup link starts a new copy, and only when no copy is shared with this account.
  async function findScope() {
    var list = await api('GET', '/scopes');
    var mine = (list.scopes || list.items || []).filter(function (s) { return s.applet === 'flora' && (s.instance || 'default') === INSTANCE; });
    cloud.scopes = mine.map(function (s) { return { scope_id: s.scope_id, role: s.role || 'owner' }; });
    var chosen = null;
    try { chosen = localStorage.getItem(CHOICE_KEY); } catch (e) { chosen = null; }
    var pick = (chosen && mine.find(function (s) { return s.scope_id === chosen; })) || mine.find(function (s) { return (s.role || 'owner') === 'owner'; }) || mine[0] || null;
    var created = false;
    if (!pick) {
      if (!CFG.setup) { var ni = new Error('not invited'); ni.code = 'not_invited'; throw ni; }
      pick = await api('POST', '/scopes', { applet: 'flora', instance: INSTANCE, tables: tableDefs() });
      pick = pick.scope || pick; pick.role = 'owner'; created = true;
      cloud.scopes = [{ scope_id: pick.scope_id, role: 'owner' }];
    }
    var role = pick.role || 'owner';
    // the owner re-sends the tables on each load: idempotent, and it adds new columns.
    // Never as a member: the server would answer with a new private copy for this account.
    // Any failure is ignored (the stored schema may be newer than this page); rows it refuses are held like any refusal.
    if (role === 'owner' && !created) {
      try { await api('POST', '/scopes', { applet: 'flora', instance: INSTANCE, tables: tableDefs() }); } catch (e) { /* ignored */ }
    }
    cloud.scope = pick.scope_id; cloud.role = role;
    var st = store(); cloud.grant_rev = pick.grant_rev || 1;
    // changes queued before any copy was known belong to the first copy opened
    st.outbox.forEach(function (it) { if (!it.scope_id) it.scope_id = cloud.scope; });
    // outbox notes written before this load keep the grant they were written under; only new notes get this one
    st.outbox.forEach(function (it) { if (!it.grant_rev) it.grant_rev = st.grant_rev || cloud.grant_rev; });
    st.grant_rev = cloud.grant_rev; save(st);
    return cloud.scope;
  }
  var scoping = null;
  function ensureScope() {
    if (cloud.scope) return Promise.resolve(cloud.scope);
    if (!scoping) scoping = findScope().then(function (id) { scoping = null; return id; }, function (e) { scoping = null; throw e; });
    return scoping;
  }
  // phone and cloud shape: a move is a care-log row
  function moveToLog(m) {
    return { id: m.id, flora_id: m.flora_id, action: 'moved', note: m.note || null, problem_flag: false, photo_url: null,
      details: { from_space_id: m.from_space_id || null, to_space_id: m.to_space_id || null }, created_by: m.moved_by || null, created_at: m.moved_at };
  }
  function logToMove(r) {
    var d = r.details || {};
    return { id: r.id, flora_id: r.flora_id, from_space_id: d.from_space_id || null, to_space_id: d.to_space_id || null, moved_by: r.created_by || null, note: r.note || null, moved_at: r.created_at };
  }
  function columnsOf(table) { var t = TABLES.find(function (x) { return x.id === table; }); return t ? Object.keys(t.columns) : null; }
  function values(table, row) {
    var cols = columnsOf(table), o = {};
    for (var k in row) if (k !== 'id' && row[k] != null && (!cols || cols.indexOf(k) >= 0)) o[k] = row[k];
    if (cols && cols.indexOf('uid') >= 0) o.uid = row.id;
    return o;
  }
  function fromCloud(r) {
    var v = r.values || (typeof r.values_json === 'string' ? JSON.parse(r.values_json) : {}) || {};
    var o = {}; for (var k in v) if (k !== 'uid') o[k] = v[k]; o.id = r.row_id || v.uid; return o;
  }
  async function listRows(table) {
    var out = [], after = 0;
    for (;;) {
      var j = await api('GET', '/' + cloud.scope + '/rows?table=' + encodeURIComponent(table) + '&after=' + after + '&limit=500');
      (j.rows || j.items || []).forEach(function (r) { if (!r.deleted) out.push(fromCloud(r)); });
      if (j.next == null) break;
      after = j.next;
    }
    return out;
  }
  function dataUrlBlob(u) {
    var m = /^data:([^;]+);base64,(.*)$/.exec(u), bin = atob(m[2]), a = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return new Blob([a], { type: m[1] });
  }
  function bytes(v) { return unescape(encodeURIComponent(JSON.stringify(v))).length; }
  function permanent(e) {
    if (!e || !e.status) return false; // network
    if (e.code && PERMANENT[e.code]) return true;
    if (e.code && TRANSIENT[e.code]) return false;
    return e.status === 400 || e.status === 413;
  }

  // Move outbox changes to held: the ones `pick` chooses, every other row of the same save, and any
  // row about a plant whose own row is held. The rest is renumbered from the first held sequence.
  // Rows of a save or plant that is already held follow it (pick nothing to apply only that).
  function hold(pick, reason) {
    var s = store(), out = s.outbox, held = {}, groups = {}, plants = {}, grew = true;
    function mark(it, why) {
      groups[groupOf(it)] = groups[groupOf(it)] || why;
      if (it.table === 'flora') plants[it.row_id] = plants[it.row_id] || why;
    }
    (s.held || []).forEach(function (h) { mark(h, h.reason || 'grant_changed'); });
    out.forEach(function (it) { if (pick(it)) held[it.op_id] = { reason: reason }; });
    while (grew) {
      grew = false;
      out.forEach(function (it) { if (held[it.op_id]) mark(it, held[it.op_id].reason); });
      out.forEach(function (it) {
        if (held[it.op_id]) return;
        var why = groups[groupOf(it)] || (it.values && it.values.flora_id && plants[it.values.flora_id]);
        if (why) { held[it.op_id] = { reason: why, follower: true }; grew = true; }
      });
    }
    var moved = out.filter(function (it) { return held[it.op_id]; }), keep = out.filter(function (it) { return !held[it.op_id]; });
    if (!moved.length) return 0;
    renumber(s, moved, keep);
    moved.forEach(function (it) { var h = held[it.op_id]; it.reason = h.reason; if (h.follower) it.follower = true; else delete it.follower; });
    s.held = (s.held || []).concat(moved); s.outbox = keep; save(s);
    return moved.length;
  }
  // the rest of the outbox numbered on from the first change taken out of it
  function renumber(s, removed, keep) {
    var first = Math.min.apply(null, removed.map(function (it) { return it.origin_seq; })), k = first;
    keep.forEach(function (it) { if (it.origin_seq >= first) it.origin_seq = k++; });
    s.next_seq = k;
  }
  // the server already has these rows (an earlier reply was lost): count them as sent
  function drop(ids) {
    var s = store(), gone = {}; ids.forEach(function (id) { gone[id] = 1; });
    var removed = s.outbox.filter(function (it) { return gone[it.op_id]; }), keep = s.outbox.filter(function (it) { return !gone[it.op_id]; });
    if (!removed.length) return 0;
    renumber(s, removed, keep); s.outbox = keep; save(s);
    return removed.length;
  }
  function holdAll(code) {
    if (code === 'read_only') cloud.role = 'viewer';
    hold(function () { return true; }, code);
  }
  // Upload the photos of these changes before their rows; null when done, 'again' after holding one, 'stop' when nothing can go
  async function uploadPhotos(ids) {
    for (var i = 0; i < ids.length; i++) {
      var it = byOp(store().outbox, ids[i]);
      if (!it || !it.photo_data || it.photo_sent) continue;
      try {
        await api('POST', '/' + cloud.scope + '/photos', dataUrlBlob(it.photo_data), { 'Content-Type': 'image/jpeg', 'X-Photo-Id': it.photo_id });
      } catch (e) {
        if (e.code && EVERYTHING[e.code]) { holdAll(e.code); return 'stop'; }
        if (permanent(e)) { var bad = it.op_id; hold(function (x) { return x.op_id === bad; }, e.code || 'refused'); return 'again'; }
        throw e;
      }
      // the bytes stay until the row is accepted, in case the server asks for the photo again
      var s = store(), x = byOp(s.outbox, ids[i]);
      if (x) { x.photo_sent = true; x.values.photo_url = 'photo:' + x.photo_id; save(s); }
    }
    return null;
  }
  // the server lost a photo before its row arrived: upload it once more
  function reupload(ids) {
    var s = store(), n = 0;
    s.outbox.forEach(function (it) {
      if (ids.indexOf(it.op_id) >= 0 && it.photo_data && it.photo_sent && !it.photo_retried) { it.photo_sent = false; it.photo_retried = true; n++; }
    });
    if (n) save(s);
    return n;
  }
  async function push(ids, rev) {
    var s = store(), items = ids.map(function (id) { return byOp(s.outbox, id); }).filter(Boolean);
    var res = await api('POST', '/' + cloud.scope + '/changes', { origin: s.origin, generation: s.generation, grant_rev: rev, changes: items.map(function (it) {
      return { op_id: it.op_id, origin_seq: it.origin_seq, table: it.table, row_id: it.row_id, op: 'insert', values: it.values };
    }) });
    (res.accepted || []).concat(res.duplicates || []).forEach(function (a) { if (a && a.op_id && a.seq) cloud.seqs[a.op_id] = a.seq; });
    var done = {}; ids.forEach(function (id) { done[id] = 1; });
    var after = store(); after.outbox = after.outbox.filter(function (it) { return !done[it.op_id]; }); save(after);
    return res;
  }
  // A refused batch stored nothing. Resend it one save at a time (rows of one save stay together) to find the one the server refuses.
  async function isolate(ids, rev) {
    var s = store(), runs = [], last = null;
    ids.forEach(function (id) {
      var it = byOp(s.outbox, id); if (!it) return;
      if (last !== groupOf(it)) { runs.push([]); last = groupOf(it); }
      runs[runs.length - 1].push(id);
    });
    for (var r = 0; r < runs.length; r++) {
      var run = runs[r].filter(function (id) { return byOp(store().outbox, id); });
      if (!run.length) continue;
      try { await push(run, rev); }
      catch (e) {
        if (e.code && EVERYTHING[e.code]) { holdAll(e.code); return 'stop'; }
        if (e.code === 'photo_unavailable' && reupload(run)) return 'again';
        if (e.code === 'row_exists' || e.code === 'op_conflict') {
          // maybe stored already under an earlier number or origin: look before holding
          var have = {}, tables = {}, there = [];
          run.forEach(function (id) { var it = byOp(store().outbox, id); if (it) tables[it.table] = 1; });
          for (var t in tables) (await listRows(t)).forEach(function (row) { have[t + '\n' + row.id] = 1; });
          run.forEach(function (id) { var it = byOp(store().outbox, id); if (it && have[it.table + '\n' + it.row_id]) there.push(id); });
          if (there.length) { drop(there); return 'again'; }
        }
        if (e.code === 'photo_unavailable' || permanent(e)) {
          var code = e.code || 'refused';
          // a note over the size limit is the culprit itself; the rest of its save follows it
          var big = code === 'row_too_large' ? run.filter(function (id) { var it = byOp(store().outbox, id); return it && bytes(it.values) > ROW_BYTES; }) : [];
          var culprits = {}; (big.length ? big : run).forEach(function (id) { culprits[id] = 1; });
          hold(function (it) { return culprits[it.op_id]; }, code);
          return 'again';
        }
        if (TRANSIENT[e.code] && e.code !== 'erasure_pending' && e.code !== 'link_changed') return 'again'; // the main loop handles it
        throw e;
      }
    }
    return 'again';
  }
  async function flushOnce() {
    if (!store().outbox.length) return 0;
    await ensureScope();
    var gaps = 0, retakes = 0;
    for (var guard = 0; guard < 500; guard++) {
      var s0 = store(), stamped = false;
      s0.outbox.forEach(function (it) { if (!it.scope_id) { it.scope_id = cloud.scope; stamped = true; } });
      if (stamped) save(s0);
      // a change written for another cloud copy is never sent to this one
      hold(function (it) { return it.scope_id !== cloud.scope; }, 'other_copy');
      hold(function () { return false; }, null);
      var s = store();
      if (!s.outbox.length) return 0;
      // a change keeps the access grant it was written under; one batch carries one grant
      s.outbox.forEach(function (it) { if (!it.grant_rev) it.grant_rev = s.grant_rev || cloud.grant_rev; });
      save(s);
      var rev = s.outbox[0].grant_rev, ids = [];
      for (var g = 0; g < s.outbox.length && ids.length < BATCH && s.outbox[g].grant_rev === rev; g++) ids.push(s.outbox[g].op_id);
      var up = await uploadPhotos(ids);
      if (up === 'stop') return 0;
      if (up === 'again') continue;
      try {
        await push(ids, rev);
      } catch (e) {
        // access changed since these were written (removed, downgraded or re-invited): never resend them on our own
        if (e.code === 'grant_changed') {
          if (e.body && e.body.grant_rev) cloud.grant_rev = e.body.grant_rev;
          hold(function (it) { return it.grant_rev === rev; }, 'grant_changed');
          continue;
        }
        // our numbering is behind or ahead of the server's: renumber the unsent changes from what it expects
        if (e.code === 'origin_gap' && e.body && e.body.expected && gaps++ < 3) {
          var s2 = store(), n = e.body.expected; s2.outbox.forEach(function (it) { it.origin_seq = n++; }); s2.next_seq = n; save(s2);
          continue;
        }
        // another account already writes under this browser's origin (shared phone): start a fresh one
        if (e.code === 'origin_taken' && retakes++ < 1) {
          var s3 = store(), k = 1; s3.origin = uuid(); s3.generation = 1; s3.outbox.forEach(function (it) { it.origin_seq = k++; }); s3.next_seq = k; save(s3);
          continue;
        }
        if (e.code && EVERYTHING[e.code]) { holdAll(e.code); return 0; }
        if (e.code === 'photo_unavailable' && reupload(ids)) continue;
        if (e.code !== 'photo_unavailable' && !permanent(e)) throw e;
        if ((await isolate(ids, rev)) === 'stop') return 0;
      }
    }
    return store().outbox.length;
  }
  // one flush at a time: a retry and a save must not renumber the same outbox at once
  var chain = Promise.resolve();
  function flush() {
    var p = chain.then(flushOnce, flushOnce);
    chain = p.then(function () {}, function () {});
    return p;
  }
  async function readBack(item) {
    var seq = cloud.seqs[item.op_id];
    if (seq) {
      var j = await api('GET', '/' + cloud.scope + '/rows?table=' + encodeURIComponent(item.table) + '&after=' + (seq - 1) + '&limit=1');
      return (j.rows || j.items || []).some(function (r) { return !r.deleted && fromCloud(r).id === item.row_id; });
    }
    var rows = await listRows(item.table);
    return rows.some(function (r) { return r.id === item.row_id; });
  }
  return {
    kind: 'records',
    who: function () { return (window.FLORA_AUTH && window.FLORA_AUTH.name) || null; },
    async load() {
      var rows = { flora: [], flora_photos: [], flora_care_log: [], flora_location_history: [] };
      try {
        await ensureScope();
        for (var i = 0; i < TABLES.length; i++) rows[TABLES[i].id] = await listRows(TABLES[i].id);
        cloud.loaded = true; cloud.ok = true; cloud.err = null; cloud.error = null;
      } catch (e) { cloud.ok = false; cloud.err = e; cloud.error = e.message; }
      var seen = {}; for (var t in rows) rows[t].forEach(function (r) { seen[r.id] = 1; });
      var outbox = store().outbox, pics = {};
      outbox.forEach(function (it) { if (it.photo_data) pics[it.photo_id] = it.photo_data; });
      outbox.forEach(function (it) {
        if (seen[it.row_id]) return;
        var r = { id: it.row_id }; for (var k in it.values) if (k !== 'uid') r[k] = it.values[k];
        if (it.photo_id && pics[it.photo_id]) r.photo_url = pics[it.photo_id];
        rows[it.table].push(r);
      });
      rows.flora_location_history = rows.flora_care_log.filter(function (r) { return r.action === 'moved'; }).map(logToMove);
      rows.flora_care_log = rows.flora_care_log.filter(function (r) { return r.action !== 'moved'; });
      if (cloud.ok) { try { await flush(); } catch (e) { cloud.ok = false; cloud.err = e; cloud.error = e.message; } }
      return { rows: rows };
    },
    async insert(rec) {
      if (cloud.role === 'viewer') return { state: 'failed', message: VIEW_ONLY };
      var group = rec.group || null;
      if (rec.table === 'flora_location_history') rec = { table: 'flora_care_log', row: moveToLog(rec.row) };
      var s = store();
      var item = { op_id: uuid(), origin_seq: s.next_seq++, table: rec.table, row_id: rec.row.id, values: values(rec.table, rec.row), grant_rev: cloud.grant_rev || s.grant_rev || null };
      if (cloud.scope) item.scope_id = cloud.scope;
      if (group) item.group = group;
      var url = item.values.photo_url;
      if (url && /^data:/.test(url)) {
        var pk = group ? group + '\n' + url : null;
        if (pk && photoIds[pk]) { item.photo_id = photoIds[pk]; item.values.photo_url = 'photo:' + item.photo_id; }
        else { item.photo_data = url; item.photo_id = uuid(); delete item.values.photo_url; if (pk) photoIds[pk] = item.photo_id; }
      }
      s.outbox.push(item);
      try { save(s); } catch (e) { return { state: 'failed', message: 'Couldn’t save on this device. Check that your browser allows storage and that there is free space.' }; }
      try {
        await flush();
        var held = byOp(store().held || [], item.op_id);
        if (held) return { state: 'failed', message: heldSentence(held.reason, 1) + ' You can discard it.' };
        if (!(await readBack(item))) throw new Error('not found on read-back');
        cloud.ok = true; cloud.err = null; cloud.error = null;
        return { state: 'saved', message: 'Saved.' };
      } catch (e) {
        cloud.ok = false; cloud.error = e.message; cloud.err = e;
        var queued = !!byOp(store().outbox, item.op_id);
        if (queued) return { state: 'device', message: e.status === 401 ? 'Saved on this device. Sign in to continue.' : e.code === 'not_invited' ? 'Saved on this device. ' + NOT_INVITED : OFFLINE };
        var tail = (e.status === 401 || e.code === 'not_invited') ? ' ' + remedy(e) : '';
        return { state: 'device', message: 'We couldn’t check that this was saved. Reload before adding it again.' + tail };
      }
    },
    // send what is waiting (back online, page shown again); resolves when done, never rejects
    retry: function () {
      return flush().then(function () {
        if (cloud.loaded) { cloud.ok = true; cloud.err = null; cloud.error = null; }
      }, function (e) { cloud.ok = false; cloud.err = e; cloud.error = e.message; });
    },
    statusLine: function () {
      var s = store(), n = s.outbox.length, held = s.held || [];
      var ht = held.length ? heldText(held) : '';
      if (cloud.role === 'viewer' && cloud.ok) return { ok: !held.length, text: VIEW_ONLY + (ht ? ' ' + ht : '') };
      if (ht) return { ok: false, text: ht };
      if (cloud.ok && !n) return { ok: true, text: 'Up to date.' };
      if (cloud.ok) return { ok: false, text: n + ' change' + (n > 1 ? 's' : '') + ' waiting to upload.' };
      if (cloud.ok === null) return { ok: false, text: 'Connecting…' };
      return { ok: false, text: remedy(cloud.err) + waiting(n) };
    },
    role: function () { return cloud.role || null; },
    needsSignIn: function () { return !!(cloud.err && cloud.err.status === 401); },
    signInUrl: function () { return '/login/?next=' + encodeURIComponent('/p/plantcare' + (CFG.setup ? '?setup' : '')); },
    scopes: function () { return cloud.scopes.map(function (x) { return { scope_id: x.scope_id, role: x.role }; }); },
    scope: function () { return cloud.scope; },
    // remember which cloud copy to open here; the page reloads to open it
    chooseScope: function (id) {
      if (!cloud.scopes.some(function (x) { return x.scope_id === id; })) return { ok: false };
      if (id !== cloud.scope && store().outbox.length) return { ok: false, message: 'Wait until your changes have uploaded, then switch.' };
      try { localStorage.setItem(CHOICE_KEY, id); } catch (e) { return { ok: false }; }
      return { ok: true };
    },
    pending: function () { return store().outbox.length; },
    held: function () { return (store().held || []).slice(); },
    discardHeld: function () { var s = store(); s.held = []; save(s); },
    fromFile: function (file) {
      return new Promise(function (resolve, reject) {
        var img = new Image(), url = URL.createObjectURL(file);
        img.onload = function () {
          var k = Math.min(1, 1000 / Math.max(img.width, img.height)), c = document.createElement('canvas');
          c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
          resolve(c.toDataURL('image/jpeg', 0.7));
        };
        img.onerror = function () { reject(new Error('could not read the photo')); };
        img.src = url;
      });
    },
    src: function (u) {
      if (/^img\//.test(u)) return PHOTO_BASE + u.slice(4);
      if (/^photo:/.test(u) && cloud.scope) return BASE + '/' + cloud.scope + '/photos/' + encodeURIComponent(u.slice(6));
      return u;
    },
    assess: async function () { return null; }
  };
})();
