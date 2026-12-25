// Chef's Helper page: Cook (live), Kitchen, Setup and History. The same page on the cooking phone and elsewhere; the
// host adapter decides what this device can do.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var chef = null, host = null, snap = null, busy = false, dirty = false, filled = false, editing = null, painted = {}, polling = false;
  var FLOW_WORDS = { idle: 'Idle', on: 'On', busy: 'Working', trouble: 'Needs a look' };
  var NODE_WORDS = { ok: 'Working', unknown: 'Not checked', idle: 'Not in use', warn: 'Trouble', down: 'Not available' };
  var PHOTO_WORDS = { new: 'Not read', queued: 'Queued', reading: 'Reading', interrupted: 'Stopped half-way', failed: 'Not read: failed', done: 'Read' };
  var STAGE_WORDS = { gate: 'Session', capture: 'Frame', analyse: 'Look', record: 'Write', speak: 'Say' };
  var MARK_WORDS = { ok: 'done', busy: 'working', trouble: 'no answer', idle: 'idle', none: 'nothing to say', muted: 'muted' };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
  function clock(t) { return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function day(t) { return new Date(t).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }); }
  function ago(t) { var s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? s + ' seconds ago' : s < 3600 ? plural(Math.round(s / 60), 'minute') + ' ago' : clock(t); }
  function chip(state, word) { return '<span class="chip ' + state + '">' + esc(word) + '</span>'; }
  function say(text, bad) { $('message').textContent = text || ''; $('message').className = bad ? 'bad' : ''; }
  // Replaces a block only when it changed, and keeps opened details open.
  function paint(id, html) {
    if (painted[id] === html) return false;
    var el = $(id), open = [].map.call(el.querySelectorAll('details[open]'), function (d) { return d.id; });
    el.innerHTML = html; painted[id] = html;
    open.forEach(function (d) { if (d && $(d)) $(d).open = true; });
    return true;
  }

  // ---- Cook -----------------------------------------------------------------------------------------------------
  function drawLive(s) {
    $('live').dataset.state = s.state;
    var lines = '<p class="big">' + esc(s.label) + '</p>';
    if (s.on) {
      lines += '<p class="sub">Ends by ' + clock(s.ends_at) + ' · ' + (s.camera === 'front' ? 'front' : 'rear') + ' camera' + (s.muted ? ' · tips muted' : '') + '</p>';
      if (s.last_check && s.state !== 'stalled') lines += '<p class="seen">' + esc(s.last_check.action || (s.last_check.cooking ? 'Cooking' : 'No cooking yet')) + '</p><p class="sub">Checked ' + ago(s.last_check.at) + '</p>';
      else if (s.state === 'stalled') lines += '<p class="seen">' + esc(s.last_problem ? s.last_problem.text : 'Check that Bridgit is on and the phone is online.') + '</p>' + (s.last_check ? '<p class="sub">Last check ' + ago(s.last_check.at) + '</p>' : '');
      else lines += '<p class="sub">The first check takes a few seconds.</p>';
    } else if (s.blockers.length) lines += '<ul>' + s.blockers.map(function (b) { return '<li>' + esc(b.label) + ': ' + esc(b.why) + '</li>'; }).join('') + '</ul>';
    else lines += '<p class="sub">' + (host.can.start ? 'Face the phone at your worktop, then start.' : 'Start on the cooking phone.') + '</p>';
    paint('state', lines);
    var p = host.preview(), show = !!(p && s.on && p.camera === s.camera && p.started_at === s.started_at && Date.now() - p.at < 45000 && /^data:image\/jpeg;base64,/.test(p.image));
    $('preview').hidden = !show;
    if (show) $('preview').src = p.image; else $('preview').removeAttribute('src');
    $('start').hidden = s.on; $('start').disabled = busy || !host.owner || !host.can.start || s.blockers.length > 0;
    $('stop').hidden = !(s.on || s.state === 'expired'); $('stop').disabled = !host.owner; // never waits for other work
    $('mute').disabled = busy || !host.owner || !s.settings_id; $('mute').textContent = s.muted ? 'Unmute tips' : 'Mute tips'; $('mute').setAttribute('aria-pressed', String(s.muted));
    paint('tip', s.last_tip ? '<div class="tip"><b>' + esc(s.last_tip.text) + '</b><span>Tip, ' + ago(s.last_tip.at) + '</span></div>' : '');
  }
  function place(id) {
    var n = snap.topology.nodes.filter(function (x) { return x.id === id.split('.')[0]; })[0], part = id.split('.')[1];
    return n.role_label + (part ? ', ' + n.parts.filter(function (x) { return x.id === part; })[0].label.toLowerCase() : '');
  }
  function drawFlows(flows) {
    paint('flows', flows.map(function (f) {
      var d = Orchestration.FLOWS.filter(function (x) { return x.id === f.id; })[0];
      var stages = f.stages ? '<ol class="stages">' + f.stages.map(function (x) { return '<li class="' + x.mark + '">' + STAGE_WORDS[x.id] + '<span class="sr">: ' + MARK_WORDS[x.mark] + '</span></li>'; }).join('') + '</ol>' : '';
      var list = [];
      d.steps.forEach(function (st) { (st.stages || [st]).forEach(function (x) { list.push({ label: x.label, on: x.runs_on, does: x.does, fail: x.on_failure, when: x.only_when }); }); });
      return '<details class="flow" id="flow-' + f.id + '"><summary><b>' + esc(f.name) + '</b>' + chip(f.state, FLOW_WORDS[f.state]) + '<small>' + esc(f.why) + '</small></summary>' + stages +
        '<div class="steps"><p>' + esc(f.trigger) + '</p><ol>' + list.map(function (x) {
          return '<li>' + esc(x.label) + (x.when ? ', if ' + esc(x.when) : '') + '<i>' + esc(place(x.on)) + '</i>' + (x.does ? '<i>' + esc(x.does) + '</i>' : '') + (x.fail ? '<i>If it fails: ' + esc(x.fail) + '</i>' : '') + '</li>';
        }).join('') + '</ol>' + (d.steps[0].stages ? '<p>If a check fails: ' + esc(d.steps[0].on_failure) + '</p>' : '') + '</div></details>';
    }).join(''));
  }
  function nodeBox(n, root) {
    var parts = n.parts.length ? '<ul class="parts">' + n.parts.map(function (p) {
      var word = p.status === 'ok' ? 'Working' : NODE_WORDS[p.status];
      return '<li><b>' + esc(p.label) + (p.using ? ': ' + esc(p.using) : '') + '</b>' + esc(word) + (p.required ? '' : ' · optional') + '</li>';
    }).join('') + '</ul>' : '';
    return '<div class="node' + (root ? ' root' : '') + '"><header><b>' + esc(n.label) + '</b>' + chip(n.status, n.here && n.status !== 'down' ? 'You are here' : NODE_WORDS[n.status]) + '</header><p>' + esc(n.role) + '</p>' +
      (n.why && !n.here && n.status !== 'idle' ? '<p class="why">' + esc(n.why) + '</p>' : '') + (n.required ? '' : '<p>Optional. Without it: ' + esc(n.without || '') + '</p>') + parts + '</div>';
  }
  function drawMap(t) {
    var node = {}, link = {}; t.nodes.forEach(function (n) { node[n.id] = n; }); t.links.forEach(function (l) { link[l.id] = l; });
    function branch(l, id, inner) { return '<div class="branch ' + link[l].status + '"><p class="via">' + esc(link[l].over) + '</p>' + nodeBox(node[id]) + (inner || '') + '</div>'; }
    paint('map', '<div class="map">' + nodeBox(node.cooking_phone, true) + '<div class="branches">' + branch('analysis', 'kitchen_analysis') + branch('sync', 'portal_copy', branch('view', 'viewer')) + branch('control', 'agent') + '</div></div>');
  }

  // ---- Kitchen --------------------------------------------------------------------------------------------------
  function drawKitchen(k) {
    var batch = host.batch(), running = !!(batch && batch.running), on = snap.session.on;
    $('photo-hint').textContent = !host.can.photograph ? 'Take photos on the cooking phone.' : on ? 'Stop the session to use the camera for photos.' : 'Take several photos of each area.';
    [].forEach.call($('areas').children, function (b) { b.disabled = busy || on || !host.can.photograph; });
    $('read').disabled = busy || running || !host.owner || !k.unread || (host.can.scan && on);
    $('read').textContent = running ? 'Reading ' + (batch.done || 0) + ' of ' + batch.total : k.unread ? 'Read ' + plural(k.unread, 'photo') : 'Read kitchen photos';
    var list = chef.photos(), open = list.filter(function (p) { return p.state !== 'done'; }), done = list.length - open.length;
    paint('photos', list.length ? '<ul class="rows">' + open.slice(0, 30).map(function (p) {
      return '<li><span>' + esc(p.area || 'Kitchen') + '<small>' + ago(p.at) + '</small></span>' + chip(p.state === 'failed' || p.state === 'interrupted' ? 'trouble' : p.state === 'new' ? '' : 'busy', PHOTO_WORDS[p.state]) + '</li>';
    }).join('') + (done ? '<li><span>' + plural(done, 'photo') + ' read</span></li>' : '') + '</ul>' : '<p class="empty">No photos yet. Start with your fridge.</p>');
    var groups = Chef.AREAS.map(function (a) { return [a, chef.rows.ingredients.filter(function (r) { return (r.values.category || 'Cupboard') === a; })]; }).filter(function (g) { return g[1].length; });
    paint('ingredients', groups.length ? groups.map(function (g) {
      return '<h3>' + g[0] + '</h3><ul class="rows">' + g[1].map(function (r) {
        return '<li><button data-ingredient="' + esc(r.id) + '"' + (host.owner ? '' : ' disabled') + '><span>' + esc(r.values.label || 'Ingredient') + (r.values.note ? '<small>' + esc(r.values.note) + '</small>' : '') + '</span>' + (host.owner ? '<em>Edit</em>' : '') + '</button></li>';
      }).join('') + '</ul>';
    }).join('') : '<p class="empty">Ingredients appear here as photos are read.</p>');
  }

  // ---- Setup ----------------------------------------------------------------------------------------------------
  function drawSetup(s) {
    if (!dirty && (!filled || painted.goals !== s.goals.join(';'))) {
      [].forEach.call(document.querySelectorAll('#goals input'), function (i) { i.checked = s.goals.indexOf(i.value) >= 0; });
      $('other').value = s.goals.filter(function (g) { return Chef.GOALS.indexOf(g) < 0; }).join('; ');
      filled = true; painted.goals = s.goals.join(';');
    }
    var off = !host.owner || (!s.settings_id && !host.can.start);
    [].forEach.call(document.querySelectorAll('#goals input, #other'), function (i) { i.disabled = off; });
    $('save-goals').disabled = off || busy;
    [].forEach.call(document.querySelectorAll('#camera input'), function (i) { i.disabled = off || busy; if (!busy) i.checked = i.value === s.camera; });
    $('speak').disabled = off || busy; if (!busy) $('speak').checked = !s.muted;
    var rows = [], phone = snap.topology.nodes[0];
    phone.parts.concat(snap.topology.nodes.slice(1).filter(function (n) { return n.required; })).forEach(function (p) {
      rows.push('<li><span>' + esc(p.label) + '<small>' + esc(p.why || p.runs || p.role) + '</small></span>' + chip(p.status, NODE_WORDS[p.status]) + '</li>');
    });
    var k = snap.kitchen;
    rows.push('<li><span>Ingredients<small>' + (k.ingredients ? plural(k.ingredients, 'ingredient') + ' known.' : 'Optional. Tips use what the camera sees until you add photos.') + '</small></span></li>');
    paint('checklist', '<ul class="rows">' + rows.join('') + '</ul>');
  }

  // ---- History --------------------------------------------------------------------------------------------------
  function drawHistory() {
    var list = chef.history();
    paint('sessions', list.length ? list.map(function (h) {
      return '<div class="session"><b>' + esc(day(h.started_at)) + ', ' + clock(h.started_at) + (h.ended_at ? ' to ' + clock(h.ended_at) : '') + '</b><p>' + esc(h.how) + '. ' + plural(h.checks, 'check') + ', cooking seen in ' + h.cooking_checks +
        (h.problems ? ', ' + plural(h.problems, 'problem') : '') + '.' + (h.goals.length ? ' Goals: ' + esc(h.goals.join(', ')) + '.' : '') + '</p>' +
        (h.tips.length ? '<ol>' + h.tips.map(function (t) { return '<li><time>' + clock(t.at) + '</time><span>' + esc(t.text) + '</span></li>'; }).join('') + '</ol>' : '') + '</div>';
    }).join('') : '<p class="empty">No sessions yet.</p>');
  }

  function draw() {
    if (!snap) return;
    $('where').textContent = host.where() + (host.owner ? '' : ' You can look, not change.');
    drawLive(snap.session); drawFlows(snap.flows); drawMap(snap.topology); drawKitchen(snap.kitchen); drawSetup(snap.session); drawHistory();
  }
  async function refresh() {
    if (polling || !chef) return;
    polling = true;
    try { snap = await chef.load(); if ($('message').dataset.net) { delete $('message').dataset.net; say(''); } draw(); }
    catch (e) { $('message').dataset.net = '1'; say(e.message, true); }
    finally { polling = false; }
  }
  async function act(fn, free) {
    if (busy && !free) return;
    if (!free) busy = true;
    delete $('message').dataset.net; say(''); draw();
    try { var r = await fn(); if (r) { snap = r.state; say(r.message); } }
    catch (e) { say(e.message, true); }
    finally { if (!free) busy = false; snap = chef.snapshot(); draw(); }
  }

  // ---- controls -------------------------------------------------------------------------------------------------
  function show(id) {
    ['cook', 'kitchen', 'setup', 'history'].forEach(function (x) {
      var on = x === id; $(x).hidden = !on; $('tab-' + x).setAttribute('aria-selected', String(on)); $('tab-' + x).tabIndex = on ? 0 : -1;
    });
  }
  var tabs = [].slice.call(document.querySelectorAll('.tabs button'));
  tabs.forEach(function (b, i) {
    b.onclick = function () { show(b.getAttribute('aria-controls')); };
    b.onkeydown = function (e) { var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { var n = tabs[(i + d + tabs.length) % tabs.length]; n.click(); n.focus(); } };
  });
  $('goals').insertAdjacentHTML('beforeend', Chef.GOALS.map(function (g) { return '<label><input type="checkbox" value="' + esc(g) + '"> <span>' + esc(g.charAt(0).toUpperCase() + g.slice(1)) + '</span></label>'; }).join(''));
  $('goals-form').oninput = function () { dirty = true; };
  function chosen() { return [].map.call(document.querySelectorAll('#goals input:checked'), function (i) { return i.value; }).concat($('other').value.split(';')); }
  $('goals-form').onsubmit = function (e) { e.preventDefault(); act(async function () { var r = await chef.configure({ goals: chosen() }); dirty = false; return r; }); };
  // Unsaved goals go with the start, so what is on the screen is what the session uses.
  $('start').onclick = function () { act(async function () { var r = await chef.start(dirty ? { goals: chosen() } : {}); dirty = false; return r; }); };
  $('stop').onclick = function () { act(function () { return chef.stop(); }, true); };
  $('mute').onclick = function () { act(function () { return chef.mute(!snap.session.muted); }); };
  $('speak').onchange = function () { var on = $('speak').checked; act(function () { return chef.mute(!on); }); };
  $('camera').onchange = function (e) { var v = e.target.value; act(function () { return chef.configure({ camera: v }); }); };
  $('areas').onclick = function (e) { var a = e.target.getAttribute('data-area'); if (a) act(function () { return chef.photograph(a); }); };
  $('read').onclick = function () { act(function () { return chef.read(); }); };
  $('ingredients').onclick = function (e) {
    var b = e.target.closest('[data-ingredient]'); if (!b) return;
    var r = chef.rows.ingredients.filter(function (x) { return x.id === b.getAttribute('data-ingredient'); })[0]; if (!r) return;
    editing = r.id; $('edit-label').value = r.values.label || ''; $('edit-category').value = r.values.category || 'Cupboard'; $('edit-note').value = r.values.note || ''; $('edit-message').textContent = '';
    $('edit').showModal();
  };
  $('edit-cancel').onclick = function () { $('edit').close(); };
  async function finish(fn) { try { var r = await fn(); $('edit').close(); snap = r.state; say(r.message); draw(); } catch (e) { $('edit-message').textContent = e.message; } }
  $('edit-form').onsubmit = function (e) { e.preventDefault(); finish(function () { return chef.correct(editing, { label: $('edit-label').value, category: $('edit-category').value, note: $('edit-note').value }); }); };
  $('edit-remove').onclick = function () { finish(function () { return chef.forget(editing); }); };

  (async function () {
    try {
      host = await PhoneHost.connect() || await WebHost.connect(new URLSearchParams(location.search).get('phone'));
      if (!host) throw new Error('Chef’s Helper isn’t on any of your devices yet. Install it in Bridgit on the phone you cook with.');
    } catch (e) { $('where').textContent = ''; document.querySelector('main').hidden = true; document.querySelector('.tabs').hidden = true; say(e.message, true); return; }
    chef = Chef.create(host);
    await refresh();
    setInterval(function () { if (!document.hidden) refresh(); }, host.kind === 'phone' ? 2500 : 10000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
  })();
})();
