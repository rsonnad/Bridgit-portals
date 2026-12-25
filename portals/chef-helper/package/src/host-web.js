// Host adapter for any other device: the signed-in portal, which holds a copy of the tables. Reads
// /v1/watch/applet and /v1/watch/applet/rows; the owner's changes are queued at /v1/watch/applet/rows/command and
// the phone applies them at its next check-in. It can't start a session or use the camera: that needs the phone.
var WebHost = (function () {
  'use strict';
  var APPLET = 'pkg.chef-helper';
  function session() { try { return localStorage.getItem('bridgit-watch-session') || ''; } catch (_) { return ''; } }
  async function call(path, method, body, raw) {
    var t = session(), api = document.documentElement.getAttribute('data-api') || '';
    var r = await fetch((t && api ? api : '/api/watch') + '/v1/watch/' + path, { method: method || 'GET', cache: 'no-store',
      headers: Object.assign({ 'content-type': 'application/json' }, t ? { authorization: 'Bearer ' + t } : {}), body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) { var e = await r.json().catch(function () { return {}; }); throw new Error(e.message || 'Couldn’t reach your kitchen.'); }
    return raw ? r : r.json();
  }
  async function connect(phone) {
    if (!phone) { // the account's only kitchen, or the first one
      var all = await call('applets'), mine = (all.applets || []).filter(function (a) { return a.applet === APPLET; });
      if (!mine.length) return null;
      phone = mine[0].phone;
    }
    var q = '?phone=' + encodeURIComponent(phone) + '&applet=' + encodeURIComponent(APPLET), view = await call('applet' + q), urls = {};
    function command(c) { return call('applet/rows/command', 'POST', Object.assign({ phone: phone, applet: APPLET }, c)).then(function () { return { queued: true }; }); }
    return {
      kind: 'web', owner: view.role === 'owner', can: { start: false, photograph: false, scan: false },
      list: async function (table) { return (await call('applet/rows' + q + '&table=' + table)).rows || []; },
      facts: async function () {
        view = await call('applet' + q);
        var seen = view.last_connected_at || null, b = view.service_budget && view.service_budget.limits;
        return { here: 'viewer', budget: b ? (b.some(function (l) { return l.usd > 0 && l.used_usd >= l.usd; }) ? 'out' : 'ok') : undefined, portal: { on: true, synced_at: seen },
          phone: { name: view.friendly_name || view.name || null, installed: true, paused: !!(view.paused || view.device_paused), online: view.connected === true, seen_at: seen } };
      },
      add: function () { return Promise.reject(new Error('Do this on the cooking phone.')); },
      update: function (table, row, set) { return command({ type: 'update', table: table, row: row, set: set }); },
      remove: function (table, row) { return command({ type: 'delete', table: table, row: row }); },
      press: function () { return Promise.reject(new Error('Do this on the cooking phone.')); },
      preview: function () { return null; }, batch: function () { return view.batch || null; },
      photo: async function (ref) { if (!urls[ref]) urls[ref] = call('applet/table-photo' + q + '&ref=' + encodeURIComponent(ref), 'GET', null, true).then(function (r) { return r.blob(); }).then(function (b) { return URL.createObjectURL(b); }); return urls[ref]; },
      where: function () { return (view.friendly_name || view.name || 'The cooking phone') + (view.connected ? ' is connected.' : ' is not connected now.'); }
    };
  }
  return { connect: connect };
})();
