// The web page.
(function () {
  'use strict';
  var esc = UI.esc, when = UI.when, pill = UI.pill;
  var at = window.EVENT_REGISTRY || { registry: '/api/watch', shared: 'https://bridgit-feedback.bridgit-app.workers.dev', installs: '/api/account/applets' };
  var session = at.session || function () { return localStorage.getItem('bridgit-watch-session') || ''; };
  var api = Applet.create(WebHost.create({ registry: at.registry, shared: at.shared, session: session, fetch: function (u, o) { return fetch(u, o); } }));
  var VIEWS = [['overview', 'Overview'], ['registry', 'Registry'], ['activity', 'Activity'], ['devices', 'Devices'], ['setup', 'Setup']];
  var TITLE = { types: 'Event types', groups: 'Groups', endpoints: 'Endpoints', subscriptions: 'Subscriptions' };
  var CHANGE = { waiting: 'Waiting for you', applying: 'Sending', unconfirmed: 'Not confirmed', applied: 'Applied', declined: 'Declined', withdrawn: 'Withdrawn', failed: 'Failed' };
  var EVENT = { received: 'Received', partly: 'Partly received', waiting: 'On its way', expired: 'Expired', unheard: 'No receiver' };
  var view = null, sorts = {}, draft = null, timer, installed = null, said = '', token = session();
  var $ = function (s) { return document.querySelector(s); };
  window.EventRegistry = api;

  function btn(label, act, arg, main, id) { return '<button data-do="' + act + '" data-arg="' + esc(arg == null ? '' : arg) + '"' + (main ? ' class="main"' : '') + ' id="' + esc(id || act + '-' + (arg == null ? '' : arg)) + '">' + esc(label) + '</button>'; }
  function device(id) { var d = (api.state.devices || []).filter(function (x) { return x.id === id; })[0]; return d ? d.name : id; }
  function change(c) { return (c.op === 'delete' ? 'Remove ' : 'Save ') + (Registry.LABEL[c.kind] || c.kind) + ' ' + c.id; }

  // Sortable table. Columns: [label, value for sorting, html]. The whole list is sorted, blanks last.
  function table(name, cols, rows, empty) {
    if (!rows.length) return '<p>' + esc(empty) + '</p>';
    var s = sorts[name] || null;
    if (s) rows = rows.map(function (r, i) { return [cols[s.col][1](r), i, r]; }).sort(function (a, b) {
      var x = a[0], y = b[0], nx = x == null || x === '', ny = y == null || y === '';
      if (nx || ny) return nx - ny || a[1] - b[1];
      return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * s.dir || a[1] - b[1];
    }).map(function (r) { return r[2]; });
    return '<div class="scroll" tabindex="0" role="region" aria-label="' + esc(name) + '"><table><thead><tr>' + cols.map(function (c, i) {
      var on = s && s.col === i;
      return '<th aria-sort="' + (on ? s.dir > 0 ? 'ascending' : 'descending' : 'none') + '">' + (c[1] ? btn(c[0] + (on ? s.dir > 0 ? ' ▲' : ' ▼' : ''), 'sort', name + '|' + i) : esc(c[0])) + '</th>';
    }).join('') + '</tr></thead><tbody>' + rows.map(function (r) { return '<tr>' + cols.map(function (c) { return '<td>' + c[2](r) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
  }

  // ---- Views ----------------------------------------------------------------------------------
  function changesHtml(list) {
    return '<ul class="list">' + list.map(function (c) {
      return '<li><b>' + esc(change(c)) + '</b> ' + pill(c.state, CHANGE[c.state] || c.state) + '<br>' + (c.reason ? esc(c.reason) + '<br>' : '') + (c.outcome ? esc(c.outcome) + '<br>' : '') +
        '<span class="dim">' + esc(c.by) + ' · ' + when(c.proposed_at) + (c.local ? ' · kept only until this page closes' : '') + '</span>' +
        (c.state === 'waiting' || c.state === 'failed' ? '<div class="row">' + btn('Review', 'review', c.uid, c.state === 'waiting') + '</div>' : '') + '</li>';
    }).join('') + '</ul>';
  }
  var DRAW = {
    overview: function (s) {
      var n = api.summary(), waiting = s.changes.filter(function (c) { return Applet.OPEN.indexOf(c.state) >= 0; });
      return '<p>' + pill(n.state, n.state === 'ok' ? 'Working' : n.state === 'empty' ? 'Nothing connected yet' : n.problems + (n.problems === 1 ? ' problem' : ' problems')) + '</p>' +
        '<div class="stats">' + Registry.KINDS.map(function (k) { return '<button data-do="kind" data-arg="' + k + '" id="stat-' + k + '"><b>' + n.counts[k] + '</b>' + TITLE[k] + '</button>'; }).join('') + '</div>' +
        (waiting.length ? '<h2>Waiting changes</h2>' + changesHtml(waiting) : '') +
        '<h2>Needs attention</h2>' + (s.problems.length ? '<ul class="list">' + s.problems.map(function (p, i) {
          return '<li>' + pill(p.level, p.level === 'problem' ? 'Problem' : 'Note') + ' ' + esc(p.text) + (p.fix ? '<div class="row">' + btn(p.fix.op === 'delete' ? 'Remove it' : p.code === 'service_not_named' ? 'Name it' : 'Add subscription', 'fix', i) + '</div>' : '') + '</li>';
        }).join('') + '</ul>' : '<p>Nothing.</p>') +
        (n.state === 'empty' ? '<h2>Start here</h2><ol><li>Register an event type, like door.opened@1.</li><li>Add an endpoint for each device that sends or receives it.</li><li>Add a subscription for the receiver.</li></ol><div class="row">' + btn('Register an event type', 'add', 'types', true) + '</div>' : '');
    },
    registry: function (s) {
      var r = s.registry, list = function (x) { return (x || []).map(esc).join('<br>') || '<span class="dim">None</span>'; };
      var cols = {
        types: [['Fields', function (x) { return Object.keys(x.v.fields).length; }, function (x) { return Object.keys(x.v.fields).map(function (f) { return esc(f + ' (' + x.v.fields[f] + ')'); }).join('<br>') || '<span class="dim">None</span>'; }],
          ['Used by', function (x) { return Registry.usedBy('types', x.id, r).length; }, function (x) { return String(Registry.usedBy('types', x.id, r).length); }]],
        groups: [['Event types', function (x) { return x.v.types.length; }, function (x) { return list(x.v.types); }]],
        endpoints: [['Device', function (x) { return device(x.v.device); }, function (x) { return esc(device(x.v.device)) + (x.v.applet ? '<br><span class="dim">' + esc(x.v.applet) + '</span>' : '') + (x.v.softwareKey ? '<br><span class="dim">Linux or Windows service</span>' : '') + (x.v.flow ? '<br><span class="dim">Flow ' + esc(x.v.flow.id) + '</span>' : ''); }],
          ['Sends', function (x) { return x.v.publish.length; }, function (x) { return list(x.v.publish); }], ['Receives', function (x) { return x.v.receive.length; }, function (x) { return list(x.v.receive); }]],
        subscriptions: [['Receiver', function (x) { return x.v.receiver; }, function (x) { return esc(x.v.receiver); }],
          ['Hears', function (x) { return x.v.resolved.length; }, function (x) { return list(x.v.resolved) + (x.v.where ? '<br><span class="dim">Only if ' + esc(pairs(x.v.where).replace(/\n/g, ', ')) + '</span>' : ''); }],
          ['From', function (x) { return x.v.publisher; }, function (x) { return esc(x.v.publisher || (x.v.device ? device(x.v.device) : 'Any sender')); }], ['Acts', function (x) { return x.v.mode; }, function (x) { return x.v.mode === 'immediate' ? 'On arrival' : 'On schedule'; }]]
      };
      return Registry.KINDS.map(function (k) {
        var rows = Registry.live(r[k]).map(function (id) { return { id: id, v: r[k][id] }; });
        return '<div class="row top" id="kind-' + k + '"><h2>' + TITLE[k] + ' (' + rows.length + ')</h2>' + btn('Add', 'add', k) + '</div>' +
          table(TITLE[k], [['Name', function (x) { return x.id; }, function (x) { return '<b>' + esc(x.id) + '</b>'; }]].concat(cols[k], [['', null, function (x) {
            return '<div class="row">' + btn(Registry.versioned(k) ? 'New version' : 'Edit', 'edit', k + '|' + x.id) + btn('Remove', 'remove', k + '|' + x.id) + '</div>'; }]]), rows, 'None yet.');
      }).join('');
    },
    activity: function (s) {
      if (!s.history) return '<p class="error">Recent activity could not be loaded.</p>' + changeLog(s);
      var a = Registry.activity(s.history, s.registry, Date.now()), max = s.settings.activity_rows;
      return '<h2>Events</h2>' + table('Events', [['Time', function (e) { return e.at; }, function (e) { return when(e.at); }], ['Event', function (e) { return e.type; }, function (e) { return e.type ? esc(e.type) : '<span class="dim">Details expired</span>'; }],
        ['From', function (e) { return e.from; }, function (e) { return esc(e.from || '—') + (e.applet ? '<br><span class="dim">' + esc(e.applet) + '</span>' : ''); }],
        ['Status', function (e) { return e.state; }, function (e) { return pill(e.state, EVENT[e.state]) + ' <span class="dim">' + e.stored + (e.receivers == null ? '' : ' of up to ' + Math.max(e.receivers, e.stored)) + '</span>'; }]], a.events.slice(0, max), 'No events in the last 7 days.') +
        '<p class="dim">Received means the device has the event. It does not mean something was done.</p>' +
        '<h2>Registry edits</h2>' + table('Registry edits', [['Time', function (e) { return e.at; }, function (e) { return when(e.at); }], ['Item', function (e) { return e.item; }, function (e) { return esc(e.item); }], ['Edit', function (e) { return e.op; }, function (e) { return e.op === 'removed' ? 'Removed' : 'Saved'; }]], a.changes.slice(0, max), 'No edits in the last 7 days.') + changeLog(s);
    },
    devices: function (s) {
      var r = s.registry, rs = Registry.routes(r), ids = {};
      Registry.live(r.endpoints).forEach(function (n) { (ids[r.endpoints[n].device] = ids[r.endpoints[n].device] || []).push(n); });
      return '<h2>Who hears what</h2><div id="map"></div>' +
        table('Routes', [['From', function (x) { return x.from; }, function (x) { return esc(x.from); }], ['Event', function (x) { return x.type; }, function (x) { return esc(x.type) + (x.where ? '<br><span class="dim">Only if ' + esc(pairs(x.where).replace(/\n/g, ', ')) + '</span>' : ''); }], ['To', function (x) { return x.to; }, function (x) { return esc(x.to); }],
          ['Path', function (x) { return x.path; }, function (x) { return x.path === 'device' ? 'On the device' : 'Through the account'; }], ['Subscription', function (x) { return x.subscription; }, function (x) { return esc(x.subscription); }]], rs, 'No routes yet.') +
        '<h2>Linked devices</h2>' + (s.devices ? table('Linked devices', [['Device', function (d) { return d.name; }, function (d) { return '<b>' + esc(d.name) + '</b><br><span class="dim">' + esc(d.type || '') + '</span>'; }],
          ['Endpoints', function (d) { return (ids[d.id] || []).length; }, function (d) { return (ids[d.id] || []).map(esc).join(', ') || '<span class="dim">Takes no part</span>'; }], ['Last contact', function (d) { return d.seen_at; }, function (d) { return when(d.seen_at); }]], s.devices, 'No linked devices.') : '<p class="error">Linked devices could not be loaded.</p>') +
        '<h2>Where each part runs</h2>' + UI.roles(Flow.TOPOLOGY);
    },
    setup: function (s) {
      return '<h2>Settings</h2>' + (s.shared.ok === false ? '<p class="error">Settings and history are not being saved: ' + esc(s.shared.error) + '</p>' : '') + '<form id="settings">' + Object.keys(Applet.SETTINGS).map(function (k) {
        var d = Applet.SETTINGS[k], v = s.settings[k], id = 'set-' + k;
        return d.type === 'boolean' ? '<label class="tick"><input type="checkbox" id="' + id + '"' + (v ? ' checked' : '') + '> ' + d.label + ' <span class="dim">' + d.help + '</span></label>' :
          '<label>' + d.label + ' <span class="dim">' + d.help + '</span>' + (d.enum ? '<select id="' + id + '">' + d.enum.map(function (o) { return '<option' + (o === v ? ' selected' : '') + '>' + o + '</option>'; }).join('') + '</select>' : '<input type="number" id="' + id + '" min="' + d.minimum + '" max="' + d.maximum + '" value="' + v + '">') + '</label>';
      }).join('') + '<button class="main">Save settings</button></form><h2>How it runs</h2>' + Flow.DEFS.map(function (d) { return UI.flow(d, s.traces[d.id]); }).join('') +
        '<h2>Let your agent manage it</h2><textarea readonly id="prompt" aria-label="Instructions for my agent">' + esc('Review my Bridgit event registry with the authorized owner API, GET /v1/orchestration. I saw revision ' + s.registry.revision + '. Ask what I want to change, show me the change and its effect, then propose it. Apply it only after I approve. Read back the result. Guide: https://bridgit.cc/developers/orchestration-events.md. The applet’s own commands (settings, checks, proposals): portals/event-registry/README.md in the Bridgit-portals repository.') + '</textarea>' + btn('Copy instructions', 'copy') +
        '<h2>Checks</h2>' + table('Checks', [['Time', function (c) { return Date.parse(c.checked_at); }, function (c) { return when(c.checked_at); }], ['Revision', function (c) { return c.revision_seen; }, function (c) { return String(c.revision_seen); }], ['Result', function (c) { return c.problems; }, function (c) { return c.problems ? c.problems + (c.problems === 1 ? ' problem' : ' problems') : 'No problems'; }]], s.checks.slice(0, 100), 'No saved checks.');
    }
  };
  function changeLog(s) { var l = s.changes.filter(function (c) { return Applet.OPEN.indexOf(c.state) < 0; }).slice(0, s.settings.activity_rows); return '<h2>Changes made here</h2>' + (l.length ? changesHtml(l) : '<p>None yet.</p>'); }

  // Live topology: senders on the left, the account in the middle, receivers on the right.
  function map() {
    var box = $('#map'), r = api.state.registry; if (!box || !r) return;
    var rs = Registry.routes(r), W = Math.max(280, Math.min(box.clientWidth, 760)), w = W * .36, H = 52, on = function (k) { return Registry.live(r.endpoints).filter(function (n) { return r.endpoints[n][k].length; }); };
    var L = on('publish'), R = on('receive'), h = Math.max(L.length, R.length, 1) * (H + 10) + 10, mid = h / 2;
    if (!L.length && !R.length) { box.innerHTML = '<p>No endpoints yet.</p>'; return; }
    var cut = function (t) { var n = Math.floor(w / 8) - 1; return esc(t.length > n ? t.slice(0, n - 1) + '…' : t); }, y = function (list, n) { return 10 + list.indexOf(n) * (H + 10); };
    var node = function (list, x) { return list.map(function (n) { return '<g><title>' + esc(n + ' on ' + device(r.endpoints[n].device)) + '</title><rect x="' + x + '" y="' + y(list, n) + '" width="' + w + '" height="' + H + '" rx="8"/><text x="' + (x + 8) + '" y="' + (y(list, n) + 21) + '">' + cut(n) + '</text><text class="dim" x="' + (x + 8) + '" y="' + (y(list, n) + 39) + '">' + cut(device(r.endpoints[n].device)) + '</text></g>'; }).join(''); };
    var done = {}, lines = rs.map(function (x) {
      var k = x.from + '|' + x.to; if (done[k]) return ''; done[k] = 1;
      var a = y(L, x.from) + H / 2, b = y(R, x.to) + H / 2, x2 = W - w, m = W / 2;
      return x.path === 'device' ? '<path class="direct" d="M' + w + ' ' + a + 'L' + x2 + ' ' + b + '"/>' : '<path d="M' + w + ' ' + a + 'Q' + (w + 20) + ' ' + mid + ' ' + m + ' ' + mid + 'Q' + (x2 - 20) + ' ' + mid + ' ' + x2 + ' ' + b + '"/>';
    }).join('');
    box.innerHTML = '<svg role="img" width="' + W + '" height="' + (h + 20) + '" aria-label="' + esc(rs.length + ' routes. The table below lists each one.') + '">' + lines + node(L, 0) + node(R, W - w) +
      (rs.some(function (x) { return x.path === 'cloud'; }) ? '<rect x="' + (W / 2 - 34) + '" y="' + (mid - 14) + '" width="68" height="28" rx="14"/><text x="' + W / 2 + '" y="' + (mid + 5) + '" text-anchor="middle">Account</text>' : '') + '</svg><p class="dim">Left sends, right receives.' + (rs.some(function (x) { return x.path === 'device'; }) ? ' Dashed: stays on the device.' : '') + '</p>';
  }

  // ---- Page -----------------------------------------------------------------------------------
  function render(quiet) {
    var s = api.state, el = document.activeElement, id = el && el.id, editing = el && el.closest && el.closest('#settings');
    $('#actions').innerHTML = installed === false ? btn('Add to my applets', 'install', '', true) : btn('Refresh', 'refresh') + (installed ? btn('Remove from my applets', 'uninstall') : '');
    if (installed === false) { $('#message').textContent = ''; $('#tabs').hidden = true; $('#view').innerHTML = ''; return; }
    if (s.signed_out) { $('#message').innerHTML = 'Sign in to see your event registry. <a href="/myapps/#pkg.event-registry">Sign in with Google</a>'; $('#tabs').hidden = true; $('#view').innerHTML = ''; $('#dialog').close(); return; }
    if (!s.registry) { $('#message').textContent = s.error ? 'Could not load your registry: ' + s.error : 'Loading…'; $('#tabs').hidden = true; $('#view').innerHTML = ''; return; }
    view = view || s.settings.default_view;
    $('#message').textContent = (said ? said + ' ' : '') + (s.old ? 'Could not refresh: ' + s.error + ' Showing ' : 'Revision ' + s.registry.revision + ', ') + 'checked ' + when(s.read_at) + '.' + (s.shared.ok === false ? ' History is not being saved.' : '');
    $('#tabs').hidden = false;
    $('#tabs').innerHTML = VIEWS.map(function (v) { return '<button data-do="view" data-arg="' + v[0] + '" id="tab-' + v[0] + '"' + (v[0] === view ? ' aria-current="page"' : '') + '>' + v[1] + '</button>'; }).join('');
    if (quiet && editing) return;
    var open = Array.prototype.map.call(document.querySelectorAll('#view details[open]'), function (d) { return d.id; });
    $('#view').innerHTML = DRAW[view](s);
    open.forEach(function (d) { var x = document.getElementById(d); if (x) x.open = true; });
    map();
    if (id && document.activeElement !== el) { var again = document.getElementById(id); if (again) again.focus(); }
  }
  async function refresh(why, quiet) {
    if (at.installs) {
      if (!session()) { installed = null; await api.check(why); return render(quiet); }
      try { installed = (await installs('GET')).applets.some(function (a) { return a.applet === 'pkg.event-registry'; }); } catch (e) { /* the registry still opens */ }
      if (installed === false) return render();
    }
    await api.check(why); render(quiet); clearTimeout(timer);
    var n = api.state.settings.refresh_seconds;
    if (n) timer = setTimeout(function () { if (document.hidden) timer = null; else refresh('Timer', true); }, n * 1000);
  }
  async function installs(method) {
    var r = await fetch(at.installs + (method === 'DELETE' ? '?applet=pkg.event-registry' : ''), { method: method, cache: 'no-store', headers: { authorization: 'Bearer ' + session(), 'content-type': 'application/json' }, body: method === 'POST' ? '{"applet":"pkg.event-registry"}' : undefined });
    if (!r.ok) throw new Error('My applets answered ' + r.status + '.');
    return r.json();
  }

  // ---- Forms ----------------------------------------------------------------------------------
  function pairs(o) { return Object.keys(o || {}).map(function (k) { return k + ' = ' + o[k]; }).join('\n'); }
  function readPairs(text) { var o = {}; text.split('\n').forEach(function (l) { var i = l.indexOf('='); if (l.trim()) o[(i < 0 ? l : l.slice(0, i)).trim()] = i < 0 ? '' : l.slice(i + 1).trim(); }); return o; }
  function typed(v, type) { return type === 'number' ? (/^-?\d+$/.test(v) ? Number(v) : v) : type === 'boolean' ? (v === 'true' ? true : v === 'false' ? false : v) : v; }
  function ticks(name, legend, all, on) { return '<fieldset><legend>' + legend + '</legend>' + (all.map(function (k) { return '<label class="tick"><input type="checkbox" name="' + name + '" value="' + esc(k) + '"' + ((on || []).indexOf(k) >= 0 ? ' checked' : '') + '> ' + esc(k) + '</label>'; }).join('') || 'None registered yet.') + '</fieldset>'; }
  function pick(name, label, all, on, none) { return '<label>' + label + '<select name="' + name + '">' + (none ? '<option value="">' + none + '</option>' : '') + all.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === on ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></label>'; }
  function area(name, label, v) { return '<label>' + label + '<textarea name="' + name + '">' + esc(v) + '</textarea></label>'; }
  function openForm(kind, id) {
    var r = api.state.registry, v = id ? Registry.authored(kind, r[kind][id]) : {}, types = Registry.live(r.types), ends = Registry.live(r.endpoints).map(function (n) { return [n, n]; });
    var devs = (api.state.devices || []).map(function (d) { return [d.id, d.name]; });
    if (v.device && !devs.some(function (d) { return d[0] === v.device; })) devs.push([v.device, v.device]);
    var name = id && Registry.versioned(kind) ? Registry.nextVersion(id, r[kind]) : id || '';
    draft = { kind: kind, old: v };
    dialog((id ? 'Edit ' : 'Add ') + Registry.LABEL[kind], '<form id="form"><label>Name<input name="id" value="' + esc(name) + '"' + (id && !Registry.versioned(kind) ? ' readonly' : '') + ' placeholder="' + ({ types: 'door.opened@1', groups: 'evening@1', endpoints: 'hallway', subscriptions: 'hallway-music' })[kind] + '" autocomplete="off" autocapitalize="none" spellcheck="false"></label>' + {
      types: function () { return area('fields', 'Fields, one per line: name = string, number or boolean', pairs(v.fields)) + area('example', 'Example, one per line: name = value', pairs(v.example)); },
      groups: function () { return ticks('types', 'Event types', types, v.types); },
      endpoints: function () { return pick('device', 'Device', devs, v.device) + '<label>Applet on that device (optional)<input name="applet" value="' + esc(v.applet || '') + '" autocapitalize="none"></label><label class="tick"><input type="checkbox" name="softwareKey"' + (v.softwareKey ? ' checked' : '') + '> This is a Linux or Windows service</label>' + ticks('publish', 'Sends', types, v.publish) + ticks('receive', 'Receives', types, v.receive) + '<details' + (v.flow ? ' open' : '') + '><summary>Start an installed flow</summary>' + area('flow', 'Flow (JSON: id, sha256, starts, firstAt, intervalMs)', v.flow ? JSON.stringify(v.flow, null, 1) : '') + '</details>'; },
      subscriptions: function () { return pick('receiver', 'Receiver', ends, v.receiver) + ticks('types', 'Event types', types, v.types) + ticks('groups', 'Groups', Registry.live(r.groups), v.groups) + pick('publisher', 'From', ends, v.publisher, 'Any sender') + pick('device', 'Only from this device', devs, v.device, 'Any device') + pick('mode', 'Act', [['immediate', 'On arrival'], ['scheduled', 'On schedule']], v.mode) + area('where', 'Only if, one per line: field = value', pairs(v.where)); }
    }[kind]() + '<div id="errors" class="error" role="alert"></div><div class="row"><button class="main">Continue</button>' + btn('Cancel', 'close') + '</div></form>');
  }
  function readForm(f) {
    var kind = draft.kind, d = new FormData(f), v = {}, all = function (k) { return d.getAll(k); }, text = function (k) { return String(d.get(k) || '').trim(); }, r = api.state.registry;
    if (kind === 'types') { v.fields = readPairs(text('fields')); v.example = readPairs(text('example')); Object.keys(v.example).forEach(function (k) { v.example[k] = typed(v.example[k], v.fields[k]); }); }
    else if (kind === 'groups') v.types = all('types');
    else if (kind === 'endpoints') {
      v.device = text('device'); v.publish = all('publish'); v.receive = all('receive');
      if (text('applet')) v.applet = text('applet'); if (d.get('softwareKey')) v.softwareKey = true;
      if (text('flow')) try { v.flow = JSON.parse(text('flow')); } catch (e) { throw new Error('The flow is not valid JSON.'); }
    } else {
      v = { receiver: text('receiver'), types: all('types'), groups: all('groups'), mode: text('mode') };
      ['publisher', 'device'].forEach(function (k) { if (text(k)) v[k] = text(k); });
      var where = readPairs(text('where')), first = r.types[Registry.resolve(v, r)[0]];
      if (Object.keys(where).length) { v.where = {}; Object.keys(where).forEach(function (k) { v.where[k] = typed(where[k], first && first.fields[k]); }); }
    }
    return { op: 'put', kind: kind, id: text('id'), value: v };
  }
  function dialog(title, body) { var d = $('#dialog'); d.innerHTML = '<h2 id="dialog-title">' + esc(title) + '</h2>' + body; if (!d.open) d.showModal(); d.scrollTop = 0; }
  // Shows exactly what will happen. Apply covers this text and nothing else.
  function review(c) {
    var p = api.plan(c), li = function (l, head) { return l.length ? '<p><b>' + head + '</b></p><ul>' + l.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : ''; };
    draft = { change: c, seen: Registry.seenText(c, p) };
    dialog(change(c), (c.uid ? '<p class="dim">Proposed by ' + esc(c.by) + ', ' + when(c.proposed_at) + '</p>' : '') + (c.reason ? '<p>' + esc(c.reason) + '</p>' : '') + (c.op === 'put' ? '<pre>' + esc(JSON.stringify(c.value, null, 1)) + '</pre>' : '') +
      li(p.errors.map(function (e) { return e.message; }), 'This cannot be applied') + li(p.effects, 'Also') + li(p.routes_added, 'Starts') + li(p.routes_removed, 'Stops') + (p.noop ? '<p>' + (c.op === 'delete' ? 'This is already gone.' : 'The registry already has this.') + '</p>' : p.ok && !p.routes_added.length && !p.routes_removed.length ? '<p>No change to who hears what.</p>' : '') +
      '<div id="errors" class="error" role="alert"></div><div class="row">' + (p.ok && !p.noop && c.state !== 'failed' ? btn(c.op === 'delete' ? 'Remove' : 'Apply', 'apply', '', true) : '') + (c.uid ? btn('Decline', 'decline', c.uid) : p.ok && !p.noop ? btn('Save for later', 'later') : '') + btn('Close', 'close') + '</div>');
  }
  async function working(fn) {
    var all = $('#dialog').querySelectorAll('button'), box = $('#errors');
    all.forEach(function (b) { b.disabled = true; }); if (box) box.textContent = 'Working…';
    try { said = await fn() || ''; $('#dialog').close(); }
    catch (e) {
      if (e.code === 'look_again' && draft.change) { review(api.state.changes.filter(function (c) { return c.uid === draft.change.uid; })[0] || draft.change); box = $('#errors'); }
      all.forEach(function (b) { b.disabled = false; }); if (box) box.textContent = e.message;
    }
    render();
  }
  var DO = {
    refresh: function () { said = ''; $('#message').textContent = 'Checking…'; refresh('Refresh'); },
    view: function (a) { view = a; said = ''; render(); },
    kind: function (a) { view = 'registry'; render(); document.getElementById('kind-' + a).scrollIntoView(); document.getElementById('add-' + a).focus(); },
    sort: function (a) { var p = a.split('|'), s = sorts[p[0]], i = Number(p[1]); sorts[p[0]] = { col: i, dir: s && s.col === i ? -s.dir : 1 }; render(); },
    add: function (a) { openForm(a); }, edit: function (a) { openForm.apply(null, a.split('|')); },
    remove: function (a) { var p = a.split('|'); review({ op: 'delete', kind: p[0], id: p[1] }); },
    fix: function (a) { var p = api.state.problems[Number(a)]; review(Object.assign({ reason: p.text }, p.fix)); },
    review: function (a) { review(api.state.changes.filter(function (c) { return c.uid === a; })[0]); },
    close: function () { $('#dialog').close(); },
    apply: function () { working(async function () { var c = draft.change; if (!c.uid) c = draft.change = (await api.propose(c, 'The owner')).change; await api.approve(c.uid, draft.seen); await api.check('After a change'); return 'Applied.'; }); },
    later: function () { working(async function () { var r = await api.propose(draft.change, 'The owner'); return r.change.local ? 'Kept until this page closes.' : 'Saved for later.'; }); },
    decline: function (a) { working(async function () { await api.decline(a); return 'Declined.'; }); },
    copy: async function () { var p = $('#prompt'), b = $('#copy-'); try { await navigator.clipboard.writeText(p.value); b.textContent = 'Copied'; } catch (e) { p.focus(); p.select(); } },
    install: async function () { try { await installs('POST'); } catch (e) { $('#message').textContent = 'Not added: ' + e.message; return; } refresh('Added'); },
    uninstall: async function () { if (!confirm('Remove Event Registry from My applets? Your event types and subscriptions stay as they are.')) return; try { await installs('DELETE'); } catch (e) { $('#message').textContent = 'Not removed: ' + e.message; return; } refresh('Removed'); }
  };
  document.addEventListener('click', function (ev) { var b = ev.target.closest('[data-do]'); if (b) { ev.preventDefault(); DO[b.dataset.do](b.dataset.arg); } });
  document.addEventListener('submit', async function (ev) {
    ev.preventDefault();
    if (ev.target.getAttribute('id') === 'form') {
      try { var c = readForm(ev.target), p = api.plan(c); if (!p.ok) { $('#errors').innerHTML = p.errors.map(function (e) { return esc(e.message); }).join('<br>'); return; } review(c); } catch (e) { $('#errors').textContent = e.message; }
    } else {
      said = 'Settings saved.';
      for (var k in Applet.SETTINGS) {
        var d = Applet.SETTINGS[k], el = document.getElementById('set-' + k), v = d.type === 'boolean' ? el.checked : d.type === 'integer' ? Number(el.value) : el.value;
        if (v !== api.state.settings[k]) try { await api.set(k, v); } catch (e) { said = 'Not saved: ' + e.message; break; }
      }
      document.activeElement.blur(); render(); refresh('Settings');
    }
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && !timer && api.state.settings.refresh_seconds) refresh('Timer', true); });
  // Another tab signed in, out or as someone else: nothing from the earlier account may stay.
  window.addEventListener('storage', function () { if (session() !== token) location.reload(); });
  window.addEventListener('resize', map);
  refresh('The page opened');
})();
