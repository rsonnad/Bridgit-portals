// Flora UI — host-agnostic. Talks to storage, camera and assessment only
// through `Host` (host-bridgit.js or host-web.js). Needs Flora, Rx, Diagrams,
// SEED, SPACES globals.
(function () {
  'use strict';
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); };
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtDay(iso) { if (!iso) return ''; var d = new Date(String(iso).length === 10 ? iso + 'T12:00:00' : iso); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
  var NOTE_PH = 'Describe all nurturing actions — watered, misted, rotated, fed…';
  var rows = { flora: [], flora_photos: [], flora_care_log: [], flora_location_history: [] };
  var S = null, room = '', busy = false;
  // This person's last-interacted room (read back from the shared care log at boot),
  // fixed for the visit so lists don't jump while they work. null = standard order.
  var firstRoom = null;
  var spaceName = function (id) { var s = S && S.spaces.filter(function (x) { return x.id === id; })[0]; return s ? s.name : ''; };
  function roomName(p) { return spaceName(p.space_id) || 'Unassigned'; }
  function plantName(p) { return p.name || 'New plant · ' + fmtDay(p.created_at); }
  // "Bromeliad — Unassigned", "Monstera — Living Room": card titles and the Care notes dropdown
  function plantLabel(p) { return plantName(p) + ' — ' + roomName(p); }

  // ---- rooms / chips --------------------------------------------------------
  var CHIPS = [['Dining', /^Dining Room$/], ['Living', /^Living Room$/], ['Kitchen', /^Kitchen$/], ['Master', /^Master/], ['Skyloft', /^Skyloft/]];
  function chipOf(p) {
    var n = spaceName(p.space_id);
    if (!n) return 'Unassigned';
    for (var i = 0; i < CHIPS.length; i++) if (CHIPS[i][1].test(n)) return CHIPS[i][0];
    return n;
  }
  function renderChips() {
    var extra = [];
    S.plants.forEach(function (p) { var c = chipOf(p); if (CHIPS.every(function (x) { return x[0] !== c; }) && c !== 'Unassigned' && extra.indexOf(c) < 0) extra.push(c); });
    extra.sort();
    var rooms = CHIPS.map(function (c) { return c[0]; }).concat(extra);
    if (S.plants.some(function (p) { return !p.space_id; })) rooms.push('Unassigned');
    if (firstRoom != null) { // the person's last room leads
      var f = chipOf({ space_id: firstRoom || null }), at = rooms.indexOf(f);
      if (at > 0) { rooms.splice(at, 1); rooms.unshift(f); }
    }
    var all = [['', 'All rooms']].concat(rooms.map(function (c) { return [c, c]; }));
    $('#chips').innerHTML = all.map(function (c) {
      var n = c[0] ? S.plants.filter(function (p) { return chipOf(p) === c[0]; }).length : S.plants.length;
      return '<button type="button" class="chip' + (room === c[0] ? ' on' : '') + '" data-room="' + esc(c[0]) + '">' + esc(c[1]) + (n ? ' <i>' + n + '</i>' : '') + '</button>';
    }).join('');
  }

  // ---- status ---------------------------------------------------------------
  function setStatus(el, results) {
    if (!el) return;
    if (typeof results === 'string') { el.textContent = results; el.className = 'st'; return; }
    var bad = results.filter(function (r) { return r.state !== 'saved'; });
    el.className = 'st ' + (bad.length ? 'warn' : 'ok');
    el.textContent = bad.length ? bad[0].message : results[0].message;
    renderStatusLine();
  }
  function renderStatusLine() { var s = Host.statusLine(); $('#status').textContent = s.text; $('#status').className = 'statusline ' + (s.ok ? 'ok' : 'warn'); }

  // ---- writes: every record goes through here -------------------------------
  async function write(recs) {
    var out = [];
    for (var i = 0; i < recs.length; i++) {
      rows[recs[i].table].push(recs[i].row);
      out.push(await Host.insert(recs[i]));
    }
    refold();
    return out;
  }
  function refold() { S = Flora.fold(SEED, rows, SPACES, { firstRoom: firstRoom }); }
  function seedMatch(p) {
    if (p.seed) return p.seed;
    if (!p.name && !p.species) return null;
    return SEED.plants.filter(function (s) { return (p.name && s.name.toLowerCase() === String(p.name).toLowerCase()) || (p.species && s.species === p.species); })[0] || null;
  }
  function currentGeneral(p) { var m = seedMatch(p); p.base_general = m ? m.general_notes : ''; return Rx.general(p); }
  function currentOngoing(p) { return p.ongoing_care || Rx.ongoing(p, spaceName(p.space_id), p.last_findings, p.checked); }
  // Reassessment writes Ongoing care only; General notes are never touched here.
  async function recompute(p, reason, findings, before) {
    var fresh = S.byId[p.id], f = findings || fresh.last_findings;
    if (before == null) before = currentOngoing(fresh);
    var text = Rx.ongoing(fresh, spaceName(fresh.space_id), f, fresh.checked);
    if (text === before && !fresh.rx_pending) return [];
    return write([Flora.make.log(fresh, 'ongoing_care', null, { details: { text: text, previous: before, reason: reason, findings: f } }, ctx())]);
  }
  // Who is acting: the host's signed-in person, else a stable id for this device.
  // (Only the id lives on the device; the interactions themselves are shared care-log rows.)
  function me() {
    var w = Host.who(); if (w) return w;
    try {
      var k = localStorage.getItem('flora.user.v1');
      if (!k) { k = 'device:' + Flora.uuid(); localStorage.setItem('flora.user.v1', k); }
      return k;
    } catch (e) { return null; }
  }
  function ctx() { return { by: me() }; }

  // ---- photo ----------------------------------------------------------------
  function pickPhoto() {
    if (Host.capture) return Host.capture();
    return new Promise(function (resolve, reject) {
      var inp = $('#filepick'); inp.value = '';
      inp.onchange = function () { var f = inp.files && inp.files[0]; if (!f) return resolve(null); Host.fromFile(f).then(resolve, reject); };
      inp.click();
    });
  }
  function setImg(img, url) {
    if (!url) { img.removeAttribute('src'); return; }
    var s = Host.src(url);
    if (s && typeof s.then === 'function') s.then(function (v) { if (v) img.src = v; }, function () {}); else img.src = s;
  }

  async function addPhoto(p, stEl, source) {
    var url;
    try { url = await pickPhoto(); } catch (e) { return setStatus(stEl, 'Photo not taken: ' + e.message); }
    if (!url) return;
    setStatus(stEl, 'Saving photo…');
    var res = await write([
      Flora.make.photo(p, url, source || 'user', ctx()),
      Flora.make.log(p, 'photo', 'Photo of current plant state', { photo_url: url }, ctx()),
      Flora.make.log(p, 'reassess_requested', 'New photo — reassess the Ongoing care plan', null, ctx())
    ]);
    renderCard(p.id); renderTop();
    setStatus(stEl, res);
    await reassess(S.byId[p.id], url, stEl, res);
  }
  async function reassess(p, url, stEl, prior) {
    var look = null;
    try { look = await Host.assess(url, p, 'health'); } catch (e) { look = { error: e.message }; }
    if (!look || look.error) {
      $('.rxpending', cardEl(p.id)).textContent = 'Reassessment requested' + (look && look.error ? ' — assessor error: ' + look.error : ' — no photo assessor on this host yet');
      return;
    }
    var findings = Rx.findingsFromLabels(look.labels);
    var serious = findings.some(function (f) { return /drooping|pests|leaf_drop/.test(f); });
    var health = findings.length ? (serious ? 'problem' : 'watch') : 'healthy';
    var res = await write([Flora.make.log(p, 'checked', findings.length ? 'Photo check: ' + look.labels.join(', ') : 'Photo check: nothing wrong seen',
      { problem_flag: health === 'problem', photo_url: url, details: { health: health, findings: findings, labels: look.labels, by: look.model || null } }, ctx())]);
    res = res.concat(await recompute(S.byId[p.id], 'new photo', findings));
    renderCard(p.id);
    setStatus(cardEl(p.id) ? $('.st', cardEl(p.id)) : stEl, (prior || []).concat(res));
  }

  // ---- care notes + watering -------------------------------------------------
  // A watering is recorded only when the person ticks "Watered": its own 'watered' row.
  function noteRecords(p, text, watered) {
    var recs = [];
    if (text) recs.push(Flora.make.log(p, 'note', text, null, ctx()));
    if (watered) recs.push(Flora.make.log(p, 'watered', 'Watered', null, ctx()));
    return recs;
  }
  // Only from recorded waterings (fold of 'watered' rows) — never a photo, note or seed date.
  function lastWatered(p) { return 'Last watered: ' + (p.last_watered_on ? fmtDay(p.last_watered_on) : 'not known'); }

  // ---- cards ----------------------------------------------------------------
  function cardEl(id) { return $('.card[data-id="' + id + '"]'); }
  // Change a plant's room — from the card's Room select or the Space select under "Space · light ·
  // watering · history" (same field, same records): a flora_location_history 'moved' row (from/to),
  // the light note cleared, Ongoing care re-tuned; then every list re-groups.
  async function moveTo(id, to) {
    var p = S.byId[id]; to = to || null;
    if ((p.space_id || null) === to) return;
    var before = currentOngoing(p), recs = [Flora.make.move(p, to, ctx())];
    // a move is a new placement: the old light note no longer applies (kept in the log)
    if (p.light_note) recs.push(Flora.make.log(p, 'light_note', 'Light note cleared — plant moved', { details: { light_note: '', reason: 'moved' } }, ctx()));
    var res = await write(recs);
    res = res.concat(await recompute(S.byId[id], 'moved to ' + (spaceName(to) || 'unassigned'), null, before));
    renderAll(); setStatus($('.st', cardEl(id)), res);
  }
  function spaceOptions(sel) {
    return '<option value="">Unassigned</option>' + S.spaces.map(function (s) { return '<option value="' + s.id + '"' + (s.id === sel ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('');
  }
  function cardHtml(p) {
    var latest = p.photos[p.photos.length - 1];
    var name = plantName(p), done = p.ongoing_done;
    var water = '<option value="">—</option>' + Object.keys(Flora.WATER_WORDS).map(function (k) { return '<option value="' + k + '"' + (k === p.water_frequency ? ' selected' : '') + '>' + Flora.WATER_WORDS[k] + '</option>'; }).join('');
    var LBL = { prescription: 'Prescription updated', ongoing_care: 'Ongoing care updated', general_notes: 'General notes updated' };
    var hist = p.log.filter(function (l) { return l.action !== 'selected'; }).reverse().slice(0, 30).map(function (l) {
      var t = l.action === 'moved' ? 'Moved to ' + (spaceName(l.to) || 'Unassigned')
        : l.action === 'ongoing_completed' ? 'Ongoing care completed (' + fmtDay((l.details || {}).completed_on || l.at) + ')'
        : LBL[l.action] ? LBL[l.action] + ' (' + esc((l.details || {}).reason || '') + ')' : esc(l.note || l.action);
      return '<li><time>' + fmtDay(l.at) + '</time> ' + t + '</li>';
    }).join('');
    var health = p.health_status && p.health_status !== 'unknown' ? '<span class="pill ' + p.health_status + '">' + { healthy: 'Healthy', watch: 'Watch', problem: 'Problem' }[p.health_status] + '</span>' : '';
    return '<article class="card" data-id="' + p.id + '">' +
      '<div class="hero"><img alt="' + esc(name) + '">' +
        (p.photos.length >= 3 ? '<button type="button" class="play" aria-label="Play timelapse">▶</button>' : '') +
        '<button type="button" class="snap" aria-label="Add photo of this plant">📷</button>' +
        (p.photos.length > 1 ? '<span class="count">' + p.photos.length + ' photos</span>' : '') + '</div>' +
      '<div class="body">' +
        '<div class="titlerow"><h3>' + esc(name) + '<span class="roomname"> — ' + esc(roomName(p)) + '</span></h3>' + health + '<button type="button" class="learn">Learn More</button></div>' +
        (p.headline ? '<p class="headline">' + esc(p.headline) + '</p>' : '') +
        '<label class="roomrow">Room<select class="roomsel" aria-label="Room for ' + esc(name) + '">' + spaceOptions(p.space_id) + '</select></label>' +
        '<div class="rx">' +
          '<section class="oc"><b>Ongoing care</b><p class="octext">' + esc(currentOngoing(p)) + '</p>' +
            '<p class="lastwater">' + lastWatered(p) + '</p>' + (p.next_water_due_on ? '<p class="wmeta">Next due ' + fmtDay(p.next_water_due_on) + '</p>' : '') +
            '<p class="rxpending">' + (p.rx_pending ? 'Reassessment requested' : '') + '</p>' +
            // ticked + Save (the Care notes Save below) records it; a newer photo / Ongoing care clears it
            '<div class="done"><label class="wcheck"><input type="checkbox" class="completed"' + (done ? ' checked disabled' : '') + '> Completed</label>' +
              '<span class="donedate"' + (done ? ' data-on="' + esc(done.on) + '"' : '') + '>' + (done ? 'Completed: ' + fmtDay(done.on) : '') + '</span>' +
              '<span class="donehint">' + (done ? '' : 'Tick, then Save below') + '</span></div></section>' +
          '<section class="gn"><div class="gnhead"><b>General notes</b><button type="button" class="gnedit ghost">Edit</button></div><p class="gntext">' + esc(currentGeneral(p)) + '</p>' +
            '<div class="gnbox" hidden><textarea class="gnin" rows="4" aria-label="General notes"></textarea><div class="row"><button type="button" class="gnsave" disabled>Save</button></div></div></section>' +
        '</div>' +
        '<div class="notebox"><textarea class="care" rows="2" placeholder="' + NOTE_PH + '" aria-label="Describe all nurturing actions"></textarea>' +
          '<div class="row"><label class="wcheck"><input type="checkbox" class="watered"> 💧 Watered</label><button type="button" class="save" disabled>Save</button><button type="button" class="photo">📷 Photo</button></div></div>' +
        '<div class="st"></div>' +
        '<div class="sym"><b>Symptoms</b><ul>' + p.symptoms.slice().reverse().map(function (s) {
          return '<li><time>' + fmtDay(s.at) + '</time> ' + esc(s.note) + (s.photo_url ? '<img class="symimg" data-src="' + esc(s.photo_url) + '" alt="Symptom photo">' : '') + '</li>'; }).join('') + '</ul>' +
          '<div class="row"><input class="symtext" type="text" placeholder="Symptom" aria-label="Symptom"><button type="button" class="symphoto" aria-label="Symptom photo">📷</button><button type="button" class="symadd" disabled>Add</button></div>' +
          '<img class="sympreview" hidden alt=""></div>' +
        '<details><summary>Space · light · watering · history</summary>' +
          '<label>Space<select class="space">' + spaceOptions(p.space_id) + '</select></label>' +
          '<label>Light<div class="row"><input class="light" type="text" value="' + esc(p.light_note || '') + '" placeholder="Window distance, which way it faces"><button type="button" class="lightsave" disabled>Set</button></div></label>' +
          '<label>Water<select class="waterfreq">' + water + '</select></label>' +
          '<label>Remind<div class="row"><input class="remind" type="email" value="' + esc(p.remind_email || '') + '" placeholder="Email"><button type="button" class="remindsave" disabled>Set</button></div></label>' +
          (p.notes.length ? '<b>Care notes</b><ul>' + p.notes.slice().reverse().map(function (n) { return '<li><time>' + fmtDay(n.at) + '</time> ' + esc(n.note) + '</li>'; }).join('') + '</ul>' : '') +
          '<b>History</b><ul class="hist">' + (hist || '<li>Nothing yet</li>') + '</ul>' +
        '</details>' +
      '</div></article>';
  }
  function wireCard(el) {
    var id = el.dataset.id, P = function () { return S.byId[id]; }, st = $('.st', el), symPhoto = null;
    var p = P(); setImg($('.hero img', el), p.photos.length ? p.photos[p.photos.length - 1].photo_url : null);
    $$('.symimg', el).forEach(function (im) { setImg(im, im.dataset.src); });
    var care = $('.care', el), save = $('.save', el), wbox = $('.watered', el);
    // Ongoing care "Completed": the date is stamped when ticked (local day), kept only on screen
    // until this card's Save writes the 'ongoing_completed' row (with or without a note).
    var cbox = $('.completed', el), cdate = $('.donedate', el), chint = $('.donehint', el), doneOn = null;
    function pendingDone() { return !P().ongoing_done && cbox.checked && doneOn; }
    function canSave() { save.disabled = !care.value.trim() && !wbox.checked && !pendingDone(); }
    care.addEventListener('input', canSave); wbox.addEventListener('change', canSave);
    cbox.addEventListener('change', function () {
      if (P().ongoing_done) return;
      doneOn = cbox.checked ? Flora.today() : null;
      cdate.textContent = doneOn ? 'Completed: ' + fmtDay(doneOn) : '';
      if (doneOn) cdate.dataset.on = doneOn; else delete cdate.dataset.on;
      chint.textContent = doneOn ? 'not saved yet — press Save' : 'Tick, then Save below';
      canSave();
    });
    save.addEventListener('click', async function () {
      var recs = noteRecords(P(), care.value.trim(), wbox.checked);
      if (pendingDone()) recs.push(Flora.make.completed(P(), doneOn, ctx()));
      if (!recs.length) return; save.disabled = true;
      var res = await write(recs);
      care.value = ''; wbox.checked = false; doneOn = null; refreshCard(id, res);
    });
    $('.roomsel', el).addEventListener('change', function (e) { moveTo(id, e.target.value); });
    var gnedit = $('.gnedit', el), gnbox = $('.gnbox', el), gnin = $('.gnin', el), gnsave = $('.gnsave', el);
    gnedit.addEventListener('click', function () { gnbox.hidden = !gnbox.hidden; if (!gnbox.hidden) { gnin.value = currentGeneral(P()); gnin.focus(); } });
    gnin.addEventListener('input', function () { gnsave.disabled = !gnin.value.trim() || gnin.value.trim() === currentGeneral(P()); });
    gnsave.addEventListener('click', async function () {
      var t = gnin.value.trim(); if (!t) return; gnsave.disabled = true;
      var res = await write([Flora.make.log(P(), 'general_notes', 'General notes edited', { details: { text: t, previous: currentGeneral(P()), reason: 'edited' } }, ctx())]);
      refreshCard(id, res);
    });
    $('.photo', el).addEventListener('click', function () { addPhoto(P(), st); });
    $('.snap', el).addEventListener('click', function () { addPhoto(P(), st); });
    var play = $('.play', el); if (play) play.addEventListener('click', function () { timelapse(P()); });
    $('.learn', el).addEventListener('click', function () { learnMore(P()); });
    var symtext = $('.symtext', el), symadd = $('.symadd', el), prev = $('.sympreview', el);
    symtext.addEventListener('input', function () { symadd.disabled = !symtext.value.trim(); });
    $('.symphoto', el).addEventListener('click', async function () {
      try { symPhoto = await pickPhoto(); } catch (e) { return setStatus(st, 'Photo not taken: ' + e.message); }
      if (symPhoto) { prev.hidden = false; setImg(prev, symPhoto); }
    });
    symadd.addEventListener('click', async function () {
      var t = symtext.value.trim(); if (!t) return; symadd.disabled = true;
      var res = await write([Flora.make.log(P(), 'problem', t, { problem_flag: true, photo_url: symPhoto }, ctx())]);
      symPhoto = null; refreshCard(id, res);
    });
    $('.space', el).addEventListener('change', function (e) { moveTo(id, e.target.value); });
    var light = $('.light', el), lightsave = $('.lightsave', el);
    light.addEventListener('input', function () { lightsave.disabled = light.value.trim() === (P().light_note || ''); });
    lightsave.addEventListener('click', async function () {
      var before = currentOngoing(P());
      var res = await write([Flora.make.log(P(), 'light_note', light.value.trim(), { details: { light_note: light.value.trim() } }, ctx())]);
      res = res.concat(await recompute(P(), 'light note set', null, before));
      refreshCard(id, res);
    });
    $('.waterfreq', el).addEventListener('change', async function (e) {
      var res = await write([Flora.make.log(P(), 'settings', 'Watering: ' + (Flora.WATER_WORDS[e.target.value] || 'not set'), { details: { water_frequency: e.target.value || null } }, ctx())]);
      refreshCard(id, res);
    });
    var remind = $('.remind', el), remindsave = $('.remindsave', el);
    remind.addEventListener('input', function () { remindsave.disabled = !remind.checkValidity() || remind.value.trim() === (P().remind_email || ''); });
    remindsave.addEventListener('click', async function () {
      var res = await write([Flora.make.log(P(), 'settings', 'Reminder email set', { details: { remind_email: remind.value.trim() || null } }, ctx())]);
      refreshCard(id, res);
    });
  }
  function refreshCard(id, res) { renderCard(id); setStatus($('.st', cardEl(id)), res); }
  function renderCard(id) {
    var old = cardEl(id); if (!old) return renderAll();
    var open = $('details', old).open;
    var tmp = document.createElement('div'); tmp.innerHTML = cardHtml(S.byId[id]);
    var el = tmp.firstChild; old.replaceWith(el); $('details', el).open = open; wireCard(el);
  }
  function renderList() {
    var list = S.plants.filter(function (p) { return !room || chipOf(p) === room; }), html = '', last = null;
    list.forEach(function (p) {
      var g = spaceName(p.space_id) || 'Unassigned';
      if (g !== last) { html += '<h2 class="roomhead">' + esc(g) + '</h2>'; last = g; }
      html += cardHtml(p);
    });
    $('#plants').innerHTML = html || '<p class="empty">No plants here yet.</p>';
    $$('#plants .card').forEach(wireCard);
  }
  function renderTop() {
    var sel = $('#qnPlant'), cur = sel.value, groups = {}, order = [];
    Flora.groups(S.plants).forEach(function (g) { var n = spaceName(g.key) || 'Unassigned'; groups[n] = g.plants; order.push(n); });
    sel.innerHTML = '<option value="">— Which plant? —</option>' + order.map(function (g) {
      return '<optgroup label="' + esc(g) + '">' + groups[g].map(function (p) { return '<option value="' + p.id + '">' + esc(plantLabel(p)) + '</option>'; }).join('') + '</optgroup>';
    }).join('');
    sel.value = cur;
  }
  function renderAll() { renderChips(); renderTop(); renderList(); renderStatusLine(); }

  // ---- top quick note + CTA -------------------------------------------------
  function wireTop() {
    var sel = $('#qnPlant'), txt = $('#qnText'), save = $('#qnSave'), st = $('#qnStatus'), wbox = $('#qnWatered');
    txt.placeholder = NOTE_PH;
    function canSave() { save.disabled = !txt.value.trim() && !wbox.checked; }
    txt.addEventListener('input', canSave); wbox.addEventListener('change', canSave);
    save.addEventListener('click', async function () {
      var t = txt.value.trim(); if (!t && !wbox.checked) return;
      if (!sel.value) { setStatus(st, 'Pick the plant first.'); sel.focus(); return; }
      save.disabled = true;
      var res = await write(noteRecords(S.byId[sel.value], t, wbox.checked));
      txt.value = ''; wbox.checked = false; renderCard(sel.value); setStatus(st, res);
    });
    // picking a plant is an interaction: record it (shared care log) unless it is already
    // this person's last-interacted plant
    sel.addEventListener('change', function () {
      var p = sel.value && S.byId[sel.value], u = me(); if (!p || !u) return;
      var last = Flora.lastRoom(rows, u, S);
      if (last && last.plant_id === p.id && last.space_id === Flora.roomKey(p)) return;
      write([Flora.make.log(p, 'selected', null, { details: { space_id: p.space_id || null } }, ctx())]).then(renderStatusLine);
    });
    function photoForSelected() {
      if (!sel.value) { setStatus(st, 'Pick the plant first.'); sel.focus(); return; }
      addPhoto(S.byId[sel.value], st);
    }
    $('#qnPhoto').addEventListener('click', photoForSelected);
    $('#stateCta').addEventListener('click', photoForSelected);
    $('#chips').addEventListener('click', function (e) {
      var b = e.target.closest('.chip'); if (!b) return; room = b.dataset.room; renderChips(); renderList();
    });
    $('#addPlant').addEventListener('click', addPlant);
  }
  async function addPlant() {
    var st = $('#apStatus'), url;
    try { url = await pickPhoto(); } catch (e) { return setStatus(st, 'Photo not taken: ' + e.message); }
    if (!url) return;
    var rec = Flora.make.plant({ photo_url: url }, ctx());
    var res = await write([rec]);
    var p = S.byId[rec.row.id];
    res = res.concat(await write([
      Flora.make.photo(p, url, 'user', ctx()),
      Flora.make.log(p, 'photo', 'First photo', { photo_url: url }, ctx()),
      Flora.make.log(p, 'reassess_requested', 'New plant — identify and write the Ongoing care plan', null, ctx())
    ]));
    room = ''; renderAll(); setStatus(st, res);
    cardEl(p.id).scrollIntoView({ behavior: 'smooth', block: 'start' });
    var id = null;
    try { id = await Host.assess(url, p, 'identify'); } catch (e) { id = null; }
    if (id && id.name) {
      var before = currentGeneral(S.byId[p.id]);
      await write([Flora.make.log(S.byId[p.id], 'identified', 'Identified from photo: ' + id.name, { details: { name: id.name, species: id.species || null, by: id.model || null } }, ctx())]);
      var gm = seedMatch(S.byId[p.id]); // a change of identification is the other thing that sets General notes
      if (gm && gm.general_notes !== before) await write([Flora.make.log(S.byId[p.id], 'general_notes', 'General notes from identification', { details: { text: gm.general_notes, previous: before, reason: 'identified' } }, ctx())]);
      renderCard(p.id); renderTop();
    }
    await reassess(S.byId[p.id], url, $('.st', cardEl(p.id)), res);
  }

  // ---- Learn More -----------------------------------------------------------
  function learnMore(p) {
    var s = p.seed || SEED.plants.filter(function (x) { return p.name && x.name.toLowerCase() === p.name.toLowerCase(); })[0];
    var o = $('#lm'), c = s && s.classification;
    var rank = c ? ['kingdom', 'order', 'family', 'genus', 'species'].map(function (k) { return '<tr><th>' + k[0].toUpperCase() + k.slice(1) + '</th><td><i>' + esc(c[k]) + '</i></td></tr>'; }).join('') : '';
    $('#lmBody').innerHTML =
      '<h2>' + esc(p.name || 'New plant') + '</h2>' + (p.headline ? '<p class="headline">' + esc(p.headline) + '</p>' : '') +
      '<img class="lmphoto" alt="">' +
      '<section class="rx"><b>Ongoing care</b><p>' + esc(currentOngoing(p)) + '</p><p class="lastwater">' + lastWatered(p) + '</p></section>' +
      '<section class="rx"><b>General notes</b><p>' + esc(currentGeneral(p)) + '</p></section>' +
      (s ? '<section><h3>Scientific classification</h3><table class="cls">' + rank + '</table></section>' +
        '<section><h3>Diagram</h3>' + Diagrams.plate(s.diagram, c.species) + '</section>' +
        '<section><h3>Origin</h3><p>' + esc(s.origin) + '</p></section>' +
        '<section><h3>Interesting facts</h3><ul>' + s.facts.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></section>' +
        '<section><h3>Biggest threats &amp; care problems</h3><ul>' + s.threats.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></section>'
        : '<section><p>Details appear once the plant is identified from its photo.</p></section>') +
      histList('Earlier ongoing care', p.oc_history) + histList('Earlier general notes', p.gn_history) +
      (s ? '<p class="fine">Identification is tentative, from photos.</p>' : '');
    setImg($('.lmphoto', o), p.photos.length ? p.photos[p.photos.length - 1].photo_url : null);
    o.hidden = false; o.scrollTop = 0; document.body.classList.add('noscroll');
    $('#lmClose').focus();
  }
  function histList(title, h) {
    return h.length ? '<section><h3>' + title + '</h3><ul>' + h.slice().reverse().map(function (x) { return '<li><time>until ' + fmtDay(x.until) + '</time> ' + esc(x.text) + '</li>'; }).join('') + '</ul></section>' : '';
  }
  function closeLm() { $('#lm').hidden = true; document.body.classList.remove('noscroll'); }

  // ---- Timelapse (ported from the prototype: crossfade + Ken Burns, dated captions, dots) ----
  var tl = { timer: null, i: 0, frames: [] };
  function timelapse(p) {
    var frames = p.photos.slice().sort(function (a, b) { return String(a.taken_at).localeCompare(String(b.taken_at)); });
    if (frames.length < 3) return;
    tl.frames = frames; tl.i = 0;
    var stage = $('#tlStage'), dots = $('#tlDots'); stage.innerHTML = ''; dots.innerHTML = '';
    frames.forEach(function (f, k) {
      var im = document.createElement('img'); im.alt = ''; im.style.transformOrigin = ['30% 40%', '70% 35%', '50% 70%', '35% 65%'][k % 4];
      setImg(im, f.photo_url); stage.appendChild(im); dots.appendChild(document.createElement('span'));
    });
    $('#tl').hidden = false; document.body.classList.add('noscroll');
    requestAnimationFrame(function () { tlShow(0); });
    tl.timer = setInterval(function () { tl.i = (tl.i + 1) % tl.frames.length; tlShow(tl.i); }, 3200);
  }
  function tlShow(i) {
    $$('#tlStage img').forEach(function (im, j) { im.classList.toggle('on', j === i); if (j === i) { im.style.animation = 'none'; void im.offsetWidth; im.style.animation = ''; } });
    $$('#tlDots span').forEach(function (d, j) { d.classList.toggle('on', j === i); });
    $('#tlCap').textContent = fmtDay(tl.frames[i].taken_at) + '  ·  ' + (i + 1) + ' / ' + tl.frames.length;
  }
  function tlStop() { clearInterval(tl.timer); tl.timer = null; $('#tl').hidden = true; $('#tlStage').innerHTML = ''; document.body.classList.remove('noscroll'); }

  // ---- boot -----------------------------------------------------------------
  async function boot() {
    $('#lmClose').addEventListener('click', closeLm);
    $('#tlClose').addEventListener('click', tlStop);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { if (!$('#tl').hidden) tlStop(); if (!$('#lm').hidden) closeLm(); } });
    wireTop();
    refold(); renderAll();
    try {
      var got = await Host.load();
      Flora.TABLES.forEach(function (t) { rows[t] = got.rows[t] || []; });
    } catch (e) { /* status line reports it */ }
    refold();
    var lr = Flora.lastRoom(rows, me(), S); // this person's last room leads every plant list this visit
    firstRoom = lr ? lr.space_id : null;
    refold(); renderAll();
  }
  window.FloraApp = { boot: boot, _state: function () { return { S: S, rows: rows, firstRoom: firstRoom, me: me() }; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
