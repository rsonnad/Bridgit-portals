// Host adapter — Bridgit phone card. Storage: the applet's declared on-device
// tables (same shapes as the cloud tables), insert-only. A row counts as saved
// only after it is read back from the phone's table. Cloud sync (insert-only,
// by UUID) is designed in README.md; this Bridgit build has no sync channel yet,
// so the status line says so instead of claiming the shared backend has it.
var Host = (function () {
  'use strict';
  var bridge = window.Bridgit || window.Bridget;
  var PHOTO_BASE = 'https://alpacaplayhouse.com/flora/plantcare/img/';
  var phone = { ok: null, error: null }, cache = {};
  var COLS = { // device table columns; json/details are stored as JSON
    flora: ['id', 'name', 'species', 'headline', 'photo_url', 'source_photo', 'space_id', 'light_note', 'water_frequency', 'remind_email', 'created_by', 'created_at'],
    flora_photos: ['id', 'flora_id', 'photo_url', 'source', 'added_by_name', 'taken_at', 'is_current', 'note', 'created_at'],
    flora_care_log: ['id', 'flora_id', 'action', 'note', 'problem_flag', 'photo_url', 'details', 'created_by', 'created_at']
  };
  // Bridgit allows 3 tables per applet, so on the phone a move is a care-log
  // row (action "moved", details {from_space_id, to_space_id}). The shared
  // data model and the cloud keep flora_location_history; these two functions
  // translate at the edge.
  function moveToLog(m) {
    return { id: m.id, flora_id: m.flora_id, action: 'moved', note: m.note || null, problem_flag: false, photo_url: null,
      details: { from_space_id: m.from_space_id || null, to_space_id: m.to_space_id || null }, created_by: m.moved_by || null, created_at: m.moved_at };
  }
  function logToMove(r) {
    var d = r.details; if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { d = {}; } } d = d || {};
    return { id: r.id, flora_id: r.flora_id, from_space_id: d.from_space_id || null, to_space_id: d.to_space_id || null, moved_by: r.created_by || null, note: r.note || null, moved_at: r.created_at };
  }
  async function act(req) {
    if (!bridge || typeof bridge.act !== 'function') throw new Error('Open this card in Bridgit.');
    var r = await bridge.act(req);
    if (!r || !r.ok) throw new Error((r && r.body && (r.body.message || r.body.error)) || (r && r.error) || 'The phone didn’t answer.');
    return r.body;
  }
  function toDevice(table, row) {
    var o = {}; COLS[table].forEach(function (k) { if (row[k] != null) o[k] = row[k]; });
    if (o.id) { o.uid = o.id; delete o.id; } // the phone assigns its own row id; ours travels as uid
    return o;
  }
  // Card replies are capped at 64 KB (see the kitchen-cleanliness card), so
  // ask for a small image and step down if a busy photo does not fit.
  var LADDER = [[640, 55], [480, 45], [320, 40]];
  async function captureImage(id) {
    var last = null;
    for (var i = 0; i < LADDER.length; i++) {
      try {
        var r = await act({ method: 'GET', path: '/v1/captures/' + encodeURIComponent(id), query: { max_edge_px: LADDER[i][0], quality: LADDER[i][1] } });
        if (r && r.data_base64) return r.data_base64;
      } catch (e) { last = e; }
    }
    if (last) throw last;
    return null;
  }
  function fromDevice(r) { var o = {}; for (var k in r) if (k !== 'id') o[k] = r[k]; o.id = r.uid; return o; }
  async function listAll(table) {
    var out = [], since;
    do {
      var b = await act({ method: 'GET', path: '/v1/applet/tables/' + table + '/rows', query: Object.assign({ limit: 50 }, since ? { since: since } : {}) });
      (b.items || []).forEach(function (it) { out.push(fromDevice(it.row || it)); });
      since = b.next;
    } while (since);
    return out;
  }
  return {
    kind: 'bridgit',
    who: function () { return null; },
    async load() {
      var rows = {};
      try { for (var t in COLS) rows[t] = await listAll(t); phone.ok = true; }
      catch (e) { phone.ok = false; phone.error = e.message; for (var t2 in COLS) rows[t2] = rows[t2] || []; }
      rows.flora_location_history = rows.flora_care_log.filter(function (r) { return r.action === 'moved'; }).map(logToMove);
      rows.flora_care_log = rows.flora_care_log.filter(function (r) { return r.action !== 'moved'; });
      return { rows: rows };
    },
    async insert(rec) {
      if (rec.table === 'flora_location_history') rec = { table: 'flora_care_log', row: moveToLog(rec.row) };
      try {
        await act({ method: 'POST', path: '/v1/applet/tables/' + rec.table + '/rows', body: { row: toDevice(rec.table, rec.row) } });
        var back = await listAll(rec.table); // read back from the phone's table
        if (!back.some(function (r) { return r.id === rec.row.id; })) throw new Error('not found on read-back');
        phone.ok = true;
        return { state: 'saved', message: 'Saved on this phone. Not synced to the shared journal.' };
      } catch (e) {
        phone.ok = false; phone.error = e.message;
        return { state: 'failed', message: 'Not saved: ' + e.message };
      }
    },
    statusLine: function () {
      if (phone.ok === false) return { ok: false, text: 'Phone storage unavailable (' + phone.error + ')' };
      return { ok: false, text: 'Saved on this phone. Syncing to the shared journal isn\u2019t available in this version of Bridgit yet.' };
    },
    pending: function () { return 0; },
    capture: async function () {
      var r = await act({ method: 'POST', path: '/v1/camera/snapshot', body: { camera: 'rear', countdown_seconds: 0, viewfinder: true,
        instructions: 'Frame the whole plant.', store: ['memory'], return_image: false, max_edge_px: 1280, quality: 80 } });
      return r && r.capture && r.capture.capture_id ? 'capture:' + r.capture.capture_id : null;
    },
    src: function (u) {
      if (!u) return null;
      if (/^img\//.test(u)) return PHOTO_BASE + u.slice(4);
      if (/^capture:/.test(u)) {
        if (cache[u]) return cache[u];
        return (cache[u] = captureImage(u.slice(8))
          .then(function (d) { return d ? 'data:image/jpeg;base64,' + d : null; }));
      }
      return u;
    },
    // Photo look via the phone's cloud image finder: returns labels for visible problems
    // (health) or the plant's common name (identify). Requires owner approval of the package.
    assess: async function (u, plant, mode) {
      if (!/^capture:/.test(u)) return null;
      var data = await captureImage(u.slice(8));
      if (!data) return null;
      var img = { data_base64: data };
      if (mode === 'identify') {
        var r1 = await act({ method: 'POST', path: '/v1/images/find', body: { data_base64: img.data_base64, mode: 'cloud', max_items: 1,
          query: 'the main houseplant in the photo, labeled with its common name only (for example: golden pothos, snake plant)' } });
        var it = (r1 && r1.items || [])[0];
        return it ? { name: it.label, model: 'images/find' } : null;
      }
      var r2 = await act({ method: 'POST', path: '/v1/images/find', body: { data_base64: img.data_base64, mode: 'cloud', max_items: 8,
        query: 'each visible problem on the houseplant, labeled in a few words: yellow leaves, brown leaf tips, drooping or wilting, fallen leaves, pests or webbing, leaf spots, leggy stretched growth, dry cracked soil, soggy soil. Nothing if it looks healthy.' } });
      return { labels: (r2 && r2.items || []).map(function (i) { return i.label; }), model: 'images/find' };
    }
  };
})();
