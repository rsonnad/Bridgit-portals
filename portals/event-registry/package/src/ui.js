// Drawing shared by the web page and the phone card. All text from the registry is escaped.
var UI = (function () {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function when(t) { var d = new Date(t); return t && !isNaN(d) ? d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'; }
  function pill(state, text) { return '<span class="pill ' + esc(state) + '">' + esc(text) + '</span>'; }
  var STEP = { done: 'Done', failed: 'Failed', running: 'Running' }, RUN = { done: 'Finished', waiting: 'Waiting', stopped: 'Stopped', running: 'Running' };
  var FAIL = { 'continue': 'If it fails, go on', stop: 'If it fails, stop', wait: 'If it fails, wait' };
  function flow(d, trace) {
    return '<details class="flow" id="flow-' + d.id + '"><summary>' + esc(d.name) + (trace ? ' ' + pill(trace.state, RUN[trace.state]) : '') + '</summary>' +
      '<p><b>Starts when</b> ' + d.triggers.map(esc).join(' · ') + '</p><ol>' + d.steps.map(function (s) {
        var t = trace && trace.steps.filter(function (x) { return x.id === s.id; })[0];
        return '<li><b>' + esc(s.name) + '</b>' + (t ? ' ' + pill(t.state, STEP[t.state]) + ' <span class="dim">' + esc(t.note) + '</span>' : '') +
          '<br><span class="dim">Needs: ' + esc(s.needs) + '. ' + FAIL[s.on_fail] + ': ' + esc(s.failure) + '</span></li>';
      }).join('') + '</ol><p><b>Keeps</b> ' + esc(d.keeps) + '</p></details>';
  }
  function roles(t) {
    return '<ul class="cards">' + t.nodes.map(function (n) { return '<li><b>' + esc(n.name) + '</b><span class="dim">' + esc(n.kind) + '</span><span>' + esc(n.role) + '</span><span class="dim">Runs: ' + esc(n.runs) + '</span></li>'; }).join('') + '</ul>' +
      '<ul class="links">' + t.links.map(function (l) {
        var name = function (id) { return t.nodes.filter(function (n) { return n.id === id; })[0].name; };
        return '<li><b>' + esc(name(l.from)) + ' ↔ ' + esc(name(l.to)) + '</b> ' + esc(l.carries) + '<br><span class="dim">' + esc(l.how) + '</span></li>';
      }).join('') + '</ul>';
  }
  return { esc: esc, when: when, pill: pill, flow: flow, roles: roles };
})();
