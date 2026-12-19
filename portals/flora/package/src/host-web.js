// Host adapter — web (temporary public host, e.g. alpacaplayhouse.com/flora/plantcare/).
// Storage: the shared cloud store through the AlpacApps API gateway, with an
// on-device outbox (localStorage) for rows the gateway has not confirmed.
// A row counts as saved only after it is read back from the gateway.
var Host = (function () {
  'use strict';
  var API = 'https://aphrrfprbixmhissnjfn.supabase.co/functions/v1/api';
  var KEY = 'flora.outbox.v1';
  var PHOTO_BASE = (typeof FLORA_PHOTO_BASE !== 'undefined') ? FLORA_PHOTO_BASE : 'img/';
  var shared = { ok: null, error: null };
  function outbox() { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; } }
  function saveOutbox(list) { localStorage.setItem(KEY, JSON.stringify(list)); }
  function headers() {
    var h = { 'Content-Type': 'application/json' }, a = window.FLORA_AUTH && window.FLORA_AUTH.headers;
    if (a) for (var k in a) h[k] = a[k];
    return h;
  }
  async function call(body) {
    var r = await fetch(API, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  }
  // gateway payload for a row: photos travel as photo_data until the gateway stores them and returns photo_url
  function payload(rec) {
    var d = {}; for (var k in rec.row) d[k] = rec.row[k];
    if (d.photo_url && /^data:/.test(d.photo_url)) { d.photo_data = d.photo_url; d.photo_url = null; }
    return d;
  }
  async function pushOne(item) {
    await call({ resource: item.table, action: 'create', data: payload(item) });
    var back = await call({ resource: item.table, action: 'get', id: item.row.id }); // read back from the shared store
    if (!back || !back.data || back.data.id !== item.row.id) throw new Error('not found on read-back');
    return back.data;
  }
  async function flush() {
    var list = outbox(), done = {};
    for (var i = 0; i < list.length; i++) {
      if (shared.ok === false) continue;
      try { await pushOne(list[i]); done[list[i].row.id] = 1; shared.ok = true; shared.error = null; }
      catch (e) { shared.ok = false; shared.error = e.message; }
    }
    // re-read: rows queued by another write while we awaited the gateway must not be dropped
    var keep = outbox().filter(function (it) { return !done[it.row.id]; });
    saveOutbox(keep);
    return keep.length;
  }
  return {
    kind: 'web',
    who: function () { return (window.FLORA_AUTH && window.FLORA_AUTH.name) || null; },
    async load() {
      var rows = { flora: [], flora_photos: [], flora_care_log: [], flora_location_history: [] };
      try {
        for (var t in rows) {
          var j = await call({ resource: t, action: 'list', limit: 500, order_by: t === 'flora_photos' ? 'taken_at' : t === 'flora_location_history' ? 'moved_at' : 'created_at', order_dir: 'asc' });
          rows[t] = j.data || [];
        }
        shared.ok = true; shared.error = null;
      } catch (e) { shared.ok = false; shared.error = e.message; rows = { flora: [], flora_photos: [], flora_care_log: [], flora_location_history: [] }; }
      var seen = {};
      for (var t2 in rows) rows[t2].forEach(function (r) { seen[r.id] = 1; });
      outbox().forEach(function (it) { if (!seen[it.row.id]) rows[it.table].push(it.row); });
      if (shared.ok) await flush();
      return { rows: rows };
    },
    async insert(rec) {
      var list = outbox();
      list.push({ table: rec.table, row: rec.row });
      try { saveOutbox(list); }
      catch (e) { return { state: 'failed', message: 'Not saved — this phone\'s storage is full (' + e.message + ').' }; }
      shared.ok = null; // retry the gateway on every write
      var left = await flush();
      var mine = outbox().some(function (it) { return it.row.id === rec.row.id; });
      if (!mine) return { state: 'saved', message: 'Saved to the shared backend ✓' };
      return { state: 'device', message: 'Kept on this phone only — not saved to the shared backend (' + (shared.error || 'offline') + '). ' + left + ' waiting.' };
    },
    statusLine: function () {
      var n = outbox().length;
      if (shared.ok && !n) return { ok: true, text: 'Connected to the shared backend · everything saved' };
      if (shared.ok) return { ok: false, text: n + ' change' + (n > 1 ? 's' : '') + ' waiting to reach the shared backend' };
      return { ok: false, text: 'Shared backend unavailable' + (shared.error ? ' (' + shared.error + ')' : '') + ' — changes stay on this phone' + (n ? ' · ' + n + ' waiting' : '') };
    },
    pending: function () { return outbox().length; },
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
    src: function (u) { return /^img\//.test(u) ? PHOTO_BASE + u.slice(4) : u; },
    // No photo assessor is reachable from the static web host yet (needs a server-side
    // vision call behind the gateway). Returning null leaves "Reassessment requested" visible.
    assess: async function () { return null; }
  };
})();
