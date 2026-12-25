// The portal: Now, History and Setup. The same code runs on the monitor's own page and in the Bridgit card; only
// the host adapter differs.
(() => {
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const time = t => t ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const day = t => { const d = new Date(t), n = new Date(), y = new Date(n); y.setDate(n.getDate() - 1); return d.toDateString() === n.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }); };
  const stamp = t => day(t) + ', ' + time(t);
  const plural = (n, one, more) => n === 1 ? '1 ' + one : n + ' ' + more;
  const ROLE = { porch: 'Front porch', driveway: 'Driveway' };
  const KIND = { package: 'packages', person: 'people', vehicle: 'vehicles' };

  let tab = 'now', status = null, recent = {}, cfg = null, cams = [], streams = null, seen = '', busy = false, lastOk = null;
  let history = { kind: '', items: [], next: null };
  const shown = {}; // camera id -> {src, at}

  function title(e) {
    const n = e.count;
    if (e.kind === 'person') return 'Person at the door';
    if (e.kind === 'package') return n > 1 ? n + ' packages delivered' : 'Package delivered';
    const v = n > 1 ? n + ' vehicles' : 'Vehicle';
    return v + ({ arrived: ' arrived', left: ' left' }[e.change] || ' seen');
  }
  function tags(e, long) {
    const t = [long ? stamp(e.started_at) : time(e.started_at), e.camera_name];
    if (e.kind === 'package') t.push(e.waiting ? 'waiting outside' : 'brought in');
    if (e.greeted) t.push('greeted');
    if (e.kind === 'person' && e.ended_at && long) t.push('left ' + time(e.ended_at));
    if (e.limited) t.push('partial view');
    if (e.notified === 'failed') t.push('notification failed');
    if (e.note && !long) t.push('note');
    return t.map(esc).join(' · ');
  }
  const item = (e, long) => `<li><button type="button" class="open" data-event="${e.id}">${Host.thumbnails && e.photo ? `<img alt="" data-photo="${e.id}">` : ''}<span><b>${esc(title(e))}</b><span class="tags">${tags(e, long)}</span></span></button>${e.waiting ? `<button type="button" data-in="${e.id}">Brought in</button>` : ''}</li>`;

  // Thumbnails load one at a time, and each is asked for once.
  const thumbs = new Map(); let chain = Promise.resolve();
  function loadThumbs(root) {
    root.querySelectorAll('img[data-photo]').forEach(img => {
      const id = img.dataset.photo;
      if (thumbs.has(id)) { img.src = thumbs.get(id); return; }
      chain = chain.then(async () => {
        if (!img.isConnected) return;
        if (!thumbs.has(id)) { const p = await Host.picture('photo', id); thumbs.set(id, p.src); if (thumbs.size > 200) { const [k, s] = thumbs.entries().next().value; thumbs.delete(k); Host.done(s); } }
        img.src = thumbs.get(id);
      }).catch(() => img.remove());
    });
  }

  // ---- header ----
  function line(problem) {
    const el = $('line');
    if (problem) { el.textContent = problem + (lastOk ? ' Showing ' + time(lastOk) + '.' : ''); return; }
    if (!status) return;
    // Says "nobody" and "no packages" only while something is really looking.
    const porch = status.cameras.find(c => c.role === 'porch' && c.state !== 'off'), watching = porch && porch.state !== 'offline' && Object.values(status.detectors).some(d => ['working', 'ready'].includes(d.state)), sees = k => watching && status.coverage[k].state === 'full';
    const parts = [status.packages_waiting ? plural(status.packages_waiting, 'package', 'packages') + ' waiting outside' : sees('package') && 'No packages waiting', status.person_at_door ? 'Someone is at the door' : sees('person') && 'Nobody at the door'].filter(Boolean);
    if (!watching) parts.push('Not watching the front door');
    const off = status.cameras.filter(c => c.state === 'offline');
    if (off.length) parts.push(off.map(c => c.name).join(' and ') + (off.length > 1 ? ' are' : ' is') + ' offline');
    el.textContent = parts.join(' · ');
  }

  // ---- now ----
  function view(role) {
    const c = status.cameras.find(c => c.role === role && c.state !== 'off');
    if (!c) {
      const v = status.coverage.vehicle.state;
      return role === 'porch' ? '<figure><div class="nopic">No front porch camera yet</div><figcaption><h3>Front porch</h3><p>Add a camera in Setup to watch for packages and people.</p></figcaption></figure>'
        : `<figure><div class="nopic">No driveway camera yet</div><figcaption><h3>Driveway</h3><p>${v === 'limited' ? 'The porch camera reports the vehicles it can see. Add a driveway camera in Setup to see them all.' : 'Add a driveway camera in Setup to follow vehicles.'}</p></figcaption></figure>`;
    }
    const s = shown[c.id], watches = c.watches.map(w => KIND[w]).join(', ');
    return `<figure data-camera="${esc(c.id)}">${s ? `<img alt="${esc(c.name)}, ${ROLE[role].toLowerCase()} camera" src="${esc(s.src)}">` : `<div class="nopic">${c.state === 'offline' ? 'No picture' : 'Loading picture…'}</div>`}
      <figcaption><h3>${esc(c.name)}</h3><p data-at>${caption(c, s)}</p><p>${watches ? 'Watching for ' + watches : 'Not watching for anything'}</p></figcaption></figure>`;
  }
  const caption = (c, s) => c.state === 'offline' ? `Offline since ${time(c.since)}: ${esc(c.problem)}${s ? '. Last picture ' + time(s.at) : ''}` : s ? (Host.live ? 'Live · ' : 'Picture from ') + new Date(s.at).toLocaleTimeString() : '';
  function drawNow() {
    if (!status) return;
    const waiting = recent.waiting ?? [], last = recent.items ?? [];
    const problems = [status.detectors.protect.problem && 'UniFi Protect: ' + status.detectors.protect.problem, status.detectors.vision.problem && 'Vision service: ' + status.detectors.vision.problem, status.greeting.problem && 'Greeting: ' + status.greeting.problem, status.notify.problem && 'Notifications: ' + status.notify.problem].filter(Boolean);
    const notes = [...problems, ...status.todo.map(t => t.text)];
    $('now').innerHTML = `<div class="views">${view('porch')}${view('driveway')}</div>
      ${Host.live ? '' : '<div class="row"><button type="button" class="main" data-refresh>Update now</button></div>'}
      ${notes.length ? `<div class="note"><b>${problems.length ? 'Needs attention' : 'Left to set up'}</b><ul>${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
      ${waiting.length ? `<h2>Waiting outside</h2><ul class="list">${waiting.map(e => item(e, true)).join('')}</ul>` : ''}
      <h2>Latest</h2>${last.length ? `<ul class="list">${last.map(e => item(e, true)).join('')}</ul>` : '<p class="mut">Nothing recorded yet.</p>'}`;
    loadThumbs($('now'));
  }
  let drawn = '';
  async function refresh(force) {
    if (busy || !Host.ready()) return;
    busy = true;
    try {
      if (Host.live) status = await Host.call('status');
      else { const s = await Host.call('screen'); status = s.status; for (const [id, p] of Object.entries(s.stills)) shown[id] = { src: 'data:image/jpeg;base64,' + p.jpeg_base64, at: p.at }; }
      if (tab === 'now') {
        const key0 = JSON.stringify([status.latest, status.packages_waiting]);
        if (force || Host.live || key0 !== seen) { // the card saves its sends: it asks for events only when there are new ones
          const items = (await Host.call('events', { limit: 8 })).items;
          const waiting = status.packages_waiting ? (await Host.call('events', { waiting: true, limit: 20 })).items : [];
          recent = { items: items.filter(e => !e.waiting).slice(0, 6), waiting }; seen = key0;
        }
        const { now, detectors, ...rest } = status; // these change on every reply and aren't drawn
        const key = JSON.stringify([rest.cameras.map(({ last_picture_at, ...c }) => c), rest.todo, rest.greeting, rest.notify, rest.coverage, detectors.protect.problem, detectors.vision.problem, recent]);
        if (force || key !== drawn || !Host.live) { drawn = key; drawNow(); }
      }
      lastOk = Date.now(); line();
    } catch (e) { if (e.code === 'unauthorized') gate(e.message); else line(e.message); }
    finally { busy = false; }
  }

  // Live view: the next picture is asked for when the last one has arrived, about one a second.
  async function live() {
    for (;;) {
      await new Promise(r => setTimeout(r, 1000));
      if (tab !== 'now' || document.hidden || !status || !Host.ready()) continue;
      await Promise.all(status.cameras.filter(c => c.role && c.state !== 'off').map(async c => {
        try {
          const p = await Host.picture('frame', c.id), old = shown[c.id]; shown[c.id] = p;
          const fig = document.querySelector(`figure[data-camera="${c.id}"]`), img = fig?.querySelector('img');
          if (img) { await new Promise(r => { img.onload = img.onerror = r; img.src = p.src; }); fig.querySelector('[data-at]').innerHTML = caption({ ...c, state: 'online' }, p); } else if (fig) drawNow();
          Host.done(old?.src);
        } catch { /* the status line and the caption say why */ }
      }));
    }
  }

  // ---- history ----
  function drawHistory() {
    let last = '', html = '';
    for (const e of history.items) { const d = day(e.started_at); if (d !== last) { html += `${last ? '</ul>' : ''}<h2>${esc(d)}</h2><ul class="list">`; last = d; } html += item(e); }
    $('history').innerHTML = `<div class="chips" role="group" aria-label="Show">${[['', 'Everything'], ['package', 'Packages'], ['person', 'People'], ['vehicle', 'Vehicles']].map(([k, t]) => `<button type="button" data-kind="${k}" aria-pressed="${history.kind === k}">${t}</button>`).join('')}</div>
      ${html ? html + '</ul>' : `<p class="mut">${history.problem ? esc(history.problem) : history.loading ? 'Loading…' : 'Nothing recorded yet.'}</p>`}
      ${history.next ? '<div class="row"><button type="button" data-older>Show older</button></div>' : ''}`;
    loadThumbs($('history'));
  }
  async function loadHistory(more) {
    const h = more ? history : history = { kind: history.kind, items: [], next: null };
    h.loading = true; h.problem = ''; if (!more) drawHistory();
    try {
      const r = await Host.call('events', { limit: Host.page, ...(h.kind ? { kind: h.kind } : {}), ...(more ? { cursor: h.next } : {}) });
      if (h !== history) return;
      h.items.push(...r.items); h.next = r.next;
    } catch (e) { h.problem = e.message; if (h.items.length) line(e.message); }
    h.loading = false; if (h === history) drawHistory();
  }

  // ---- one event ----
  async function openEvent(id) {
    const e = [...history.items, ...(recent.items ?? []), ...(recent.waiting ?? [])].find(e => e.id === id), d = $('detail');
    if (!e) return;
    d.innerHTML = `<h2 id="detail-title" style="margin-top:0">${esc(title(e))}</h2><p class="mut">${tags(e, true)}</p>
      ${e.photo ? '<div data-big><p class="mut">Loading photo…</p></div>' : '<p class="mut">No photo was kept.</p>'}
      <label class="f">Note<textarea id="note" rows="2" maxlength="500">${esc(e.note)}</textarea></label>
      <p class="mut" style="margin-top:8px">Recognised by ${e.source === 'protect' ? 'UniFi Protect' : 'the vision service'}${e.confidence ? ', ' + Math.round(e.confidence * 100) + '% sure' : ''}.${e.limited ? ' The porch camera sees only part of the driveway, so vehicles can be missed.' : ''}</p>
      <div class="row"><button type="button" class="main" data-act="note">Save note</button>${e.kind === 'package' ? `<button type="button" data-act="waiting">${e.waiting ? 'Brought in' : 'Still waiting'}</button>` : ''}<button type="button" class="bad" data-act="delete">Delete</button><button type="button" data-act="close">Close</button></div><p class="msg" role="status"></p>`;
    d.onclick = async ev => {
      const b = ev.target.closest('button[data-act]'); if (!b) return;
      const act = b.dataset.act; if (act === 'close') return d.close();
      if (act === 'delete' && b.textContent !== 'Delete for good') { b.textContent = 'Delete for good'; return; }
      b.disabled = true;
      try {
        if (act === 'delete') await Host.call('event_delete', { id });
        else await Host.call('event_update', { id, ...(act === 'note' ? { note: $('note').value.trim() || null } : { waiting: !e.waiting }) });
        d.close(); after();
      } catch (x) { b.disabled = false; const m = d.querySelector('.msg'); m.className = 'msg bad'; m.textContent = x.message; }
    };
    d.showModal();
    if (e.photo) {
      const box = d.querySelector('[data-big]');
      try { const p = await Host.picture('photo', id); box.innerHTML = `<img alt="${esc(title(e))}">`; box.firstChild.src = p.src; d.addEventListener('close', () => Host.done(p.src), { once: true }); }
      catch (x) { box.innerHTML = `<p class="mut">${esc(x.message)}</p>`; }
    }
  }
  const after = () => { if (tab === 'history') loadHistory(); refresh(true); };

  // ---- setup ----
  // [setting, label, type, help]. Every setting the service has is here (a test compares the two lists).
  const FORMS = [
    ['Camera server', 'Most cameras come through go2rtc, which keeps the camera’s own password.', [['go2rtc_url', 'go2rtc address', 'text', 'For example http://192.168.1.20:1984']]],
    ['What to record', '', [['watch.package', 'Packages at the front door', 'bool'], ['watch.person', 'People at the front door', 'bool'], ['watch.vehicle', 'Vehicles arriving and leaving', 'bool'], ['detection.porch_sees_driveway', 'Until there is a driveway camera, use the porch camera for vehicles', 'bool', 'Those events are marked “partial view”.']]],
    ['Detection: UniFi Protect', 'Uses what the cameras recognise themselves. Free, and the quickest.', [['protect.host', 'Console address', 'text'], ['protect.username', 'Local user with view-only access', 'text'], ['protect.fingerprint256', 'Certificate fingerprint', 'text', 'Read it, compare it with the console’s certificate, then save.'], ['protect.poll_s', 'Seconds between checks', 'int']], ['protect_password'], ['fingerprint', 'Read fingerprint']],
    ['Detection: vision service', 'Looks at a picture when something changed. It recognises packages and counts vehicles. Pictures leave the house, and each look may cost money.', [['vision.url', 'Service address', 'text', 'A Clef decision endpoint, ending in /v1/clef'], ['detection.max_looks_per_hour', 'Looks an hour, at most', 'int'], ['detection.interval_s', 'Seconds between picture checks', 'int', 'The change check is made in the house and is free.'], ['detection.sensitivity', 'Sensitivity to change', ['low', 'normal', 'high']], ['detection.recheck_s', 'Look anyway after this many seconds', 'int', '0 turns this off.']], ['vision_token']],
    ['Greeting', 'Spoken when someone comes to the door.', [['greeting.enabled', 'Greet visitors aloud', 'bool'], ['greeting.text', 'What it says', 'text'], ['greeting.sonos_url', 'Speaker service address', 'text', 'The Sonos HTTP API, for example http://192.168.1.20:5005'], ['greeting.room', 'Speaker', 'text', 'The Sonos room name'], ['greeting.volume', 'Volume', 'int'], ['greeting.cooldown_s', 'Seconds before it speaks again', 'int'], ['greeting.quiet_from', 'Silent from', 'time'], ['greeting.quiet_to', 'Silent until', 'time', 'The same time twice: never silent.']], [], ['test_greeting', 'Say it now']],
    ['Notifications', Host.kind === 'web' ? 'Sent from the house. The Bridgit applet shows its own notices on the phone, for the kinds chosen here.' : 'This phone shows notices for the kinds chosen here. The rest is for messages sent from the house to another service.', [['notify.package', 'Packages', 'bool'], ['notify.person', 'People', 'bool'], ['notify.vehicle', 'Vehicles', 'bool'], ['notify.quiet_from', 'None from', 'time'], ['notify.quiet_to', 'None until', 'time'], ['notify.enabled', 'Also send to the address below', 'bool'], ['notify.format', 'Format', ['json', 'ntfy']]], ['webhook_url', 'webhook_secret'], ['test_notification', 'Send a test']],
    ['History', '', [['retention.days', 'Days to keep events', 'int'], ['retention.max_events', 'Events to keep, at most', 'int'], ['retention.visitor_photos', 'Keep photos of visitors', 'bool', 'Off: visits are recorded without a photo.'], ['timezone', 'Time zone', 'text', 'For quiet hours, for example America/Chicago']]]
  ];
  const SECRET = { protect_password: 'Password', vision_token: 'Access token', webhook_url: 'Address to send to', webhook_secret: 'Signing key (optional)' };
  const at = (o, path) => path.split('.').reduce((x, k) => x?.[k], o);
  function field([path, label, type, help]) {
    const v = at(cfg.settings, path), id = 'f-' + path, small = help ? `<small id="${id}-h">${esc(help)}</small>` : '', d = help ? ` aria-describedby="${id}-h"` : '';
    if (type === 'bool') return `<div class="f check"><input type="checkbox" id="${id}" data-path="${path}"${v ? ' checked' : ''}${d}><label for="${id}">${esc(label)}</label>${small}</div>`;
    const input = Array.isArray(type) ? `<select id="${id}" data-path="${path}"${d}>${type.map(o => `<option${o === v ? ' selected' : ''}>${o}</option>`).join('')}</select>`
      : `<input id="${id}" data-path="${path}" type="${{ int: 'number', time: 'time' }[type] || 'text'}" value="${esc(v)}"${d} autocomplete="off">`;
    return `<div class="f"><label for="${id}">${esc(label)}</label>${input}${small}</div>`;
  }
  function secret(name, label = SECRET[name]) {
    const set = cfg.secrets[name]?.configured;
    return `<div class="f" data-secret="${esc(name)}"><label for="s-${esc(name)}">${esc(label)}</label>${Host.secrets ? `<input id="s-${esc(name)}" type="password" autocomplete="new-password" placeholder="${set ? 'Saved. Type to replace' : 'Not set'}">` : ''}<small>${set ? 'Saved' : 'Not set'}.${Host.secrets ? set ? ' It is never shown.' : '' : ' Set it on the monitor’s own page.'}</small></div>`;
  }
  async function loadSetup() {
    $('setup').innerHTML = '<p class="mut">Loading…</p>';
    try { cfg = await Host.call('config'); cams = (await Host.call('cameras')).cameras; }
    catch (e) { $('setup').innerHTML = `<p class="msg bad">${esc(e.message)}</p><div class="row"><button type="button" data-reload>Try again</button></div>`; return; }
    $('setup').innerHTML = `<h2>Cameras</h2><p class="mut" style="margin-bottom:12px">The front porch camera watches for packages and people. The driveway camera watches vehicles.</p><div id="cams"></div>
      ${FORMS.map(([name, about, fields, secrets = [], extra], i) => `<h2>${name}</h2><form data-form="${i}" novalidate>${about ? `<p class="mut" style="margin-bottom:12px">${about}</p>` : ''}<div class="fields">${fields.map(field).join('')}${secrets.map(s => secret(s)).join('')}</div><div class="row"><button class="main">Save</button>${extra ? `<button type="button" data-extra="${extra[0]}">${extra[1]}</button>` : ''}<p class="msg" role="status"></p></div></form>`).join('')}
      ${Host.kind === 'web' ? '<div class="row"><button type="button" data-leave>Forget the access key on this device</button></div>' : ''}`;
    drawCams(); findStreams();
  }
  async function findStreams() { try { streams = (await Host.call('streams')).streams; } catch { streams = null; } const l = $('streams'); if (l) l.innerHTML = (streams ?? []).map(s => `<option value="${esc(s)}">`).join(''); }
  function camForm(c) {
    const id = c ? c.id : 'new', go = !c || c.source.type === 'go2rtc';
    return `<div class="fields">
      <div class="f"><label for="c-name-${id}">Name</label><input id="c-name-${id}" name="name" maxlength="60" value="${esc(c?.name)}"></div>
      <div class="f"><label for="c-role-${id}">Job</label><select id="c-role-${id}" name="role">${[['porch', 'Front porch: packages and people'], ['driveway', 'Driveway: vehicles'], ['', 'None for now']].map(([v, t]) => `<option value="${v}"${(c?.role ?? '') === v && (c || v) || (!c && v === (cams.some(x => x.role === 'porch') ? 'driveway' : 'porch')) ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
      <div class="f"><label for="c-type-${id}">Picture comes from</label><select id="c-type-${id}" name="type"><option value="go2rtc"${go ? ' selected' : ''}>go2rtc</option><option value="rtsp"${go ? '' : ' selected'}>The camera itself (RTSP)</option></select></div>
      <div class="f" data-go${go ? '' : ' hidden'}><label for="c-stream-${id}">go2rtc stream</label><input id="c-stream-${id}" name="stream" list="streams" autocomplete="off" value="${esc(c?.source.stream)}"></div>
      <div class="f" data-rtsp${go ? ' hidden' : ''}><label for="c-url-${id}">Camera address</label>${Host.secrets ? `<input id="c-url-${id}" name="url" type="password" autocomplete="new-password" placeholder="${c?.address_configured ? 'Saved. Type to replace' : 'rtsp://user:password@192.168.1.30/stream'}">` : ''}<small>${Host.secrets ? 'Kept on the monitor and never shown again.' : 'Set it on the monitor’s own page.'}</small></div>
      <div class="f"><label for="c-pid-${id}">UniFi Protect camera id (optional)</label><input id="c-pid-${id}" name="protect_id" autocomplete="off" value="${esc(c?.protect_id)}"></div>
      ${c ? `<div class="f check"><input type="checkbox" id="c-on-${id}" name="enabled"${c.enabled ? ' checked' : ''}><label for="c-on-${id}">Switched on</label></div>` : ''}</div>`;
  }
  function drawCams() {
    $('cams').innerHTML = `<datalist id="streams">${(streams ?? []).map(s => `<option value="${esc(s)}">`).join('')}</datalist>` + cams.map(c => `<div class="cam"><h3>${esc(c.name)}</h3><p class="mut">${ROLE[c.role] ?? 'No job'}${c.enabled ? '' : ' · switched off'}${c.role && c.enabled ? c.view_confirmed ? ' · view checked' : ' · <b>view not checked yet</b>' : ''}</p>
      <div data-look="${esc(c.id)}"></div><div class="row"><button type="button" ${c.role && !c.view_confirmed ? 'class="main" ' : ''}data-check="${esc(c.id)}">Check its view</button></div>
      <details><summary>Change this camera</summary><form data-cam="${esc(c.id)}" novalidate style="border:0;padding:0;margin:8px 0 0">${camForm(c)}<div class="row"><button class="main">Save</button><button type="button" class="bad" data-remove="${esc(c.id)}">Remove</button><p class="msg" role="status"></p></div></form></details></div>`).join('')
      + `<div class="cam"><details${cams.length ? '' : ' open'}><summary>Add a camera</summary><form data-cam="" novalidate style="border:0;padding:0;margin:8px 0 0">${camForm(null)}<div class="row"><button class="main">Add camera</button><p class="msg" role="status"></p></div></form></details></div>`;
  }
  async function reloadCams() { [cfg, { cameras: cams }] = [await Host.call('config'), await Host.call('cameras')]; drawCams(); refresh(true); }
  async function checkView(id) {
    const c = cams.find(c => c.id === id), box = document.querySelector(`[data-look="${id}"]`);
    box.innerHTML = '<p class="mut">Getting a picture…</p>';
    try {
      const p = await Host.picture('frame', id);
      box.innerHTML = `<img alt="Current view of ${esc(c.name)}">${c.role ? `<p>${c.role === 'porch' ? 'Can you see the front door and the ground where parcels are left?' : 'Can you see the driveway where vehicles stop?'}</p><div class="row"><button type="button" class="main" data-confirm="${esc(id)}">Yes, this view works</button></div>` : ''}<p class="msg" role="status"></p>`;
      const img = box.querySelector('img'); img.onload = () => Host.done(p.src); img.src = p.src;
    } catch (e) { box.innerHTML = `<p class="msg bad" role="status">${esc(e.message)}</p>`; }
  }
  const say = (el, text, ok) => { const m = el.querySelector('.msg'); m.className = 'msg ' + (ok ? 'ok' : 'bad'); m.textContent = text; };

  async function saveForm(form) {
    const [, , fields, secrets = []] = FORMS[form.dataset.form], set = {};
    for (const [path, , type] of fields) {
      const el = form.querySelector(`[data-path="${path}"]`), v = type === 'bool' ? el.checked : el.value.trim() === '' ? null : type === 'int' ? Number(el.value) : el.value.trim();
      if (v === at(cfg.settings, path)) continue;
      path.split('.').reduce((o, k, i, a) => i === a.length - 1 ? o[k] = v : o[k] ??= {}, set);
    }
    if (Object.keys(set).length) {
      const r = await Host.call('config_set', { set, if_revision: cfg.revision });
      Object.assign(cfg, { settings: r.settings, revision: r.revision });
      for (const [path, , type] of fields) { const el = form.querySelector(`[data-path="${path}"]`), v = at(cfg.settings, path); if (type === 'bool') el.checked = v; else el.value = v ?? ''; } // what was really saved
    }
    if (Host.secrets) for (const name of secrets) {
      const box = form.querySelector(`[data-secret="${name}"]`), input = box.querySelector('input');
      if (!input.value) continue;
      await Host.call('secret_set', { name, value: input.value });
      cfg.secrets[name] = { configured: true }; box.outerHTML = secret(name);
    }
  }
  async function saveCam(form) {
    const id = form.dataset.cam, f = form.elements, type = f.type.value;
    const camera = { name: f.name.value, role: f.role.value || null, source: type === 'go2rtc' ? { type, stream: f.stream.value.trim() } : { type }, protect_id: f.protect_id.value.trim() || null, ...(id ? { enabled: f.enabled.checked } : {}) };
    const saved = await Host.call(id ? 'camera_update' : 'camera_add', { ...(id ? { id } : {}), camera });
    if (type === 'rtsp' && f.url?.value) { try { await Host.call('secret_set', { name: 'rtsp:' + saved.id, value: f.url.value }); } catch (e) { await reloadCams(); throw e; } }
    await reloadCams();
  }

  // ---- access key ----
  function gate(problem) {
    $('gate').hidden = false; for (const s of ['now', 'history', 'setup']) $(s).hidden = true; document.querySelector('nav').hidden = true; $('line').textContent = 'Locked';
    $('gate').innerHTML = `<form id="key-form" style="margin-top:16px"><div class="f"><label for="key">Access key</label><input id="key" type="password" autocomplete="current-password"><small>Made on the monitor with: front-door-monitor access add</small></div><div class="row"><button class="main">Open</button><p class="msg bad" role="status">${esc(problem)}</p></div></form>`;
    $('key').focus();
  }
  function show(name) {
    tab = name; $('gate').hidden = true; document.querySelector('nav').hidden = false;
    document.querySelectorAll('nav button').forEach(b => b.dataset.tab === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
    for (const s of ['now', 'history', 'setup']) $(s).hidden = s !== name;
    if (name === 'now') { drawNow(); refresh(true); } else if (name === 'history') loadHistory(); else loadSetup();
  }

  // ---- events ----
  document.addEventListener('submit', async ev => {
    ev.preventDefault(); const form = ev.target, b = form.querySelector('button.main');
    if (form.id === 'key-form') { Host.enter($('key').value); if (Host.ready()) { status = null; show('now'); } return; }
    b.disabled = true;
    try { if (form.dataset.form) { await saveForm(form); say(form, 'Saved', true); refresh(true); } else await saveCam(form); }
    catch (e) {
      if (!form.isConnected) return line(e.message);
      say(form, e.message, false); const bad = form.querySelector(`[data-path="${e.field}"]`) ?? form.elements[String(e.field).replace('source.', '')]; bad?.focus?.();
      if (e.code === 'revision_conflict') form.querySelector('.msg').insertAdjacentHTML('afterend', '<button type="button" data-reload>Load again</button>');
    }
    b.disabled = false;
  });
  document.addEventListener('change', ev => { if (ev.target.name === 'type') { const f = ev.target.form, go = ev.target.value === 'go2rtc'; f.querySelector('[data-go]').hidden = !go; f.querySelector('[data-rtsp]').hidden = go; } });
  document.addEventListener('click', async ev => {
    const b = ev.target.closest('button'); if (!b) return; const d = b.dataset;
    if (d.tab) show(d.tab);
    else if (d.event) openEvent(d.event);
    else if (d.in) { b.disabled = true; try { await Host.call('event_update', { id: d.in, waiting: false }); after(); } catch (e) { b.disabled = false; line(e.message); } }
    else if ('refresh' in d) { b.disabled = true; await refresh(true); b.disabled = false; }
    else if (d.kind !== undefined) { history.kind = d.kind; loadHistory(); }
    else if ('older' in d) { b.disabled = true; loadHistory(true); }
    else if ('reload' in d) loadSetup();
    else if ('leave' in d) { Host.leave(); status = null; gate(''); }
    else if (d.check) checkView(d.check);
    else if (d.confirm) { b.disabled = true; try { await Host.call('camera_update', { id: d.confirm, camera: { view_confirmed: true } }); await reloadCams(); } catch (e) { b.disabled = false; say(b.closest('[data-look]'), e.message, false); } }
    else if (d.remove) { if (b.textContent !== 'Remove for good') { b.textContent = 'Remove for good'; return; } try { await Host.call('camera_remove', { id: d.remove }); await reloadCams(); } catch (e) { say(b.form, e.message, false); } }
    else if (d.extra) {
      const form = b.form; b.disabled = true; say(form, 'Working…', true);
      try {
        if (d.extra === 'fingerprint') { const r = await Host.call('protect_fingerprint', { host: form.querySelector('[data-path="protect.host"]').value.trim() }); form.querySelector('[data-path="protect.fingerprint256"]').value = r.fingerprint256; say(form, 'Compare it, then save.', true); }
        else { await saveForm(form); await Host.call(d.extra); say(form, 'Done', true); }
      } catch (e) { say(form, e.message, false); }
      b.disabled = false;
    }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastOk > 5000) refresh(); });

  setInterval(() => { if (!document.hidden && tab !== 'setup' && !$('detail').open) refresh(); }, Host.refresh);
  if (Host.live) live();
  if (Host.ready()) show('now'); else gate('');
})();
