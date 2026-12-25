// Host: the owner's session, on bridgit.cc or in the agent's command line.
//   Registry   {registry}/v1/orchestration[/history | /{kind}/{id}]    read, and PUT or DELETE one item
//   Devices    {registry}/v1/watch/phones
//   Records    {shared}/v1/watch/shared/{rows,row}?applet=pkg.event-registry   the applet's own three tables
var WebHost = (function () {
  'use strict';
  var APPLET = 'pkg.event-registry';
  function create(o) {
    async function call(base, method, path, body) {
      var token = o.session(), r, j;
      if (!token) { var out = new Error('Sign in with Google to see your registry.'); out.status = 401; throw out; }
      var init = { method: method, headers: { authorization: 'Bearer ' + token }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000) };
      if (body) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
      try { r = await o.fetch(base + path, init); j = await r.json().catch(function () { return {}; }); }
      catch (e) { throw new Error('No connection to Bridgit.'); }
      if (r.ok) return j;
      var e = new Error(j.message || j.error || 'Bridgit answered ' + r.status + '.');
      e.status = r.status; e.code = typeof j.error === 'string' ? j.error : j.code;
      throw e;
    }
    var reg = function (m, p, b) { return call(o.registry, m, '/v1/orchestration' + p, b); };
    var rows = function (m, p, q, b) { return call(o.shared, m, '/v1/watch/shared/' + p + '?' + new URLSearchParams(Object.assign({ applet: APPLET }, q)), b); };
    function flat(r) { return Object.assign({}, r.values, { uid: r.uid, created_by: r.created_by, revision: r.revision, retired: r.retired }); }
    return {
      readRegistry: function () { return reg('GET', ''); },
      readHistory: async function () { return (await reg('GET', '/history')).history; },
      readDevices: async function () {
        return (await call(o.registry, 'GET', '/v1/watch/phones')).phones.map(function (p) { return { id: p.phone, name: p.name || p.phone, type: p.device_type || null, seen_at: p.last_push_at || null }; });
      },
      write: async function (op, kind, id, revision, value) {
        try { return await reg(op === 'put' ? 'PUT' : 'DELETE', '/' + kind + '/' + encodeURIComponent(id).replace('%40', '@'), op === 'put' ? { revision: revision, value: value } : { revision: revision }); }
        catch (e) { if (e.status === 405 || (e.status === 404 && e.code !== 'not_found')) { // the site's answer, not the service's
          e.message = 'This site can show the registry but not change it yet. Your agent can apply this change.'; e.code = 'read_only_site'; } throw e; }
      },
      rows: async function (table) {
        var out = [], since;
        do {
          var b = await rows('GET', 'rows', Object.assign({ table: table, limit: 200 }, since ? { since: since } : {}));
          b.items.forEach(function (r) { if (!r.retired) out.push(flat(r)); });
          since = b.next;
        } while (since);
        return out;
      },
      // A save counts only after it is read back.
      insert: async function (table, row) {
        var values = Object.assign({}, row); delete values.uid;
        await rows('POST', 'rows', {}, { table: table, uid: row.uid, values: values });
        return flat((await rows('GET', 'row', { table: table, uid: row.uid })).row);
      },
      update: async function (table, uid, set, revision) {
        var b = { table: table, uid: uid, set: set, change_id: crypto.randomUUID() };
        if (revision != null) b.if_revision = revision;
        return flat((await rows('PATCH', 'row', {}, b)).row);
      }
    };
  }
  return { create: create };
})();
if (typeof module !== 'undefined') module.exports = WebHost;
