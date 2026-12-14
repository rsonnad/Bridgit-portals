// Host adapter — web, backed by the Bridgit cloud record journal
// (bridgit-cloud docs/architecture/54-cloud-record-journal.md): Feedback's D1,
// scoped to the owner's account and this applet instance, reached with the
// bridgit.cc session. Insert-only changes keyed by UUID, from a browser origin
// with contiguous sequence numbers; unsent changes wait in a localStorage outbox
// and are resent with the same op_id (the server reports them as duplicates).
// A save counts as saved only after the row is read back from the cloud.
// Tables match the phone (3 tables): a move is a care-log row "moved".
var Host = (function () {
  'use strict';
  var CFG = window.FLORA_RECORDS || {};
  var BASE = (CFG.base || '') + '/v1/records';
  var INSTANCE = CFG.instance || 'default';
  var TABLES = (typeof FLORA_TABLES !== 'undefined') ? FLORA_TABLES : [];
  var PHOTO_BASE = (typeof FLORA_PHOTO_BASE !== 'undefined') ? FLORA_PHOTO_BASE : 'img/';
  var KEY = 'flora.records.' + INSTANCE;
  var cloud = { ok: null, error: null, scope: CFG.scope || null, role: null };

  function store() {
    try { var s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && s.origin) return s; } catch (e) { /* fall through */ }
    return { origin: uuid(), generation: 1, next_seq: 1, outbox: [] };
  }
  function save(s) { localStorage.setItem(KEY, JSON.stringify(s)); }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }
  // what the person can do about a sync failure, in plain words
  function remedy(e) {
    if (e && e.status === 401) return 'Sign in to open the shared journal: bridgit.cc/login/?next=' + (CFG.setup ? '%2Fp%2Fplantcare%3Fsetup' : '/p/plantcare');
    if (e && e.code === 'not_invited') return 'Ask the owner to invite you to Plant Care.';
    return 'Couldn\u2019t sync with the shared journal.';
  }
  function waiting(n) { return n ? ' ' + n + (n > 1 ? ' changes are' : ' change is') + ' waiting on this phone.' : ''; }
  async function api(method, path, body, headers) {
    var init = { method: method, credentials: 'include', headers: headers || {} };
    if (body !== undefined && !(body instanceof Blob)) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    else if (body) init.body = body;
    var r = await fetch(BASE + path, init);
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) {
      var e = new Error(r.status === 401 ? 'sign in at bridgit.cc/login/?next=' + (CFG.setup ? '%2Fp%2Fplantcare%3Fsetup' : '/p/plantcare') : (j.message || j.error || ('HTTP ' + r.status)));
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
  async function ensureScope() {
    if (cloud.scope) return cloud.scope;
    var list = await api('GET', '/scopes');
    var mine = (list.scopes || list.items || []).filter(function (s) { return s.applet === 'flora' && (s.instance || 'default') === INSTANCE; });
    var pick = mine.find(function (s) { return s.role === 'owner'; }) || mine[0];
    if (!pick) {
      // only the owner starts the cloud copy (setup link); anyone else must be invited, never given a private empty journal
      if (!CFG.setup) { var ni = new Error('ask the owner to invite you to Plant Care'); ni.code = 'not_invited'; throw ni; }
      pick = await api('POST', '/scopes', { applet: 'flora', instance: INSTANCE, tables: tableDefs() });
    }
    pick = pick.scope || pick;
    cloud.scope = pick.scope_id; cloud.role = pick.role || 'owner';
    var st = store(); cloud.grant_rev = pick.grant_rev || 1;
    // outbox notes written before this load keep the grant they were written under; only new notes get this one
    st.outbox.forEach(function (it) { if (!it.grant_rev) it.grant_rev = st.grant_rev || cloud.grant_rev; });
    st.grant_rev = cloud.grant_rev; save(st);
    return cloud.scope;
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
  async function sendPhoto(item) {
    if (!item.photo_data) return;
    await api('POST', '/' + cloud.scope + '/photos', dataUrlBlob(item.photo_data), { 'Content-Type': 'image/jpeg', 'X-Photo-Id': item.photo_id });
    item.values.photo_url = 'photo:' + item.photo_id;
    delete item.photo_data;
  }
  async function flush() {
    var s = store();
    if (!s.outbox.length) return 0;
    await ensureScope();
    for (var i = 0; i < s.outbox.length; i++) { await sendPhoto(s.outbox[i]); save(s); }
    // a change keeps the access grant it was written under; one batch carries one grant
    s.outbox.forEach(function (it) { if (!it.grant_rev) it.grant_rev = s.grant_rev || cloud.grant_rev; });
    var rev = s.outbox[0].grant_rev, group = [];
    for (var g = 0; g < s.outbox.length && group.length < 200 && s.outbox[g].grant_rev === rev; g++) group.push(s.outbox[g]);
    var batch = group.map(function (it) {
      return { op_id: it.op_id, origin_seq: it.origin_seq, table: it.table, row_id: it.row_id, op: 'insert', values: it.values };
    });
    try {
      await api('POST', '/' + cloud.scope + '/changes', { origin: s.origin, generation: s.generation, grant_rev: rev, changes: batch });
    } catch (e) {
      // access changed since these were written (removed, downgraded or re-invited): never resend them on our own
      if (e.code === 'grant_changed') {
        if (e.body && e.body.grant_rev) cloud.grant_rev = e.body.grant_rev;
        var stale = s.outbox.filter(function (it) { return it.grant_rev === rev; });
        s.held = (s.held || []).concat(stale);
        s.outbox = s.outbox.filter(function (it) { return it.grant_rev !== rev; });
        var k2 = s.next_seq - s.outbox.length - stale.length; s.outbox.forEach(function (it) { it.origin_seq = k2++; }); s.next_seq = k2; save(s);
        var n = stale.length, held = new Error(n + (n > 1 ? ' notes' : ' note') + ' stayed on this phone because your access to Plant Care changed before ' + (n > 1 ? 'they' : 'it') + ' could be sent. You can discard ' + (n > 1 ? 'them.' : 'it.')); held.code = 'grant_changed'; throw held;
      }
      // our numbering is behind or ahead of the server's: renumber the unsent changes from what it expects, once
      if (e.code === 'origin_gap' && e.body && e.body.expected) {
        var n = e.body.expected; s.outbox.forEach(function (it) { it.origin_seq = n++; }); s.next_seq = n; save(s);
        return flush();
      }
      // another account already writes under this browser's origin (shared phone): start a fresh one
      if (e.code === 'origin_taken') {
        s.origin = uuid(); s.generation = 1; var k = 1; s.outbox.forEach(function (it) { it.origin_seq = k++; }); s.next_seq = k; save(s);
        return flush();
      }
      throw e;
    }
    var sent = {}; batch.forEach(function (c) { sent[c.op_id] = 1; });
    s.outbox = s.outbox.filter(function (it) { return !sent[it.op_id]; });
    save(s);
    return s.outbox.length;
  }
  async function readBack(item) {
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
        cloud.ok = true; cloud.error = null;
      } catch (e) { cloud.ok = false; cloud.error = e.message; }
      var seen = {}; for (var t in rows) rows[t].forEach(function (r) { seen[r.id] = 1; });
      store().outbox.forEach(function (it) {
        if (seen[it.row_id]) return;
        var r = { id: it.row_id }; for (var k in it.values) if (k !== 'uid') r[k] = it.values[k];
        if (it.photo_data) r.photo_url = it.photo_data;
        rows[it.table].push(r);
      });
      rows.flora_location_history = rows.flora_care_log.filter(function (r) { return r.action === 'moved'; }).map(logToMove);
      rows.flora_care_log = rows.flora_care_log.filter(function (r) { return r.action !== 'moved'; });
      if (cloud.ok) { try { await flush(); } catch (e) { cloud.ok = false; cloud.error = e.message; } }
      return { rows: rows };
    },
    async insert(rec) {
      if (rec.table === 'flora_location_history') rec = { table: 'flora_care_log', row: moveToLog(rec.row) };
      var s = store();
      var item = { op_id: uuid(), origin_seq: s.next_seq++, table: rec.table, row_id: rec.row.id, values: values(rec.table, rec.row), grant_rev: cloud.grant_rev || s.grant_rev || null };
      if (item.values.photo_url && /^data:/.test(item.values.photo_url)) { item.photo_data = item.values.photo_url; item.photo_id = uuid(); delete item.values.photo_url; }
      s.outbox.push(item);
      try { save(s); } catch (e) { return { state: 'failed', message: 'Couldn\u2019t save on this phone. Check that your browser allows storage and that your phone has free space.' }; }
      try {
        await flush();
        if (!(await readBack(item))) throw new Error('not found on read-back');
        cloud.ok = true; cloud.error = null;
        return { state: 'saved', message: 'Saved to the shared journal.' };
      } catch (e) {
        cloud.ok = false; cloud.error = e.message; cloud.err = e;
        var queued = store().outbox.some(function (it) { return it.op_id === item.op_id; });
        var tail = (e.status === 401 || e.code === 'not_invited') ? ' ' + remedy(e) : '';
        return { state: 'device', message: (queued ? 'Saved on this phone. Waiting to sync to the shared journal.' : 'Couldn\u2019t confirm this change in the shared journal.') + tail };
      }
    },
    statusLine: function () {
      var n = store().outbox.length, h = (store().held || []).length;
      if (h) return { ok: false, text: h + (h > 1 ? ' notes' : ' note') + ' stayed on this phone because your access to Plant Care changed before ' + (h > 1 ? 'they' : 'it') + ' could be sent. You can discard ' + (h > 1 ? 'them.' : 'it.') };
      if (cloud.ok && !n) return { ok: true, text: 'Shared journal is up to date.' };
      if (cloud.ok) return { ok: false, text: n + ' change' + (n > 1 ? 's' : '') + ' waiting to sync to the shared journal.' };
      if (cloud.ok === null) return { ok: false, text: 'Connecting to the shared journal…' };
      return { ok: false, text: remedy(cloud.err) + waiting(n) };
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
