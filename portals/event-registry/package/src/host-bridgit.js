// Host: the card on a phone. A phone holds no owner session, so it cannot read or change the account
// registry. It shows the saved checks and changes, can decline a waiting change, and says whether this
// device takes part in events.
var PhoneHost = (function () {
  'use strict';
  function create(bridge) {
    async function act(req) {
      if (!bridge || typeof bridge.act !== 'function') throw new Error('Open this card in Bridgit.');
      var r = await bridge.act(req);
      if (r && r.ok) return r.body;
      var b = (r && r.body) || {}, e = new Error(b.message || b.error || 'The phone did not answer.');
      e.code = b.error; throw e;
    }
    var T = '/v1/applet/tables/';
    return {
      deviceStatus: function () { return act({ method: 'GET', path: '/v1/orchestration' }); },
      rows: async function (table) {
        var out = {}, since;
        do {
          var b = await act({ method: 'GET', path: T + table + '/rows', query: Object.assign({ limit: 200 }, since ? { since: since } : {}) });
          (b.items || []).forEach(function (r) { r = r.row || r; if (r.retired) delete out[r.uid]; else out[r.uid] = r; });
          since = b.next;
        } while (since);
        return Object.keys(out).map(function (k) { return out[k]; });
      },
      decline: function (row, at) {
        return act({ method: 'PATCH', path: T + 'registry_changes/rows/uid:' + row.uid, body: { set: { state: 'declined', decided_at: at }, change_id: crypto.randomUUID(), if_revision: row.revision } });
      }
    };
  }
  return { create: create };
})();
if (typeof module !== 'undefined') module.exports = PhoneHost;
