// The portal, the same on the house page and on the phone card. Host is the only part that differs.
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const VERDICT = { clean: 'Clean', messy: 'A bit messy', dirty: 'Needs cleaning', busy: 'In use', unclear: 'Couldn’t tell' };
const AREA = { counters: 'Counters', sink: 'Sink', stove: 'Stove', floor: 'Floor' };
const AREA_STATE = { clean: 'Clean', messy: 'A bit messy', dirty: 'Needs cleaning', not_in_view: 'Not in view', unsure: 'Not sure' };
const ITEM = { dishes: 'Used dishes', food: 'Food left out', pans: 'Used pans', rubbish: 'Rubbish' };
const DAYS = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const JUDGED = ['clean', 'messy', 'dirty'], tone = v => 'v-' + (JUDGED.includes(v) ? v : 'none');
const time = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const ago = t => { const m = Math.round((Date.now() - Date.parse(t)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const span = c => time(c.at) === time(c.until) ? time(c.at) : `${time(c.at)} – ${time(c.until)}`;
const dayName = d => { const now = new Date(), key = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`, y = new Date(now); y.setDate(now.getDate() - 1); return d === key(now) ? 'Today' : d === key(y) ? 'Yesterday' : new Date(d + 'T12:00:00').toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }); };
const KITCHEN = '<svg viewBox="0 0 92 60" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" aria-hidden="true"><path d="M3 32h86v25H3zM3 39h86M31 39v18M61 39v18M38 32V22a5 5 0 0 1 10 0v2M66 32l2-9h16l2 9M3 3h24v14H3zM65 3h24v11H65z"/></svg>';

let S = null, C = null, W = null, tab = 'now', live = null, liveBusy = false, hist = { items: [], next: null, filter: '' }, found = null, timer;
const put = (el, html) => { if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; } };
const slot = (name, html) => { const el = document.querySelector(`[data-slot=${name}]`); if (el) put(el, html); };
function say(text, ok = false) { const m = $('message'); m.hidden = !text; m.textContent = text || ''; m.className = ok ? 'ok' : ''; clearTimeout(say.t); if (ok) say.t = setTimeout(() => say(''), 4000); }
const canEdit = () => C?.access !== 'view';

// ---- Now ----
const STATE = { waiting_for_camera: ['Waiting for the camera', 'warn'], waiting_for_vision: ['Vision service not set up', 'warn'], nothing_chosen: ['Nothing chosen to check', 'warn'], paused: ['Paused', ''], problem: ['Needs attention', 'bad'], outside_hours: ['Outside hours', ''], watching: ['Watching', 'ok'] };
function camera() {
  const c = S.camera, bare = x => `<div class="view bare"><div>${x}</div></div>`;
  if (c.state === 'not_added') {
    const hit = c.nearby[0], where = Host.web ? '' : `<p class="soft">Add it on the monitor’s own page${S.page_url ? `: ${esc(S.page_url)}` : ''}, where its password stays in the house.</p>`;
    return bare(`${KITCHEN}<h2>${hit ? `Found a Tapo ${esc(hit.model ?? 'camera')}` : 'No camera yet'}</h2><p class="soft">${hit ? `At ${esc(hit.host)}. Add it to start watching.` : c.search_problem ? `Everything else is running. The network can’t be searched: ${esc(c.search_problem)}. Add the camera by its address.` : c.searching ? 'Everything else is running. The monitor looks for a Tapo camera on the network every few minutes.' : 'Everything else is running.'}</p>${where}${Host.web && canEdit() ? `<button class="main" data-do="open-camera">${hit ? 'Add this camera' : 'Add the camera'}</button>` : ''}`);
  }
  if (c.state === 'off') return bare(`${KITCHEN}<h2>${esc(c.name)} is switched off</h2>${canEdit() ? '<button data-do="camera-on">Switch on</button>' : ''}`);
  if (c.state === 'offline') return bare(`${KITCHEN}<h2>${esc(c.name)} isn’t answering</h2><p>${esc(c.problem)}</p><p class="soft">Since ${time(c.since)}. Tried again every minute.</p>${c.moved_to && canEdit() ? `<button class="main" data-do="moved" data-host="${esc(c.moved_to)}">It’s now at ${esc(c.moved_to)}. Use that</button>` : ''}`);
  return live ? `<div class="view"><img src="${esc(live.src)}" alt="The kitchen now"><span class="stamp">${esc(c.name)} · ${time(live.at)}</span></div>` : `<div class="view"><p class="soft">${c.state === 'connecting' ? 'Connecting to the camera…' : 'Getting the picture…'}</p></div>`;
}
function verdict() {
  const k = S.kitchen, l = S.last_check;
  if (!k) return `<div class="verdict v-none"><b>No verdict yet</b><span class="soft">${{ waiting_for_camera: 'The first check runs as soon as the camera is added.', waiting_for_vision: 'Pictures work. Rating them needs the vision service.', nothing_chosen: 'Choose what to check in Setup.', paused: 'Checks are paused.', outside_hours: 'The first check runs when the chosen hours start.' }[S.monitor.state] ?? (l ? `Last look ${ago(l.until)}: ${VERDICT[l.verdict].toLowerCase()}.` : 'The first check is on its way.')}</span></div>`;
  const areas = Object.entries(k.areas).map(([a, v]) => `<li class="${tone(v.state)}"><b>${AREA[a]}</b><span>${AREA_STATE[v.state]}</span></li>`).join('');
  return `<div class="verdict ${tone(k.verdict)}"><b>${VERDICT[k.verdict]}</b><span class="soft">Checked ${ago(k.until)}${k.readings > 1 ? `, the same since ${time(k.at)}` : ''}</span></div><ul class="areas">${areas}</ul>${k.items.length ? `<div class="row"><h3>Left out</h3><ul class="chips">${k.items.map(i => `<li>${ITEM[i]}</li>`).join('')}</ul></div>` : ''}${l ? `<p class="soft">Last look ${ago(l.until)}: ${l.verdict === 'busy' ? 'someone was in the kitchen, so it wasn’t rated' : 'the kitchen couldn’t be judged from the picture'}.</p>` : ''}`;
}
function todos() { const l = S.todo.filter(t => t.id !== 'add_camera' && t.id !== 'camera_moved'); return l.length ? `<div class="card"><h2>To finish or fix</h2><ul class="how">${l.map(t => `<li>${esc(t.text)}</li>`).join('')}</ul></div>` : ''; }
const total = d => JUDGED.reduce((n, v) => n + d[v], 0);
function numbers() {
  const t = S.today, n = total(t), max = W ? Math.max(1, ...W.days.map(total)) : 1;
  const legend = d => `<div class="legend">${JUDGED.map(v => `<span class="${tone(v)}"><i class="dot"></i>${VERDICT[v]}${d ? ` <b>${d[v]}</b>` : ''}</span>`).join('')}</div>`;
  const today = `<div class="card"><h2>Today</h2>${n ? `<div class="split" role="img" aria-label="${JUDGED.map(v => `${VERDICT[v]} ${t[v]}`).join(', ')}">${JUDGED.filter(v => t[v]).map(v => `<i class="${tone(v)}" style="flex:${t[v]}"></i>`).join('')}</div>${legend(t)}` : '<p class="soft">No rated checks yet today.</p>'}</div>`;
  if (!W || !W.days.some(total)) return today;
  return today + `<div class="card"><h2>Checks in the last 7 days</h2>${legend()}<div class="week">${W.days.map(d => `<button type="button" aria-label="${dayName(d.day)}: ${JUDGED.map(v => `${d[v]} ${VERDICT[v].toLowerCase()}`).join(', ')}">${[...JUDGED].reverse().filter(v => d[v]).map(v => `<i class="${tone(v)}" style="height:${Math.max(3, d[v] / max * 92)}%"></i>`).join('')}<span class="tip">${dayName(d.day)}<br>${JUDGED.map(v => `${VERDICT[v]}: ${d[v]}`).join('<br>')}</span></button>`).join('')}</div><div class="days">${W.days.map((d, i) => { const w = new Date(d.day + 'T12:00:00').toLocaleDateString([], { weekday: 'short' }); return `<span>${i === 6 ? `<b>${w}</b>` : w}</span>`; }).join('')}</div>
<details><summary>Show as a table</summary><table><tr><th>Day</th>${JUDGED.map(v => `<th>${VERDICT[v]}</th>`).join('')}</tr>${W.days.map(d => `<tr><td>${dayName(d.day)}</td>${JUDGED.map(v => `<td>${d[v]}</td>`).join('')}</tr>`).join('')}</table></details></div>`;
}
function drawNow() {
  if (!S) return;
  const [text, kind] = STATE[S.monitor.state] ?? ['', '']; $('state').textContent = text; $('state').className = 'pill ' + kind;
  if (!$('now').firstChild) $('now').innerHTML = '<div data-slot="camera"></div><div class="card" data-slot="verdict"></div><div class="row" data-slot="actions"></div><div data-slot="todo"></div><div data-slot="numbers" style="display:grid;gap:14px"></div>';
  slot('camera', camera()); slot('verdict', verdict());
  slot('actions', canEdit() && S.camera.state !== 'not_added' ? `<button class="main" data-do="check">Check now</button><button data-do="pause">${S.monitor.state === 'paused' ? 'Resume' : 'Pause'}</button>${S.monitor.next_check_at && S.monitor.state === 'watching' ? `<small>Next check ${Date.parse(S.monitor.next_check_at) - Date.now() < 60000 ? 'in a moment' : `at ${time(S.monitor.next_check_at)}`}</small>` : ''}` : '');
  slot('todo', todos()); slot('numbers', numbers());
}
async function refreshPicture() {
  if (liveBusy || S?.camera.state !== 'online' || tab !== 'now' || document.hidden) return; liveBusy = true;
  try { const p = await Host.picture('frame'), old = live; live = p; drawNow(); if (old) Host.done(old.src); } catch { /* the next status says why */ } finally { liveBusy = false; }
}
async function refresh(first = false) {
  clearTimeout(timer);
  try {
    if (Host.web) { S = await Host.call('status'); if (first || !W || refresh.n++ % 12 === 0) W = await Host.call('summary'); }
    else { const r = await Host.call('screen'); S = r.status; if (r.still) live = { src: 'data:image/jpeg;base64,' + r.still.jpeg_base64, at: r.still.at }; if (first) W = await Host.call('summary'); }
    if (!C) C = await Host.call('config');
    if (refresh.down) { say(''); refresh.down = false; }
    $('tabs').hidden = false; if (tab === 'now') $('now').hidden = false; drawNow(); if (Host.web) refreshPicture();
  } catch (e) { if (e.code === 'unauthorized' && Host.web) return lock('That key isn’t valid.'); say(e.message); refresh.down = true; }
  timer = setTimeout(refresh, Host.refresh);
}
refresh.n = 1;

// ---- History ----
async function loadHistory(more) {
  const f = hist.filter;
  try { const r = await Host.call('checks', { limit: Host.page, ...(f ? { verdict: f } : {}), ...(more ? { cursor: hist.next } : {}) }); if (f !== hist.filter) return; hist.items = more ? [...hist.items, ...r.items] : r.items; hist.next = r.next; drawHistory(); }
  catch (e) { say(e.message); }
}
function drawHistory() {
  const seg = [['', 'All'], ['needs_cleaning', 'Not clean'], ['clean', 'Clean']]; let day = '';
  put($('history'), `<div class="seg" role="group" aria-label="Show">${seg.map(([v, t]) => `<button data-do="filter" data-v="${v}" aria-pressed="${hist.filter === v}">${t}</button>`).join('')}</div>${hist.items.length ? '' : `<p class="soft">${hist.filter ? 'No checks like that yet.' : 'No checks yet. Each one appears here with its picture.'}</p>`}<ul class="checks">${hist.items.map((c, i) => `${c.day !== day ? (day = c.day, `<li><h3>${dayName(c.day)}</h3></li>`) : ''}<li><button data-do="detail" data-i="${i}" class="${tone(c.verdict)}">${c.photo && Host.web ? `<img class="thumb" data-photo="${c.id}" alt="">` : `<span class="thumb${Host.web ? '' : ' tiny'}"></span>`}<div><b>${VERDICT[c.verdict]}</b><small>${c.needs_cleaning.length ? c.needs_cleaning.map(t => AREA[t.area]).join(', ') : c.verdict === 'busy' ? 'Someone was in the kitchen' : c.verdict === 'clean' ? 'Nothing to do' : 'Too dark, blocked or out of view'}</small></div><time><small>${span(c)}</small></time></button></li>`).join('')}</ul>${hist.next ? '<button data-do="more">Show earlier</button>' : ''}`);
  const seen = new IntersectionObserver(l => l.filter(x => x.isIntersecting).forEach(x => { seen.unobserve(x.target); Host.picture('photo', x.target.dataset.photo).then(p => { x.target.src = p.src; }, () => {}); }));
  document.querySelectorAll('img[data-photo]:not([src])').forEach(i => seen.observe(i));
}
async function detail(c) {
  const d = $('detail');
  d.innerHTML = `<div class="${tone(c.verdict)}"><div class="row apart"><h2><i class="dot"></i>${VERDICT[c.verdict]}</h2><button data-do="close">Close</button></div><div class="view" id="big"><p class="soft">${c.photo ? 'Getting the picture…' : c.verdict === 'busy' ? 'Pictures with people in them aren’t kept.' : 'No picture was kept.'}</p></div><p class="soft">${dayName(c.day)}, ${span(c)}${c.readings > 1 ? `. ${c.readings} checks saw the same picture` : ''}${c.reason === 'manual' ? '. Asked for' : ''}</p>${Object.keys(c.areas).length ? `<ul class="areas">${Object.entries(c.areas).map(([a, v]) => `<li class="${tone(v.state)}"><b>${AREA[a]}</b><span>${AREA_STATE[v.state]}</span></li>`).join('')}</ul>` : ''}${c.items.length ? `<div class="row"><h3>Left out</h3><ul class="chips">${c.items.map(i => `<li>${ITEM[i]}</li>`).join('')}</ul></div>` : ''}${canEdit() ? `<div class="row"><button class="risk" data-do="delete" data-id="${c.id}">Delete this check</button></div>` : ''}</div>`;
  d.showModal();
  if (c.photo) try { const p = await Host.picture('photo', c.id); if ($('big')) $('big').innerHTML = `<img src="${esc(p.src)}" alt="The kitchen at ${time(c.at)}">`; } catch (e) { if ($('big')) $('big').innerHTML = `<p class="soft">${esc(e.message)}</p>`; }
}

// ---- Setup ----
const get = p => p.split('.').reduce((o, k) => o?.[k], C.settings), off = () => canEdit() ? '' : ' disabled';
const toggle = (p, label, note) => `<label class="set"><span>${label}${note ? `<small>${note}</small>` : ''}</span><input type="checkbox" data-set="${p}"${get(p) ? ' checked' : ''}${off()}></label>`;
const pick = (p, label, options, note) => { const v = get(p), o = options.some(([x]) => x === v) ? options : [[v, String(v)], ...options]; return `<label class="set"><span>${label}${note ? `<small>${note}</small>` : ''}</span><select data-set="${p}"${off()}>${o.map(([x, t]) => `<option value="${esc(JSON.stringify(x))}"${x === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`; };
const clock = (p, label, note, empty = true) => `<label class="set"><span>${label}${note ? `<small>${note}</small>` : ''}</span><input type="time" data-set="${p}" value="${get(p) ?? ''}"${empty ? '' : ' required'}${off()}></label>`;
const many = (n, one, more) => [n, `${n} ${n === 1 ? one : more}`];
const secret = (name, label, note, type = 'password') => `<form data-secret="${name}" class="field"><label class="field">${label} <small>${C.secrets[name].configured ? 'Saved. Enter a new one to replace it.' : note}</small><input type="${type}" name="value" autocomplete="off" required${off()}></label><div class="row"><button${off()}>Save</button>${C.secrets[name].configured ? `<button type="button" class="risk" data-do="forget" data-name="${name}"${off()}>Remove</button>` : ''}</div></form>`;
const elsewhere = what => `<p class="soft">${what} on the monitor’s own page${S?.page_url ? `: ${esc(S.page_url)}` : ''}. Passwords don’t go through the phone.</p>`;
function cameraForm() {
  const c = S?.camera ?? {}, near = found ?? c.nearby ?? [], added = c.state && c.state !== 'not_added';
  return `<ol class="steps"><li>Plug the camera in and add it in the Tapo app, on the house Wi-Fi.</li><li>In the Tapo app, open the camera’s settings, then Advanced settings, then Camera Account. Make a user name and password there.</li><li>Point it at the counters, sink, stove and floor, from high up.</li></ol>
<div class="row"><button type="button" data-do="find">Find cameras</button>${near.length ? near.map(n => `<button type="button" data-do="use" data-host="${esc(n.host)}">${esc(n.model ?? 'Camera')} at ${esc(n.host)}</button>`).join('') : found ? '<small>No camera answered. It can still be added by its address: Tapo app, Settings, Device info.</small>' : ''}</div>
<form id="camera-form" class="card" style="padding:0;border:0"><label class="field">Address<input name="host" inputmode="decimal" placeholder="192.168.1.85" autocomplete="off" required></label><label class="field">Camera Account user name<input name="username" autocomplete="off" autocapitalize="none" required></label><label class="field">Camera Account password<input name="password" type="password" autocomplete="off" required></label><label class="field">Name<input name="name" maxlength="60" value="${esc(added ? c.name : 'Kitchen camera')}" required></label><div class="row"><button class="main">${added ? 'Test and replace' : 'Test and add'}</button><small id="camera-result" role="status"></small></div></form>`;
}
function cameraCard() {
  const c = S?.camera, added = c && c.state !== 'not_added';
  const about = added ? `<div class="set"><span>${esc(c.name)}<small>${esc(c.model ?? 'Tapo camera')} at ${esc(c.host)}</small></span><span class="pill ${{ online: 'ok', offline: 'bad' }[c.state] ?? ''}">${{ online: 'Working', offline: 'Not answering', connecting: 'Connecting', off: 'Off' }[c.state]}</span></div>${canEdit() ? `<div class="row"><button data-do="${c.state === 'off' ? 'camera-on' : 'camera-off'}">${c.state === 'off' ? 'Switch on' : 'Switch off'}</button><button class="risk" data-do="camera-remove">Remove</button></div>` : ''}` : '';
  const form = !canEdit() ? '' : !Host.web ? elsewhere(added ? 'Replace the camera' : 'Add the camera') : added ? `<details><summary>Replace the camera or its account</summary>${cameraForm()}</details>` : cameraForm();
  return `<div class="card" id="camera-card"><h2>Camera</h2>${about}${form}</div>`;
}
function drawSetup(how) {
  if (!C) return; const looks = [2, 4, 6, 10, 20, 30, 60].map(n => [n, `${n} an hour`]);
  $('setup').innerHTML = `${canEdit() ? '' : '<p class="soft">This access key can look but not change things.</p>'}${cameraCard()}
<div class="card"><h2>What is checked</h2>${Object.keys(AREA).map(a => toggle('checks.' + a, AREA[a])).join('')}</div>
<div class="card"><h2>When</h2>${toggle('paused', 'Pause all checks')}${pick('schedule.every_min', 'Take a picture', [[5, 'Every 5 minutes'], [10, 'Every 10 minutes'], [15, 'Every 15 minutes'], [30, 'Every 30 minutes'], [60, 'Every hour'], [120, 'Every 2 hours'], [240, 'Every 4 hours']])}${clock('schedule.from', 'From', 'Leave both empty for all day')}${clock('schedule.to', 'Until')}<div class="set"><span>Days</span><span class="week-days">${Object.entries(DAYS).map(([d, t]) => `<label>${t}<input type="checkbox" data-day="${d}"${get('schedule.days').includes(d) ? ' checked' : ''}${off()}></label>`).join('')}</span></div>${toggle('detection.wait_for_empty', 'Wait until nobody is in view', 'A kitchen in use isn’t rated')}</div>
<div class="card"><h2>Ratings</h2><p class="soft">A picture goes to the vision service only when it changed or the last answer is old. It can show people. Each one costs a little.</p>${pick('detection.max_looks_per_hour', 'At most', looks)}${pick('detection.reuse_min', 'Look again at an unchanged kitchen after', [[30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours']])}${pick('detection.sensitivity', 'What counts as a change', [['low', 'Large changes'], ['normal', 'Normal'], ['high', 'Small changes']])}
<form data-field="vision.url" class="field"><label class="field">Vision service address <small>One that speaks the Clef decision format</small><input name="value" type="url" value="${esc(get('vision.url') ?? '')}" placeholder="https://"${off()}></label><div class="row"><button${off()}>Save</button></div></form>${Host.web ? secret('vision_token', 'Its token', 'Not set') : elsewhere('Set its token')}<div class="row"><button data-do="vision-test"${off()}>Test the vision service</button></div></div>
<div class="card"><h2>Notices</h2><p class="soft">Shown by the Bridgit card on phones, and sent to an address if you give one.</p>${toggle('notify.needs_cleaning', 'When it stays dirty')}${pick('notify.dirty_for_min', 'Dirty for at least', [[0, 'One check'], many(10, '', 'minutes'), many(20, '', 'minutes'), many(30, '', 'minutes'), [60, '1 hour'], [120, '2 hours']])}${pick('notify.repeat_h', 'Remind again after', [1, 2, 3, 6, 12, 24].map(n => many(n, 'hour', 'hours')))}${toggle('notify.not_clean_yet', 'In the evening, if it was never clean that day')}${clock('notify.clean_by', 'Evening notice at', '', false)}${clock('notify.quiet_from', 'Quiet from')}${clock('notify.quiet_to', 'Quiet until')}${toggle('notify.enabled', 'Also send them to an address')}${pick('notify.format', 'Format', [['json', 'JSON webhook'], ['ntfy', 'ntfy']])}${Host.web ? secret('webhook_url', 'Address', 'Not set', 'url') + secret('webhook_secret', 'Signing key', 'Optional, for JSON (whsec_…)') : elsewhere('Set the address')}<div class="row"><button data-do="notify-test"${off()}>Send a test</button></div></div>
<div class="card"><h2>What is kept</h2>${pick('retention.photos', 'Keep pictures', [['all', 'All'], ['needs_cleaning', 'If not clean'], ['none', 'Never']], 'Pictures with people in them are never kept')}${pick('retention.photo_days', 'Pictures for', [1, 3, 7, 14, 30, 90].map(n => many(n, 'day', 'days')))}${pick('retention.days', 'Verdicts for', [7, 14, 30, 90, 180, 365].map(n => many(n, 'day', 'days')))}</div>
<div class="card"><h2>How it works</h2><div data-slot="how">${how ? drawHow(how) : '<p class="soft">Loading…</p>'}</div></div>
${Host.web ? '<div class="row"><button data-do="leave">Forget the key on this device</button></div>' : ''}`;
}
const DEVICE = { working: ['Working', 'ok'], on: ['On', 'ok'], starting: ['Starting', ''], problem: ['Problem', 'bad'], not_added: ['Not added yet', 'warn'], not_set_up: ['Not set up', 'warn'], off: ['Off', ''] };
function drawHow(h) {
  const state = d => DEVICE[d.state] ?? [esc(d.state), '']; // a card can be older than its service
  return `<h3>Devices</h3><ul class="how">${h.devices.map(d => `<li><div class="row"><b>${esc(d.name)}</b><span class="pill ${state(d)[1]}">${state(d)[0]}</span></div><span>${esc(d.role)}</span><small>${esc(d.runs_in)} · ${esc(d.link)}</small>${d.problem ? `<small>${esc(d.problem)}</small>` : ''}</li>`).join('')}</ul><h3>Each check, step by step</h3><ul class="how">${h.steps.map((s, i) => `<li><div class="row"><b>${i + 1}. ${esc(s.name)}</b>${s.last ? `<span class="pill ${s.last.ok === false ? 'bad' : s.last.ok ? 'ok' : ''}">${time(s.last.at)}</span>` : ''}</div>${s.last ? `<span>${esc(s.last.text)}</span>` : ''}<small>Needs: ${esc(s.needs.toLowerCase())}. If it fails: ${esc(s.on_failure.toLowerCase())}.</small></li>`).join('')}</ul>`;
}
const loadHow = () => Host.call('how').then(h => slot('how', drawHow(h)), e => slot('how', `<p class="soft">${esc(e.message)}</p>`));
async function openSetup(scroll) {
  try { C = await Host.call('config'); } catch (e) { return say(e.message); }
  drawSetup(); loadHow(); if (scroll) { $('camera-card').scrollIntoView(); const f = $('camera-form'); if (f) { if (S.camera.nearby?.[0]) f.host.value = S.camera.nearby[0].host; (f.host.value ? f.username : f.host).focus(); } }
}
const nest = (p, v) => p.split('.').reduceRight((x, k) => ({ [k]: x }), v);
async function save(set) {
  try { const r = await Host.call('config_set', { set, if_revision: C.revision }); C.revision = r.revision; C.settings = r.settings; say('Saved', true); return true; }
  catch (e) { say(e.message); if (e.code === 'revision_conflict') openSetup(); return false; }
}

// ---- actions ----
function show(name, scroll) {
  tab = name; for (const t of ['now', 'history', 'setup']) { $(t).hidden = t !== name; $('t-' + t).setAttribute('aria-selected', t === name); $('t-' + t).tabIndex = t === name ? 0 : -1; }
  say(''); if (name === 'now') { drawNow(); if (Host.web) refreshPicture(); } if (name === 'history') loadHistory(); if (name === 'setup') openSetup(scroll);
}
const sure = b => { if (b.dataset.sure) return true; const t = b.textContent; b.dataset.sure = 1; b.textContent = 'Tap again to confirm'; setTimeout(() => { delete b.dataset.sure; b.textContent = t; }, 4000); return false; };
const reload = async () => { await refresh(); await openSetup(); };
const DO = {
  'open-camera': () => show('setup', true),
  check: async () => { S.kitchen = await Host.call('check_now').then(c => JUDGED.includes(c.verdict) ? c : (say(c.verdict === 'busy' ? 'Someone is in the kitchen, so it wasn’t rated.' : 'The kitchen couldn’t be judged from the picture.'), S.kitchen)); await refresh(true); },
  pause: async () => { if (await save({ paused: S.monitor.state !== 'paused' })) await refresh(); },
  moved: async b => { await Host.call('camera_update', { host: b.dataset.host }); await refresh(); },
  'camera-on': async () => { await Host.call('camera_update', { enabled: true }); await (tab === 'setup' ? reload() : refresh()); }, 'camera-off': async () => { await Host.call('camera_update', { enabled: false }); await reload(); },
  'camera-remove': async b => { if (!sure(b)) return; await Host.call('camera_remove'); live = null; await reload(); },
  find: async () => { const typed = Object.fromEntries(new FormData($('camera-form'))); found = (await Host.call('camera_find')).cameras; drawSetup(); loadHow(); for (const [k, v] of Object.entries(typed)) $('camera-form')[k].value = v; const d = $('camera-form').closest('details'); if (d) d.open = true; if (found.length === 1 && !typed.host) $('camera-form').host.value = found[0].host; },
  use: b => { $('camera-form').host.value = b.dataset.host; $('camera-form').username.focus(); },
  filter: b => { hist = { items: [], next: null, filter: b.dataset.v }; return loadHistory(); }, more: () => loadHistory(true), detail: b => detail(hist.items[b.dataset.i]), close: () => $('detail').close(),
  delete: async b => { if (!sure(b)) return; await Host.call('check_delete', { id: b.dataset.id }); $('detail').close(); hist.items = hist.items.filter(c => c.id !== b.dataset.id); drawHistory(); },
  forget: async b => { if (!sure(b)) return; await Host.call('secret_clear', { name: b.dataset.name }); await openSetup(); },
  'vision-test': async () => { await Host.call('vision_test'); say('The vision service works.', true); }, 'notify-test': async () => { await Host.call('test_notification'); say('Sent.', true); },
  leave: () => { Host.leave(); clearTimeout(timer); lock(); }
};
document.addEventListener('click', async e => {
  const t = e.target.closest('[role=tab]'); if (t) return show(t.id.slice(2));
  const b = e.target.closest('[data-do]'); if (!b || b.disabled) return;
  b.disabled = true; try { await DO[b.dataset.do](b); } catch (x) { say(x.message); if (tab === 'now') refresh(); } finally { b.disabled = false; }
});
$('tabs').addEventListener('keydown', e => { const step = { ArrowRight: 1, ArrowLeft: 2 }[e.key]; if (!step) return; const l = ['now', 'history', 'setup'], n = l[(l.indexOf(tab) + step) % 3]; show(n); $('t-' + n).focus(); });
document.addEventListener('change', async e => {
  const i = e.target;
  if (i.dataset.day) { const days = [...document.querySelectorAll('[data-day]')].filter(x => x.checked).map(x => x.dataset.day); if (!days.length) { i.checked = true; return say('Choose at least one day.'); } if (!await save({ schedule: { days } })) i.checked = !i.checked; }
  if (!i.dataset.set) return;
  if (!i.checkValidity()) return;
  const v = i.type === 'checkbox' ? i.checked : i.type === 'time' ? i.value || null : JSON.parse(i.value);
  if (await save(nest(i.dataset.set, v))) refresh(); else if (i.type === 'checkbox') i.checked = !v; else i.value = i.type === 'time' ? get(i.dataset.set) ?? '' : JSON.stringify(get(i.dataset.set));
});
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, b = f.querySelector('button'); if (b.disabled) return; b.disabled = true;
  try {
    if (f.id === 'key-form') { Host.enter(f.key.value); C = null; $('lock').hidden = true; await refresh(true); }
    else if (f.id === 'camera-form') {
      const out = $('camera-result'); out.textContent = 'Asking the camera for a picture…'; f.querySelectorAll('.bad').forEach(x => x.classList.remove('bad'));
      try { await Host.call('camera_set', Object.fromEntries(new FormData(f))); found = null; live = null; say('The camera works. The first check is running.', true); await refresh(true); show('now'); say('The camera works. The first check is running.', true); }
      catch (x) { out.textContent = x.message; const bad = f.elements[x.field]; if (bad) { bad.closest('.field').classList.add('bad'); bad.focus(); } }
    }
    else if (f.dataset.secret) { await Host.call('secret_set', { name: f.dataset.secret, value: f.value.value }); await openSetup(); say('Saved', true); }
    else if (f.dataset.field) { if (await save(nest(f.dataset.field, f.value.value.trim() || null))) refresh(); }
  } catch (x) { say(x.message); } finally { b.disabled = false; }
});
function lock(problem) {
  S = C = W = live = null; $('tabs').hidden = true; for (const t of ['now', 'history', 'setup']) $(t).hidden = true; $('state').textContent = ''; $('state').className = '';
  $('lock').hidden = false; $('lock').innerHTML = '<form id="key-form" class="card"><h2>Enter your access key</h2><p class="soft">Made on the house computer with kitchen-monitor access add.</p><label class="field">Access key<input name="key" type="password" autocomplete="off" required></label><div class="row"><button class="main">Open</button></div></form>'; say(problem ?? '');
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && Host.ready() && S) refresh(); });
if (Host.ready()) refresh(true); else lock();
