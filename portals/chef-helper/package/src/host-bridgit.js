// Host adapter for the cooking phone: the page is open in the Bridgit app on the phone the applet is installed on.
// Transport: window.BridgitApp, the app's message channel for its portal pages (JSON {id, method, args} → {id, ok, …}).
var PhoneHost = (function () {
  'use strict';
  var PKG = 'chef-helper', asks = new Map(), n = 0, wired = false;
  function send(method, args) {
    var B = window.BridgitApp;
    if (!B || typeof B.postMessage !== 'function') return Promise.reject(new Error('Open this page in Bridgit.'));
    if (!wired) {
      wired = true;
      B.onmessage = function (e) { var m; try { m = JSON.parse(e.data); } catch (_) { return; } var f = m && asks.get(m.id); if (f) { asks.delete(m.id); f(m); } };
    }
    return new Promise(function (resolve, reject) {
      var id = 'chef' + (++n), timer = setTimeout(function () { asks.delete(id); reject(new Error('Bridgit didn’t answer. Try again.')); }, 30000);
      asks.set(id, function (r) { clearTimeout(timer); if (r.ok) resolve(r); else reject(new Error(r.message || 'Update Bridgit to use Chef’s Helper.')); });
      B.postMessage(JSON.stringify({ id: id, method: method, args: Object.assign({ pkg: PKG }, args) }));
    });
  }
  /** The adapter when this device runs the applet, else null. */
  async function connect() {
    if (!window.BridgitApp) return null;
    var hello; try { hello = await send('hello'); } catch (_) { return null; }
    if (!(hello.version >= 5) || (hello.applets || []).indexOf(PKG) < 0) return null;
    var preview = null, batch = null;
    return {
      kind: 'phone', owner: true, can: { start: true, photograph: true, scan: true },
      list: async function (table) { return (await send('rows', { table: table })).rows || []; },
      facts: async function () {
        var s = await send('state'); preview = s.preview || null; batch = s.batch || null;
        var f = { here: 'cooking_phone', phone: { installed: true, paused: s.paused === true, online: true } };
        if (preview) f.phone.camera = 'present'; // a frame was just taken; the page can't ask for more than that
        return f;
      },
      add: async function (table, values) { return (await send('addRow', { table: table, values: values })).row; },
      update: async function (table, row, set) { await send('updateRow', { table: table, row: row, set: set }); return {}; },
      remove: async function (table, row) { await send('deleteRow', { table: table, row: row }); return {}; },
      press: function (button) { return send('press', { button: button }); },
      preview: function () { return preview; }, batch: function () { return batch; }, photo: async function () { return null; },
      where: function () { return 'You are on the cooking phone.'; }
    };
  }
  return { connect: connect };
})();
