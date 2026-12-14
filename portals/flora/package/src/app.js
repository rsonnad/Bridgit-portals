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
  var spaceName = function (id) { var s = S && S.spaces.filter(function (x) { return x.id === id; })[0]; return s ? s.name : ''; };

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
    var all = [['', 'All rooms']].concat(CHIPS.map(function (c) { return [c[0], c[0]]; }), extra.map(function (c) { return [c, c]; }));
    if (S.plants.some(function (p) { return !p.space_id; })) all.push(['Unassigned', 'Unassigned']);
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
  function refold() { S = Flora.fold(SEED, rows, SPACES); }
  function plantBase(p) {
    if (p.seed) return p.seed.prescription;
    var m = p.name && SEED.plants.filter(function (s) { return s.name.toLowerCase() === String(p.name).toLowerCase() || (p.species && s.species === p.species); })[0];
    return m ? m.prescription : '';
  }
  function currentRx(p) { p.base_prescription = plantBase(p); return p.prescription || Flora_rxDefault(p); }
  function Flora_rxDefault(p) { return Rx.compose(p, spaceName(p.space_id), []); }
  async function recompute(p, reason, findings, before) {
    var fresh = S.byId[p.id]; fresh.base_prescription = plantBase(fresh);
    if (before == null) before = currentRx(fresh);
    var text = Rx.compose(fresh, spaceName(fresh.space_id), findings || []);
    if (text === before && !fresh.rx_pending) return [];
    return write([Flora.make.log(fresh, 'prescription', null, { details: { text: text, previous: before, reason: reason, findings: findings || [] } }, ctx())]);
  }
  function ctx() { return { by: Host.who() }; }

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
      Flora.make.log(p, 'reassess_requested', 'New photo — reassess the Prescription for Care', null, ctx())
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

  // ---- cards ----------------------------------------------------------------
  function cardEl(id) { return $('.card[data-id="' + id + '"]'); }
  function spaceOptions(sel) {
    return '<option value="">Unassigned</option>' + S.spaces.map(function (s) { return '<option value="' + s.id + '"' + (s.id === sel ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('');
  }
  function cardHtml(p) {
    var latest = p.photos[p.photos.length - 1];
    var name = p.name || 'New plant · ' + fmtDay(p.created_at);
    var water = '<option value="">—</option>' + Object.keys(Flora.WATER_WORDS).map(function (k) { return '<option value="' + k + '"' + (k === p.water_frequency ? ' selected' : '') + '>' + Flora.WATER_WORDS[k] + '</option>'; }).join('');
    var hist = p.log.slice().reverse().slice(0, 30).map(function (l) {
      var t = l.action === 'moved' ? 'Moved to ' + (spaceName(l.to) || 'Unassigned') : l.action === 'prescription' ? 'Prescription updated (' + esc((l.details || {}).reason || '') + ')' : esc(l.note || l.action);
      return '<li><time>' + fmtDay(l.at) + '</time> ' + t + '</li>';
    }).join('');
    var health = p.health_status && p.health_status !== 'unknown' ? '<span class="pill ' + p.health_status + '">' + { healthy: 'Healthy', watch: 'Watch', problem: 'Problem' }[p.health_status] + '</span>' : '';
    return '<article class="card" data-id="' + p.id + '">' +
      '<div class="hero"><img alt="' + esc(name) + '">' +
        (p.photos.length >= 3 ? '<button type="button" class="play" aria-label="Play timelapse">▶</button>' : '') +
        '<button type="button" class="snap" aria-label="Add photo of this plant">📷</button>' +
        (p.photos.length > 1 ? '<span class="count">' + p.photos.length + ' photos</span>' : '') + '</div>' +
      '<div class="body">' +
        '<div class="titlerow"><h3>' + esc(name) + '</h3>' + health + '<button type="button" class="learn">Learn More</button></div>' +
        (p.headline ? '<p class="headline">' + esc(p.headline) + '</p>' : '') +
        '<div class="rx"><b>Prescription for Care</b><p class="rxtext">' + esc(currentRx(p)) + '</p><p class="rxpending">' + (p.rx_pending ? 'Reassessment requested' : '') + '</p></div>' +
        '<div class="notebox"><textarea class="care" rows="2" placeholder="' + NOTE_PH + '" aria-label="Describe all nurturing actions"></textarea>' +
          '<div class="row"><button type="button" class="save" disabled>Save</button><button type="button" class="photo">📷 Photo</button></div></div>' +
        '<div class="st"></div>' +
        '<div class="row"><button type="button" class="water">💧 Watered</button><span class="wmeta">' +
          (p.last_watered_on ? 'Last ' + fmtDay(p.last_watered_on) : '') + (p.next_water_due_on ? ' · Next ' + fmtDay(p.next_water_due_on) : '') + '</span></div>' +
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
    var care = $('.care', el), save = $('.save', el);
    care.addEventListener('input', function () { save.disabled = !care.value.trim(); });
    save.addEventListener('click', async function () {
      var t = care.value.trim(); if (!t) return; save.disabled = true;
      var res = await write([Flora.make.log(P(), 'note', t, null, ctx())]);
      care.value = ''; setStatus(st, res); refreshCard(id, res);
    });
    $('.photo', el).addEventListener('click', function () { addPhoto(P(), st); });
    $('.snap', el).addEventListener('click', function () { addPhoto(P(), st); });
    var play = $('.play', el); if (play) play.addEventListener('click', function () { timelapse(P()); });
    $('.learn', el).addEventListener('click', function () { learnMore(P()); });
    $('.water', el).addEventListener('click', async function () {
      var res = await write([Flora.make.log(P(), 'watered', 'Watered', null, ctx())]); refreshCard(id, res);
    });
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
    $('.space', el).addEventListener('change', async function (e) {
      var before = currentRx(P()), recs = [Flora.make.move(P(), e.target.value || null, ctx())];
      // a move is a new placement: the old light note no longer applies (kept in the log)
      if (P().light_note) recs.push(Flora.make.log(P(), 'light_note', 'Light note cleared — plant moved', { details: { light_note: '', reason: 'moved' } }, ctx()));
      var res = await write(recs);
      res = res.concat(await recompute(P(), 'moved to ' + (spaceName(e.target.value) || 'unassigned'), [], before));
      renderAll(); setStatus($('.st', cardEl(id)), res);
    });
    var light = $('.light', el), lightsave = $('.lightsave', el);
    light.addEventListener('input', function () { lightsave.disabled = light.value.trim() === (P().light_note || ''); });
    lightsave.addEventListener('click', async function () {
      var before = currentRx(P());
      var res = await write([Flora.make.log(P(), 'light_note', light.value.trim(), { details: { light_note: light.value.trim() } }, ctx())]);
      res = res.concat(await recompute(P(), 'light note set', [], before));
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
    S.plants.forEach(function (p) { var g = spaceName(p.space_id) || 'Unassigned'; if (!groups[g]) { groups[g] = []; order.push(g); } groups[g].push(p); });
    sel.innerHTML = '<option value="">Which plant?</option>' + order.map(function (g) {
      return '<optgroup label="' + esc(g) + '">' + groups[g].map(function (p) { return '<option value="' + p.id + '">' + esc(p.name || 'New plant · ' + fmtDay(p.created_at)) + '</option>'; }).join('') + '</optgroup>';
    }).join('');
    sel.value = cur;
  }
  function renderAll() { renderChips(); renderTop(); renderList(); renderStatusLine(); }

  // ---- top quick note + CTA -------------------------------------------------
  function wireTop() {
    var sel = $('#qnPlant'), txt = $('#qnText'), save = $('#qnSave'), st = $('#qnStatus');
    txt.placeholder = NOTE_PH;
    txt.addEventListener('input', function () { save.disabled = !txt.value.trim(); });
    save.addEventListener('click', async function () {
      var t = txt.value.trim(); if (!t) return;
      if (!sel.value) { setStatus(st, 'Pick the plant first.'); sel.focus(); return; }
      save.disabled = true;
      var res = await write([Flora.make.log(S.byId[sel.value], 'note', t, null, ctx())]);
      txt.value = ''; renderCard(sel.value); setStatus(st, res);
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
      Flora.make.log(p, 'reassess_requested', 'New plant — identify and write the Prescription for Care', null, ctx())
    ]));
    room = ''; renderAll(); setStatus(st, res);
    cardEl(p.id).scrollIntoView({ behavior: 'smooth', block: 'start' });
    var id = null;
    try { id = await Host.assess(url, p, 'identify'); } catch (e) { id = null; }
    if (id && id.name) {
      await write([Flora.make.log(S.byId[p.id], 'identified', 'Identified from photo: ' + id.name, { details: { name: id.name, species: id.species || null, by: id.model || null } }, ctx())]);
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
      '<section class="rx"><b>Prescription for Care</b><p>' + esc(currentRx(p)) + '</p></section>' +
      (s ? '<section><h3>Scientific classification</h3><table class="cls">' + rank + '</table></section>' +
        '<section><h3>Diagram</h3>' + Diagrams.plate(s.diagram, c.species) + '</section>' +
        '<section><h3>Origin</h3><p>' + esc(s.origin) + '</p></section>' +
        '<section><h3>Interesting facts</h3><ul>' + s.facts.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></section>' +
        '<section><h3>Biggest threats &amp; care problems</h3><ul>' + s.threats.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></section>'
        : '<section><p>Details appear once the plant is identified from its photo.</p></section>') +
      (p.rx_history.length ? '<section><h3>Earlier prescriptions</h3><ul>' + p.rx_history.slice().reverse().map(function (h) { return '<li><time>until ' + fmtDay(h.until) + '</time> ' + esc(h.text) + '</li>'; }).join('') + '</ul></section>' : '') +
      (s ? '<p class="fine">Identification is tentative, from photos.</p>' : '');
    setImg($('.lmphoto', o), p.photos.length ? p.photos[p.photos.length - 1].photo_url : null);
    o.hidden = false; o.scrollTop = 0; document.body.classList.add('noscroll');
    $('#lmClose').focus();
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
    refold(); renderAll();
  }
  window.FloraApp = { boot: boot, _state: function () { return { S: S, rows: rows }; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
