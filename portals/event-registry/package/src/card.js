// The phone card.
(function () {
  'use strict';
  var host = PhoneHost.create(window.Bridgit || window.Bridget), $ = function (s) { return document.querySelector(s); }, changes = [];
  function newest(k) { return function (a, b) { return String(b[k]).localeCompare(String(a[k])); }; }
  async function load() {
    var part = await Promise.all([host.deviceStatus(), host.rows('registry_checks'), host.rows('registry_changes')].map(function (p) { return p.catch(function (e) { return e; }); }));
    var d = part[0], c = part[1], x = part[2], last = Array.isArray(c) && c.sort(newest('checked_at'))[0];
    $('#device').textContent = d instanceof Error ? 'This device’s part in events is unknown: ' + d.message : !d.enabled ? 'This device does not take part in events.' : d.fresh ? 'This device sends and receives events.' : 'This device takes part in events but needs to connect.';
    $('#last').innerHTML = c instanceof Error ? '<p class="error">' + UI.esc(c.message) + '</p>' : !last ? '<p>No check saved yet. Open Event Registry on bridgit.cc.</p>' :
      '<p>' + UI.pill(last.state, last.state === 'attention' ? 'Needs attention' : last.state === 'ok' ? 'Working' : 'Nothing connected') + ' ' + (last.problems ? last.problems + (last.problems === 1 ? ' problem' : ' problems') : '') + '</p><p>' +
      'Event types ' + last.types + ' · Endpoints ' + last.endpoints + ' · Subscriptions ' + last.subscriptions + '</p><p class="dim">Revision ' + last.revision_seen + ' · checked ' + UI.when(last.checked_at) + '</p>';
    changes = Array.isArray(x) ? x.filter(function (r) { return r.state === 'waiting'; }).sort(newest('proposed_at')) : [];
    $('#changes').innerHTML = x instanceof Error ? '<li class="error">' + UI.esc(x.message) + '</li>' : changes.length ? changes.map(function (r) {
      return '<li><b>' + (r.op === 'delete' ? 'Remove ' : 'Save ') + UI.esc(r.kind + '/' + r.item) + '</b><br>' + UI.esc(r.reason) + '<br><span class="dim">' + UI.esc(r.by) + ' · ' + UI.when(r.proposed_at) + '</span><div class="row"><button data-uid="' + UI.esc(r.uid) + '">Decline</button></div></li>';
    }).join('') + '<li class="dim">Approve on bridgit.cc.</li>' : '<li>None.</li>';
  }
  $('#how').innerHTML = UI.roles(Flow.TOPOLOGY) + Flow.DEFS.map(function (d) { return UI.flow(d); }).join('');
  $('#refresh').onclick = load;
  $('#changes').onclick = async function (ev) {
    var b = ev.target.closest('button'), r = b && changes.filter(function (c) { return c.uid === b.dataset.uid; })[0];
    if (!r) return;
    b.disabled = true; $('#said').textContent = '';
    try { await host.decline(r, new Date().toISOString()); } catch (e) { $('#said').textContent = 'Not declined: ' + e.message; }
    load();
  };
  load();
})();
