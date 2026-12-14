// Flora UI — host-agnostic. Uses SEED, SPACES, Flora (store.js), Rx
// (prescription.js), Diagrams (diagrams.js) and Host (host-bridgit.js or
// host-web.js). Every user action becomes one or more insert-only rows; the
// screen is always re-derived from the seed plus those rows.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var rows = { flora: [], flora_photos: [], flora_care_log: [], flora_location_history: [] };
  var st = null, chip = 'all', drafts = {}, busy = {}, cardMsg = {};
  var CHIPS = [
    { id: 'all', label: 'All rooms' },
    { id: 'dining', label: 'Dining', rooms: ['Dining Room'] },
    { id: 'living', label: 'Living', rooms: ['Living Room'] },
    { id: 'kitchen', label: 'Kitchen', rooms: ['Kitchen'] },
    { id: 'master', label: 'Master', rooms: ['Master Pasture Suite', 'Master Bathroom'] },
    { id: 'skyloft', label: 'Skyloft', rooms: ['Skyloft', 'Skyloft Balcony'] }
  ];
  // Rooms beyond the first five get a chip of their own ('room:<space id>'),
  // and plants with no room get an 'Unassigned' chip, last.
  var NONE = { id: 'none', label: 'Unassigned' };
  var notice = null; // shown above the list when a plant leaves the current chip

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function ctx() { return { by: Host.who() }; }
  function spaceName(id) { var s = st && st.spaces.filter(function (x) { return x.id === id; })[0]; return s ? s.name : ''; }
  function chipOf(p) {
    var n = spaceName(p.space_id);
    if (!n) return NONE.id;
    for (var i = 1; i < CHIPS.length; i++) if (CHIPS[i].rooms.indexOf(n) >= 0) return CHIPS[i].id;
    return 'room:' + p.space_id;
  }
  function roomLabel(p) { return spaceName(p.space_id) || NONE.label; }
  function title(p) { return p.name || ('New plant · ' + fmtDay(p.created_at)); }
  function fmtDay(iso) {
    if (!iso) return '';
    var d = new Date(String(iso).length <= 10 ? iso + 'T12:00:00' : iso);
    return isNaN(d) ? String(iso).slice(0, 10) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function setSrc(img, u) {
    var v = Host.src(u);
    if (v && typeof v.then === 'function') v.then(function (x) { if (x) img.src = x; }).catch(function () {});
    else if (v) img.src = v;
  }
  function lastFindings(p) {
    for (var i = p.log.length - 1; i >= 0; i--) if (p.log[i].action === 'checked' || p.log[i].action === 'camera_check') return (p.log[i].details && p.log[i].details.findings) || [];
    return [];
  }
  function rxOf(p) { return p.prescription || Rx.compose(p, spaceName(p.space_id), lastFindings(p)); }

  function refold() { st = Flora.fold(SEED, rows, SPACES); }

  // ---- saving: append locally, hand to the host, report what the host confirmed ----
  async function save(rec) {
    rows[rec.table].push(rec.row);
    refold();
    var r = await Host.insert(rec);
    status();
    return r;
  }
  function worst(results) {
    var order = { failed: 0, device: 1, saved: 2 };
    return results.filter(Boolean).sort(function (a, b) { return order[a.state] - order[b.state]; })[0] || { state: 'saved', message: '' };
  }
  function say(el, r) { if (!el) return; el.textContent = r.message || ''; el.className = 'st ' + (r.state === 'saved' ? 'ok' : 'warn'); }

  // ---- photos --------------------------------------------------------------
  function pickPhoto() {
    if (Host.capture) return Host.capture();
    return new Promise(function (resolve, reject) {
      var input = $('filepick');
      input.value = '';
      input.onchange = function () {
        var f = input.files && input.files[0];
        if (!f) return resolve(null);
        Host.fromFile(f).then(resolve, reject);
      };
      input.click();
    });
  }
  async function reassess(p, photoUrl, reason) {
    var out = [];
    var look = null;
    try { look = photoUrl ? await Host.assess(photoUrl, p, 'health') : null; } catch (e) { look = null; }
    var findings = lastFindings(p);
    if (look && look.labels) {
      findings = Rx.findingsFromLabels(look.labels);
      out.push(await save(Flora.make.log(p, 'checked', look.labels.join(', ') || 'Looks healthy', { details: { labels: look.labels, findings: findings, health: findings.length ? (p.health_status === 'problem' ? 'problem' : 'watch') : 'ok', model: look.model } }, ctx())));
    } else if (photoUrl) {
      return out; // no assessor here: "Reassessment requested" stays visible
    }
    var fresh = st.byId[p.id];
    var text = Rx.compose(fresh, spaceName(fresh.space_id), findings);
    if (text && text !== fresh.prescription) out.push(await save(Flora.make.log(fresh, 'prescription', null, { details: { text: text, previous: rxOf(fresh), reason: reason } }, ctx())));
    return out;
  }
  async function addPhoto(p, msgEl) {
    var url;
    try { url = await pickPhoto(); } catch (e) { say(msgEl, { state: 'failed', message: 'Couldn\u2019t open the photo. Try again or choose another photo.' }); return; }
    if (!url) return;
    busy[p.id] = true; render();
    var res = [];
    res.push(await save(Flora.make.photo(p, url, 'user', ctx())));
    res.push(await save(Flora.make.log(p, 'photo', null, { photo_url: url }, ctx())));
    res.push(await save(Flora.make.log(p, 'reassess_requested', null, { details: { reason: 'new photo' } }, ctx())));
    res = res.concat(await reassess(st.byId[p.id], url, 'new photo'));
    busy[p.id] = false;
    cardMsg[p.id] = worst(res);
    render();
    var w = worst(res);
    say(msgEl, { state: w.state, message: title(p) + ': ' + (w.message || '') });
  }
  async function addPlant() {
    var msg = $('apStatus'), url;
    try { url = await pickPhoto(); } catch (e) { say(msg, { state: 'failed', message: 'Couldn\u2019t open the photo. Try again or choose another photo.' }); return; }
    if (!url) return;
    $('addPlant').disabled = true;
    var rec = Flora.make.plant({ photo_url: url }, ctx()), res = [];
    res.push(await save(rec));
    var p = st.byId[rec.row.id];
    res.push(await save(Flora.make.photo(p, url, 'user', ctx())));
    var who = null;
    try { who = await Host.assess(url, p, 'identify'); } catch (e) { who = null; }
    if (who && who.name) res.push(await save(Flora.make.log(p, 'identified', who.name, { details: { name: who.name, model: who.model } }, ctx())));
    res = res.concat(await reassess(st.byId[p.id], url, 'first photo'));
    $('addPlant').disabled = false;
    chip = 'all';
    render();
    say(msg, worst(res));
    var card = document.querySelector('[data-id="' + p.id + '"]');
    if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---- rendering -----------------------------------------------------------
  var loaded = false;
  function status() {
    var el = $('status');
    if (!loaded) { el.textContent = 'Loading records…'; el.className = 'statusline'; return; }
    var s = Host.statusLine();
    el.textContent = s.text; el.className = 'statusline ' + (s.ok ? 'ok' : 'warn');
    var held = Host.held ? Host.held().length : 0;
    $('discardHeld').hidden = !held;
    if (held) $('discardHeld').setAttribute('aria-label', 'Discard ' + held + ' unsent note' + (held > 1 ? 's' : ''));
  }
  function renderChips() {
    var counts = {};
    st.plants.forEach(function (p) { var c = chipOf(p); counts[c] = (counts[c] || 0) + 1; });
    var short = (SPACES && SPACES.short) || {};
    var list = CHIPS.filter(function (c) { return c.id === 'all' || counts[c.id]; });
    st.spaces.forEach(function (s) { var id = 'room:' + s.id; if (counts[id]) list.push({ id: id, label: short[s.name] || s.name }); });
    if (counts[NONE.id]) list.push(NONE);
    if (chip !== 'all' && !counts[chip]) chip = 'all';
    $('chips').innerHTML = list.map(function (c) {
      var n = c.id === 'all' ? st.plants.length : counts[c.id];
      return '<button type="button" class="chip' + (chip === c.id ? ' on' : '') + '" data-chip="' + c.id + '">' + esc(c.label) + ' <i>' + n + '</i></button>';
    }).join('');
  }
  function renderQuick() {
    var sel = $('qnPlant'), keep = sel.value, groups = {}, order = [];
    st.plants.forEach(function (p) { var g = spaceName(p.space_id) || 'Room: Unassigned'; if (!groups[g]) { groups[g] = []; order.push(g); } groups[g].push(p); });
    sel.innerHTML = order.map(function (g) {
      return '<optgroup label="' + esc(g) + '">' + groups[g].map(function (p) { return '<option value="' + p.id + '">' + esc(title(p)) + '</option>'; }).join('') + '</optgroup>';
    }).join('');
    if (keep && st.byId[keep]) sel.value = keep;
    renderTarget();
  }
  // Which plant the top box writes to: photo, name and room, always visible,
  // so a note or photo can't land on the default plant unnoticed.
  function renderTarget() {
    var p = selected(), box = $('qnTarget');
    if (!p) { box.innerHTML = ''; return; }
    var cur = p.photos[p.photos.length - 1], room = spaceName(p.space_id);
    box.innerHTML = (cur ? '<img id="qnThumb" alt="">' : '<img alt="">') +
      '<div><b>' + esc(title(p)) + '</b>' + (room ? '<span>' + esc(room) + '</span>' : '<span class="noroom">Room: Unassigned</span>') + '</div>';
    if (cur) setSrc($('qnThumb'), cur.photo_url);
    var name = title(p);
    $('qnSave').disabled = !$('qnText').value.trim();
    $('qnSave').setAttribute('aria-label', 'Save note for ' + name);
    $('qnPhoto').setAttribute('aria-label', 'Add a photo of ' + name);
    $('stateCta').setAttribute('aria-label', 'Add photo of the current state of ' + name);
  }
  function spaceOptions(p) {
    return '<option value="">Room: Unassigned</option>' + st.spaces.map(function (s) {
      return '<option value="' + s.id + '"' + (s.id === p.space_id ? ' selected' : '') + '>' + esc(s.name) + '</option>';
    }).join('');
  }
  function roomSelect(p) { return '<select data-act="move" data-id="' + p.id + '" aria-label="Room for ' + esc(title(p)) + '">' + spaceOptions(p) + '</select>'; }
  function card(p) {
    var id = p.id, n = p.photos.length, cur = p.photos[n - 1];
    var health = p.health_status === 'problem' ? '<span class="pill problem">Problem</span>' : p.health_status === 'watch' ? '<span class="pill watch">Watch</span>' : '';
    var syms = p.symptoms.slice().reverse().map(function (s, i) {
      return '<li>' + esc(s.note) + ' <time>' + esc(fmtDay(s.at)) + '</time>' + (s.photo_url ? '<img class="symimg" data-src="' + esc(s.photo_url) + '" alt="Symptom photo">' : '') + '</li>';
    }).join('');
    var notes = p.notes.slice(-5).reverse().map(function (x) { return '<li>' + esc(x.note) + ' <time>' + esc(fmtDay(x.at)) + '</time></li>'; }).join('');
    var water = p.last_watered_on ? 'Last watered ' + fmtDay(p.last_watered_on) + (p.next_water_due_on ? ' · next ' + fmtDay(p.next_water_due_on) : '') : 'No watering logged yet';
    var light = p.light_note
      ? '<div class="wmeta">☀️ Light: ' + esc(p.light_note) + '</div>'
      : '<div class="row"><input id="ln-' + id + '" placeholder="Light: distance and direction from a window" value="' + esc(drafts['ln-' + id] || '') + '"><button type="button" data-act="light" data-id="' + id + '"' + (drafts['ln-' + id] ? '' : ' disabled') + '>Set</button></div>';
    var m = cardMsg[id];
    return '<article class="card" data-id="' + id + '">' +
      '<div class="hero">' + (cur ? '<img data-src="' + esc(cur.photo_url) + '" alt="' + esc(title(p)) + '">' : '<img alt="">') +
      (n >= 3 ? '<button type="button" class="play" data-act="play" data-id="' + id + '" aria-label="Play timelapse">▶</button>' : '') +
      (n > 1 ? '<span class="count">' + n + ' photos</span>' : '') +
      '<button type="button" class="snap" data-act="photo" data-id="' + id + '" aria-label="Add photo of ' + esc(p.name || 'this plant') + '"' + (busy[id] ? ' disabled' : '') + '>📷</button></div>' +
      '<div class="body">' +
      '<div class="titlerow"><h3>' + esc(title(p)) + '</h3>' + health + '<button type="button" class="learn" data-act="learn" data-id="' + id + '">Learn More</button></div>' +
      (p.headline ? '<p class="headline' + (p.headline.length > 40 ? ' long' : '') + '">' + esc(p.headline) + '</p>' : '') +
      (spaceName(p.space_id) ? '' : '<div class="roomask">' + roomSelect(p) + '</div>') +
      '<div class="rx"><strong>Prescription for Care</strong><div class="rxpending">' + (busy[id] ? 'Reassessing…' : p.rx_pending ? 'Reassessment requested' : '') + '</div><p>' + esc(rxOf(p)) + '</p></div>' +
      (m ? '<div class="st ' + (m.state === 'saved' ? 'ok' : 'warn') + '">' + esc(m.message) + '</div>' : '') +
      '<div class="notebox"><textarea id="nt-' + id + '" rows="2" placeholder="Describe all nurturing actions">' + esc(drafts['nt-' + id] || '') + '</textarea>' +
      '<div class="row"><button type="button" data-act="note" data-id="' + id + '"' + (drafts['nt-' + id] ? '' : ' disabled') + '>Save</button>' +
      '<button type="button" class="water" data-act="water" data-id="' + id + '">💧 Watered</button></div><div class="wmeta">' + esc(water) + '</div></div>' +
      (spaceName(p.space_id) ? '<label>Room' + roomSelect(p) + '</label>' : '') + light +
      '<div class="sym"><strong>Symptoms</strong>' + (syms ? '<ul>' + syms + '</ul>' : '') +
      '<div class="row"><input id="sy-' + id + '" placeholder="What looks wrong?" value="' + esc(drafts['sy-' + id] || '') + '">' +
      '<button type="button" class="symphoto" data-act="symphoto" data-id="' + id + '" aria-label="Symptom photo">📷</button>' +
      '<button type="button" data-act="symptom" data-id="' + id + '"' + (drafts['sy-' + id] ? '' : ' disabled') + '>Add</button></div>' +
      (drafts['sp-' + id] ? '<img class="sympreview" data-src="' + esc(drafts['sp-' + id]) + '" alt="Symptom photo to add">' : '') + '</div>' +
      (notes ? '<details><summary>Care notes</summary><ul>' + notes + '</ul></details>' : '') +
      '</div></article>';
  }
  function render() {
    refold();
    renderChips();
    renderQuick();
    var list = st.plants.filter(function (p) { return chip === 'all' || chipOf(p) === chip; });
    var html = notice ? '<div class="notice st ' + (notice.state === 'saved' ? 'ok' : 'warn') + '" role="status">' + esc(notice.message) + '</div>' : '', last = null;
    list.forEach(function (p) {
      var room = roomLabel(p);
      if (room !== last) { html += '<h2 class="roomhead">' + esc(room) + '</h2>'; last = room; }
      html += card(p);
    });
    $('plants').innerHTML = (list.length ? html : html + '<p class="empty">' + (chip === 'all' ? 'No plants yet. Add your first plant below.' : 'No plants in this room yet.') + '</p>');
    Array.prototype.forEach.call($('plants').querySelectorAll('img[data-src]'), function (img) { setSrc(img, img.getAttribute('data-src')); });
    status();
  }

  // ---- events --------------------------------------------------------------
  $('chips').addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-chip]'); if (!b) return;
    chip = b.getAttribute('data-chip'); notice = null; render();
  });
  $('plants').addEventListener('input', function (e) {
    var t = e.target; if (!t.id || !/^(nt|sy|ln)-/.test(t.id)) return;
    drafts[t.id] = t.value;
    var act = { nt: 'note', sy: 'symptom', ln: 'light' }[t.id.slice(0, 2)];
    var b = t.closest('.card').querySelector('[data-act="' + act + '"]');
    if (b) b.disabled = !t.value.trim();
  });
  $('plants').addEventListener('change', async function (e) {
    var t = e.target; if (t.getAttribute('data-act') !== 'move') return;
    var p = st.byId[t.getAttribute('data-id')], to = t.value || null, res = [];
    if (to === (p.space_id || null)) return;
    res.push(await save(Flora.make.move(p, to, ctx())));
    if (p.light_note) res.push(await save(Flora.make.log(p, 'light_note', 'cleared after move', { details: { light_note: '' } }, ctx())));
    res = res.concat(await reassess(st.byId[p.id], null, 'moved'));
    var w = worst(res), nowIn = roomLabel(st.byId[p.id]);
    cardMsg[p.id] = { state: w.state, message: 'Room: ' + nowIn + '. ' + (w.message || '') };
    notice = null;
    if (chip !== 'all' && chipOf(st.byId[p.id]) !== chip) notice = { state: w.state, message: title(p) + ' → Room: ' + nowIn + '. ' + (w.message || '') };
    render();
    // The list is sorted by room, so the card may have moved: keep it, and its message, in view.
    var moved = document.querySelector('[data-id="' + p.id + '"]');
    if (moved && moved.scrollIntoView) moved.scrollIntoView({ block: 'start' });
    else if (notice) $('plants').querySelector('.notice').scrollIntoView({ block: 'start' });
  });
  $('plants').addEventListener('click', async function (e) {
    var b = e.target.closest && e.target.closest('[data-act]'); if (!b || b.tagName === 'SELECT') return;
    var id = b.getAttribute('data-id'), p = st.byId[id], act = b.getAttribute('data-act'), res;
    if (act === 'learn') return learnMore(p);
    if (act === 'play') return timelapse(p);
    if (act === 'photo') return addPhoto(p, null);
    b.disabled = true;
    if (act === 'note') {
      var t = (drafts['nt-' + id] || '').trim(); if (!t) return;
      res = await save(Flora.make.log(p, 'note', t, null, ctx()));
      if (res.state !== 'failed') delete drafts['nt-' + id];
    } else if (act === 'water') {
      res = await save(Flora.make.log(p, 'watered', null, null, ctx()));
    } else if (act === 'light') {
      var l = (drafts['ln-' + id] || '').trim(); if (!l) return;
      res = worst([await save(Flora.make.log(p, 'light_note', l, { details: { light_note: l } }, ctx()))].concat(await reassess(st.byId[id], null, 'light note')));
      if (res.state !== 'failed') delete drafts['ln-' + id];
    } else if (act === 'symphoto') {
      try { var u = await pickPhoto(); if (u) drafts['sp-' + id] = u; } catch (err) { cardMsg[id] = { state: 'failed', message: 'Couldn\u2019t open the photo. Try again or choose another photo.' }; }
      return render();
    } else if (act === 'symptom') {
      var s = (drafts['sy-' + id] || '').trim(); if (!s) return;
      var out = [await save(Flora.make.log(p, 'problem', s, { problem_flag: true, photo_url: drafts['sp-' + id] || null }, ctx()))];
      var fresh = st.byId[id], f = Rx.findingsFromLabels([s]);
      if (f.length) {
        var text = Rx.compose(fresh, spaceName(fresh.space_id), f);
        out.push(await save(Flora.make.log(fresh, 'prescription', null, { details: { text: text, previous: rxOf(fresh), reason: 'symptom' } }, ctx())));
      }
      res = worst(out);
      if (res.state !== 'failed') { delete drafts['sy-' + id]; delete drafts['sp-' + id]; }
    }
    cardMsg[id] = res; render();
  });

  // Top care-notes box
  $('qnText').addEventListener('input', function () { $('qnSave').disabled = !$('qnText').value.trim(); });
  $('qnSave').addEventListener('click', async function () {
    var p = st.byId[$('qnPlant').value], t = $('qnText').value.trim();
    if (!p || !t) return;
    $('qnSave').disabled = true;
    var r = await save(Flora.make.log(p, 'note', t, null, ctx()));
    if (r.state !== 'failed') $('qnText').value = '';
    say($('qnStatus'), { state: r.state, message: title(p) + ': ' + (r.message || '') }); render();
  });
  function selected() { return st.byId[$('qnPlant').value] || st.plants[0]; }
  $('qnPlant').addEventListener('change', function () { $('qnStatus').textContent = ''; renderTarget(); });
  $('qnPhoto').addEventListener('click', function () { addPhoto(selected(), $('qnStatus')); });
  $('stateCta').addEventListener('click', function () { addPhoto(selected(), $('qnStatus')); });
  $('addPlant').addEventListener('click', addPlant);
  $('discardHeld').addEventListener('click', function () {
    var n = Host.held ? Host.held().length : 0;
    if (!n || !confirm('Discard ' + n + ' unsent note' + (n > 1 ? 's' : '') + '? This cannot be undone.')) return;
    Host.discardHeld(); status();
  });
  $('qnText').setAttribute('placeholder', 'Describe all nurturing actions');

  // ---- Learn More ----------------------------------------------------------
  function learnMore(p) {
    var s = p.seed || {}, c = s.classification || {}, cur = p.photos[p.photos.length - 1];
    var rows2 = ['kingdom', 'order', 'family', 'genus', 'species'].filter(function (k) { return c[k]; })
      .map(function (k) { return '<tr><th>' + k.charAt(0).toUpperCase() + k.slice(1) + '</th><td>' + esc(c[k]) + '</td></tr>'; }).join('');
    var hist = p.rx_history.slice().reverse().map(function (h) { return '<li>' + esc(h.text) + (h.until ? ' <time>until ' + esc(fmtDay(h.until)) + '</time>' : '') + '</li>'; }).join('');
    $('lmBody').innerHTML = '<h2>' + esc(title(p)) + '</h2>' + (p.species ? '<div class="fine"><i>' + esc(p.species) + '</i></div>' : '') +
      (p.headline ? '<p class="headline' + (p.headline.length > 40 ? ' long' : '') + '">' + esc(p.headline) + '</p>' : '') +
      (cur ? '<img class="lmphoto" id="lmPhoto" alt="' + esc(title(p)) + '">' : '') +
      (rows2 ? '<h3>Scientific classification</h3><table class="cls">' + rows2 + '</table>' : '') +
      (s.diagram ? '<h3>Diagram</h3>' + Diagrams.plate(s.diagram, title(p)) : '') +
      (s.origin ? '<h3>Origin</h3><p>' + esc(s.origin) + '</p>' : '') +
      (s.facts ? '<h3>Interesting facts</h3><ul>' + s.facts.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') +
      (s.threats ? '<h3>Biggest threats and care problems</h3><ul>' + s.threats.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') +
      '<h3>Prescription for Care</h3><p>' + esc(rxOf(p)) + '</p>' +
      (hist ? '<h3>Earlier prescriptions</h3><ul>' + hist + '</ul>' : '') +
      (!p.seed ? '<p class="fine">Details appear once the plant is identified.</p>' : '<p class="fine">Identification is tentative, from the photo.</p>');
    if (cur) setSrc($('lmPhoto'), cur.photo_url);
    $('lm').hidden = false; document.body.classList.add('noscroll');
    $('lm').scrollTop = 0;
  }
  function closeLm() { $('lm').hidden = true; document.body.classList.remove('noscroll'); }
  $('lmClose').addEventListener('click', closeLm);

  // ---- Timelapse (crossfade + gentle zoom, dated captions, dots) -----------
  var tlTimer = null;
  var ORIGINS = ['50% 50%', '30% 40%', '70% 35%', '40% 70%', '60% 60%'];
  function timelapse(p) {
    var frames = p.photos.slice(), stage = $('tlStage'), dots = $('tlDots'), i = -1;
    if (frames.length < 3) return;
    stage.innerHTML = ''; dots.innerHTML = frames.map(function () { return '<span></span>'; }).join('');
    var imgs = frames.map(function (f, k) {
      var img = document.createElement('img'); img.alt = title(p) + ', ' + fmtDay(f.taken_at);
      img.style.transformOrigin = ORIGINS[k % ORIGINS.length];
      setSrc(img, f.photo_url); stage.appendChild(img); return img;
    });
    function step() {
      if (i >= 0) imgs[i].classList.remove('on');
      i = (i + 1) % frames.length;
      var img = imgs[i]; img.style.animation = 'none'; void img.offsetWidth; img.style.animation = '';
      img.classList.add('on');
      $('tlCap').textContent = fmtDay(frames[i].taken_at);
      Array.prototype.forEach.call(dots.children, function (d, k) { d.className = k === i ? 'on' : ''; });
    }
    step(); clearInterval(tlTimer); tlTimer = setInterval(step, 3200);
    $('tl').hidden = false; document.body.classList.add('noscroll');
  }
  function closeTl() { clearInterval(tlTimer); $('tl').hidden = true; $('tlStage').innerHTML = ''; document.body.classList.remove('noscroll'); }
  $('tlClose').addEventListener('click', closeTl);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { if (!$('tl').hidden) closeTl(); else if (!$('lm').hidden) closeLm(); } });

  // ---- start ---------------------------------------------------------------
  refold(); render();
  Host.load().then(function (r) { rows = r.rows; loaded = true; render(); }).catch(function (e) {
    loaded = true;
    $('status').textContent = 'Couldn\u2019t load the plant journal. Reload the page to try again.'; $('status').className = 'statusline warn';
  });
  window.FloraApp = { state: function () { return st; }, rows: function () { return rows; } };
})();
