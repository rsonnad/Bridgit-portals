'use strict';
(() => {
  const $ = s => document.querySelector(s), main = $('#main'), dialog = $('#detail'), KEY = 'doggy-portraits-key';
  let key = localStorage.getItem(KEY), me = null, status = null, timer = null, styles = [], picks = { style: null }, shown = '';
  const pictures = new Map(); // address -> promise of a blob address

  /** Builds an element. Text always goes in as text, never as markup. */
  function h(tag, props, ...kids) {
    const svg = ['svg', 'g', 'rect', 'line', 'circle', 'text', 'title'].includes(tag), el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
    for (const [k, v] of Object.entries(props ?? {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (!svg && k in el && k !== 'list') el[k] = v; else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...kids.flat(9).filter(x => x !== null && x !== undefined && x !== false)); return el;
  }
  const manage = () => me?.access === 'manage';
  const when = t => t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const usd = n => '$' + Number(n).toFixed(n && n < 1 ? 3 : 2).replace(/(\.\d\d)0$/, '$1');
  let toastTimer; const toast = t => { $('#toast').textContent = t; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, 5000); };

  async function api(call, body, raw) {
    const [method, path] = call.split(' ');
    let r; try { r = await fetch(path, { method, headers: { authorization: 'Bearer ' + key }, ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }) }); }
    catch { throw new Error("The studio didn't answer. Check that it is running."); }
    const v = await r.json().catch(() => ({}));
    if (r.status === 401) { signIn(v.message); throw new Error(v.message); }
    if (!r.ok) throw Object.assign(new Error(v.message ?? 'Something went wrong.'), { code: v.error, field: v.field });
    return v;
  }
  function picture(p, kind, size = 'small') {
    const path = `/v1/portraits/${p.id}/${kind}?size=${size}`, k = path + p.finished_at;
    const img = h('img', { alt: '' });
    if (!pictures.has(k)) {
      if (pictures.size > 150) { const [old, was] = pictures.entries().next().value; pictures.delete(old); was.then(u => u && URL.revokeObjectURL(u)); }
      pictures.set(k, fetch(path, { headers: { authorization: 'Bearer ' + key } }).then(async r => r.ok ? URL.createObjectURL(await r.blob()) : null).catch(() => { pictures.delete(k); return null; }));
    }
    pictures.get(k).then(u => { if (u) { img.alt = kind === 'picture' ? p.title : 'The dog photo'; img.src = u; } }); return img;
  }
  /** Runs [fn] with the button held, and says what went wrong. */
  const act = fn => async e => { const b = e.currentTarget; b.disabled = true; try { await fn(b); } catch (x) { toast(x.message); } finally { b.disabled = false; } };

  function signIn(problem) {
    clearTimeout(timer); me = null; $('#top').hidden = true; if (dialog.open) dialog.close();
    const input = h('input', { type: 'password', id: 'key', autocomplete: 'current-password' });
    const go = act(async () => { key = input.value.trim(); if (!key) { input.focus(); return; } localStorage.setItem(KEY, key); await start(); });
    main.replaceChildren(h('div', { className: 'card signin' }, h('h1', null, 'Doggy Portrait Maker'), h('p', { className: 'soft' }, 'Enter your access key. It is made on the studio computer.'),
      h('div', { className: 'field' }, h('label', { htmlFor: 'key' }, 'Access key'), input, problem && key ? h('p', { className: 'bad' }, problem) : null), h('button', { className: 'primary', type: 'button', onclick: go }, 'Open')));
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); main.querySelector('button').click(); } }); input.focus();
  }

  const steps = p => h('ol', { className: 'steps' }, p.steps.map(s => h('li', null, h('span', { className: 'mark ' + s.status }), h('span', null, s.label), h('span', { className: 'soft small' }, { waiting: '', working: 'Now', done: s.ms > 950 ? Math.round(s.ms / 1000) + ' s' : 'Done', skipped: 'Not needed', failed: 'Failed', stopped: 'Stopped', unsure: 'Not known' }[s.status]), s.detail && s.detail !== p.reason ? h('span', { className: 'detail soft small' }, s.detail) : null)));
  const todo = () => status.todo.length ? h('div', { className: 'card' }, h('h3', null, 'To do'), status.todo.map(t => h('div', { className: 'row between' }, h('p', null, t.text), h('a', { className: 'button', href: t.go === 'history' ? '#history' : '#setup/' + t.go }, t.go === 'history' ? 'Open' : 'Set up')))) : null;

  // ---- Portraits ----
  async function portraits() {
    const [a, b, w] = await Promise.all([api('GET /v1/portraits?state=painted&limit=60'), api('GET /v1/portraits?state=queued&limit=20'), api('GET /v1/styles')]);
    styles = w.styles.filter(s => s.enabled); if (!styles.some(s => s.id === picks.style)) picks.style = styles[0]?.id;
    const l = status.limits, wait = status.waiting_on_phone, busy = [...(status.current ? [status.current] : []), ...b.items], file = h('input', { type: 'file', id: 'file', accept: 'image/jpeg,image/png' });
    file.addEventListener('change', async () => { const f = file.files[0]; if (!f) return; toast('Adding the photo'); try { await api(`POST /v1/portraits/upload?style=${encodeURIComponent(picks.style)}`, f, true); toast('Portrait started'); } catch (e) { toast(e.message); } file.value = ''; refresh(true); });
    return [todo(), manage() ? h('section', { className: 'card' },
      h('fieldset', { className: 'styles' }, h('legend', null, 'New portrait'), styles.map(s => h('label', null, h('input', { type: 'radio', name: 'style', value: s.id, checked: s.id === picks.style, onchange: () => { picks.style = s.id; } }), h('span', null, s.name)))),
      h('div', { className: 'row' }, h('button', { type: 'button', className: 'primary', disabled: !status.can_start || !styles.length, onclick: act(async () => { await api('POST /v1/portraits', { style: picks.style }); toast('Portrait started'); refresh(true); }) }, 'Take photo and paint'), h('span', null, file, h('label', { className: 'button', htmlFor: 'file' }, 'Add a photo'))),
      h('p', { className: 'soft small' }, status.why_not ?? `${l.today.portraits} of ${l.today.of} portraits today. ${usd(l.today.usd)} of ${usd(l.today.of_usd)} spent.`)) : null,
      wait.count ? h('p', { className: 'card' }, `${wait.count} ${wait.count === 1 ? 'photo is' : 'photos are'} waiting on the phone. ${wait.reason ?? ''}`) : null,
      busy.map(p => h('section', { className: 'card' }, h('div', { className: 'row between' }, h('h3', null, p.title), h('span', { className: 'soft' }, p.state_label)), p.state === 'working' ? steps(p) : null, manage() && (p.state === 'queued' || ['photo', 'check', 'describe'].includes(p.step)) ? h('button', { type: 'button', onclick: act(async () => { await api(`POST /v1/portraits/${p.id}/cancel`, {}); refresh(true); }) }, 'Cancel') : null)),
      h('h2', null, 'Gallery'), a.items.length ? h('ul', { className: 'wall' }, a.items.map(p => h('li', null, h('button', { type: 'button', onclick: () => detail(p.id) }, picture(p, 'picture'), h('strong', null, p.title), h('span', { className: 'soft small' }, (p.favorite ? '★ ' : '') + new Date(p.finished_at).toLocaleDateString([], { dateStyle: 'medium' })))))) : h('p', { className: 'soft' }, 'Finished portraits hang here.'), a.next ? h('p', null, h('a', { href: '#history' }, 'Older portraits are in History')) : null];
  }

  async function detail(id) {
    let p; try { p = await api('GET /v1/portraits/' + id); } catch (e) { return toast(e.message); }
    const again = over => act(async () => { await api(`POST /v1/portraits/${id}/retry`, over ? { start_over: true } : {}); dialog.close(); toast('Trying again'); refresh(true); });
    const save = set => act(async () => { await api('PATCH /v1/portraits/' + id, set()); await detail(id); refresh(true); });
    const title = h('input', { id: 'p-title', value: p.title, maxLength: 80 }), note = h('textarea', { id: 'p-note', value: p.note ?? '', maxLength: 500 });
    const large = p.picture ? picture(p, 'picture', 'full') : null;
    dialog.replaceChildren(h('div', { className: 'row between' }, h('h2', null, p.title), h('button', { type: 'button', onclick: () => dialog.close() }, 'Close')), h('div', { className: 'body' },
      h('div', { className: 'pictures' }, large, p.photo ? h('details', { open: !p.picture }, h('summary', null, 'Dog photo'), picture(p, 'photo', 'full')) : null),
      h('div', null, h('p', { className: 'state ' + p.state }, p.state_label), p.reason ? h('p', null, p.reason) : null,
        manage() && ['failed', 'stopped', 'cancelled'].includes(p.state) ? h('p', null, h('button', { type: 'button', className: 'primary', onclick: again() }, 'Try again')) : null,
        manage() && p.state === 'unsure' ? h('div', { className: 'row' }, p.painter === 'service' ? null : h('button', { type: 'button', className: 'primary', onclick: again() }, 'Ask for the same picture'), h('button', { type: 'button', onclick: e => { if (confirm('Pay for a new picture? The first one may also have been charged.')) again(true)(e); } }, 'Pay for a new one')) : null,
        steps(p), h('dl', { className: 'small' }, [['Style', p.style], ['Started', `${when(p.created_at)}, ${{ phone: 'on the phone', studio: 'by ' + p.requested_by, upload: 'from an added photo' }[p.started_by]}`], ['Photo', when(p.photo_at)], ['Painted by', p.model], ['Cost', p.cost_usd === null ? null : usd(p.cost_usd) + (p.cost_estimated ? ' expected' : '')]].filter(x => x[1]).map(([a, b]) => [h('dt', null, a), h('dd', null, b)])),
        p.prompt ? h('details', null, h('summary', null, 'Painting instructions'), h('p', { className: 'prompt small' }, p.prompt)) : null,
        manage() ? [h('div', { className: 'field' }, h('label', { htmlFor: 'p-title' }, 'Title'), title), h('div', { className: 'field' }, h('label', { htmlFor: 'p-note' }, 'Note'), note), h('div', { className: 'row' }, h('button', { type: 'button', onclick: save(() => ({ title: title.value, note: note.value.trim() || null })) }, 'Save'), h('button', { type: 'button', onclick: save(() => ({ favorite: !p.favorite })) }, p.favorite ? 'Remove favourite' : 'Favourite')) ] : p.note ? h('p', null, p.note) : null,
        h('div', { className: 'row' }, p.picture ? h('button', { type: 'button', onclick: act(async () => { const a = h('a', { href: large.src, download: p.title.replace(/[^\p{L}\p{N} _-]+/gu, '') + (p.picture_type === 'image/png' ? '.png' : '.jpg') }); a.click(); }) }, 'Download') : null,
          manage() && p.state !== 'working' ? h('button', { type: 'button', className: 'danger', onclick: e => { if (confirm('Delete this portrait and its photo?')) act(async () => { await api('DELETE /v1/portraits/' + id); dialog.close(); toast('Deleted'); refresh(true); })(e); } }, 'Delete') : null))));
    if (!dialog.open) dialog.showModal(); dialog.scrollTop = 0;
  }

  // ---- How it works ----
  const WORDS = { online: 'Working', ready: 'Ready', checking: 'Checking', not_set_up: 'Not set up', problem: 'Not reachable', not_used: 'Not used', not_installed: 'Not installed', paused: 'Paused' };
  function map(t) {
    const at = { house_camera: [2, 2], phone: [2, 126], phone_applet: [204, 126], studio: [2, 250], viewer: [204, 250], checker: [2, 374], painter: [204, 374] }, W = 154, H = 68;
    const mid = i => [at[i][0] + W / 2, at[i][1] + H / 2], dev = i => t.devices.find(d => d.id === i), off = d => ['not_used', 'not_installed'].includes(d.state);
    return h('svg', { class: 'map', viewBox: '0 0 360 444', role: 'img', 'aria-label': 'The devices and how they connect. The same is written below.' },
      t.links.map(l => { const [a, b] = mid(l.from), [c, d] = mid(l.to); return h('line', { x1: a, y1: b, x2: c, y2: d }); }),
      t.devices.map(d => { const [x, y] = at[d.id]; return h('g', { class: off(d) ? 'off' : d.runs.length ? 'on' : '' }, h('rect', { x, y, width: W, height: H, rx: 8 }), h('text', { class: 't', x: x + 12, y: y + 22 }, d.name), h('text', { class: 's', x: x + 12, y: y + 39 }, d.where === 'cloud' ? 'Cloud' : 'At home'), h('circle', { cx: x + 16, cy: y + 53, r: 4, class: ['online', 'ready'].includes(d.state) ? 'st-good' : d.state === 'problem' ? 'st-bad' : 'st-none' }), h('text', { class: 's', x: x + 26, y: y + 57 }, WORDS[d.state])); }),
      t.links.map((l, i) => { // the number sits in the gap between the two boxes, nearer the sender
        const [a, b] = mid(l.from), [c, d] = mid(l.to), k = b === d ? .5 : (H / 2 + (Math.abs(d - b) - H) * .3) / Math.abs(d - b), x = a + (c - a) * k, y = b + (d - b) * k; return h('g', null, h('circle', { class: 'n', cx: x, cy: y, r: 9 }), h('text', { class: 'd', x, y: y + 4, 'text-anchor': 'middle' }, String(i + 1))); }));
  }
  async function how() {
    const [f, t] = await Promise.all([api('GET /v1/flow'), api('GET /v1/topology')]), name = i => t.devices.find(d => d.id === i).name, cur = f.current;
    return [h('div', { className: 'two' }, h('section', null, h('h2', null, 'What happens'), h('div', { className: 'card' }, h('h3', null, 'It starts when'), h('ul', null, f.triggers.map(x => h('li', null, x.label))), h('p', { className: 'soft small' }, f.never)),
      cur ? h('p', null, 'Now: ', h('strong', null, cur.title)) : null,
      h('ol', { className: 'flow' }, f.steps.map(s => { const c = cur?.steps.find(x => x.id === s.id); return h('li', null, h('h3', null, s.label), h('dl', { className: 'small' }, h('dt', null, 'Runs on'), h('dd', null, name(s.runs_on)), h('dt', null, 'Needs'), h('dd', null, s.needs.join('. ')), h('dt', null, 'Gives'), h('dd', null, s.gives), h('dt', null, 'If it fails'), h('dd', null, s.on_failure), c && c.status !== 'waiting' ? [h('dt', null, 'Now'), h('dd', null, { working: 'Working', done: 'Done', skipped: 'Not needed' }[c.status] ?? 'Failed')] : null)); }))),
    h('section', null, h('h2', null, 'Devices'), map(t), h('ol', { className: 'links' }, t.links.map(l => h('li', null, `${name(l.from)} to ${name(l.to).toLowerCase()}: ${l.carries.toLowerCase()}. `, h('span', { className: 'soft small' }, l.over)))),
      h('h2', null, 'What each one does'), t.devices.map(d => h('div', { className: 'card' }, h('div', { className: 'row between' }, h('h3', null, d.name), h('span', { className: 'soft small' }, WORDS[d.state])), h('p', null, d.role + '.'), h('p', { className: 'soft small' }, [d.kind, d.detail, d.needed === 'required' ? 'Required' : 'Optional'].filter(Boolean).join(' · ')), d.problem ? h('p', { className: 'bad' }, d.problem) : null))))];
  }

  // ---- History ----
  let filter = '';
  async function history() {
    const list = h('ul', { className: 'history' }), more = h('button', { type: 'button' }, 'Show more'); let next = null;
    const load = async () => { const r = await api(`GET /v1/portraits?limit=30${filter ? '&state=' + filter : ''}${next ? '&cursor=' + next : ''}`); next = r.next; more.hidden = !next;
      list.append(...r.items.map(p => h('li', null, h('button', { type: 'button', onclick: () => detail(p.id) }, p.picture || p.photo ? picture(p, p.picture ? 'picture' : 'photo') : h('span', { className: 'blank' }), h('div', null, h('strong', null, p.title), h('div', { className: 'small' }, h('span', { className: 'state ' + p.state }, p.state_label), p.reason ? ' · ' + p.reason : ''), h('div', { className: 'soft small' }, when(p.created_at) + (p.cost_usd ? ' · ' + usd(p.cost_usd) : '')))))));
      if (!list.children.length) list.append(h('li', { className: 'soft' }, 'Nothing here yet.')); };
    more.addEventListener('click', act(load)); await load();
    const s = h('select', { id: 'state', onchange: e => { filter = e.target.value; refresh(true); } }, [['', 'All'], ['painted', 'Painted'], ['stopped', 'Stopped'], ['failed', 'Failed'], ['unsure', 'Needs you'], ['cancelled', 'Cancelled']].map(([v, l]) => h('option', { value: v, selected: v === filter }, l)));
    return [h('h2', null, 'History'), h('div', { className: 'field' }, h('label', { htmlFor: 'state' }, 'Show'), s), list, more];
  }

  // ---- Setup ----
  const ONLY = { 'camera.house_id': c => c('camera.kind') === 'house', 'painter.bridgit_model': c => c('painter.kind') === 'bridgit', 'painter.service_url': c => c('painter.kind') === 'service', 'painter.service_model': c => c('painter.kind') === 'service', 'painter.shape': c => c('painter.kind') !== 'effects', 'painter.quality': c => c('painter.kind') === 'service' || (c('painter.kind') === 'bridgit' && c('painter.bridgit_model') !== 'flux'), 'painter.price_usd': c => c('painter.kind') !== 'effects', 'check.where': c => c('check.enabled'), 'check.min_size_percent': c => c('check.enabled'), 'check.crop': c => c('check.enabled') && c('painter.kind') !== 'bridgit', 'check.margin_percent': c => c('check.enabled') && c('check.crop') && c('painter.kind') !== 'bridgit' };
  async function setup() {
    const c = await api('GET /v1/config'), inputs = {}, boxes = {}; let revision = c.revision;
    const stored = p => { const [g, k] = p.split('.'); return c.settings[g][k]; }, read = p => { const { f, el } = inputs[p]; return f.type === 'boolean' ? el.checked : el.value === '' ? null : ['integer', 'number'].includes(f.type) ? Number(el.value) : el.value; };
    const show = () => { for (const [p, fn] of Object.entries(ONLY)) boxes[p].hidden = !fn(read); };
    const say = (f, v) => f.type === 'boolean' ? (v ? 'on' : 'off') : f.options ? f.options[v] : v ?? 'empty';
    const field = f => {
      const id = 'f-' + f.path.replace('.', '-'), v = stored(f.path), common = { id, disabled: !manage(), 'aria-describedby': id + '-help', onchange: show };
      const el = f.type === 'boolean' ? h('input', { ...common, type: 'checkbox', checked: v }) : f.type === 'choice' ? h('select', common, Object.entries(f.options).map(([k, l]) => h('option', { value: k, selected: k === v }, l))) : f.max_length === 500 ? h('textarea', { ...common, value: v ?? '', maxLength: 500 }) : h('input', { ...common, type: ['integer', 'number'].includes(f.type) ? 'number' : 'text', value: v ?? '', ...(f.min !== undefined ? { min: f.min, max: f.max, step: f.type === 'number' ? 'any' : 1 } : { maxLength: f.max_length }) });
      inputs[f.path] = { f, el }; const changed = JSON.stringify(v) !== JSON.stringify(f.default) && f.default !== null, help = [f.help, changed ? `Normally ${say(f, f.default)}.` : null].filter(Boolean).join(' ');
      return boxes[f.path] = h('div', { className: 'field' }, f.type === 'boolean' ? h('label', { className: 'check' }, el, f.label) : [h('label', { htmlFor: id }, f.label), el], h('p', { id: id + '-help', className: 'soft small' }, help));
    };
    const keyField = (name, label) => { const k = c.keys.find(x => x.name === name); if (!manage()) return h('p', null, `${label}: ${k.configured ? 'set' : 'not set'}`);
      const el = h('input', { type: 'password', id: 'k-' + name, autocomplete: 'off', placeholder: k.configured ? 'Set. Type a new one to replace it' : '' }); inputs['key:' + name] = { el, name }; return h('div', { className: 'field' }, h('label', { htmlFor: 'k-' + name }, label), el, k.configured ? h('button', { type: 'button', className: 'plain danger', onclick: act(async () => { await api('DELETE /v1/keys/' + name); refresh(true); }) }, 'Remove key') : null); };
    const more = {
      phone: () => [keyField('phone_key', 'Agent key from the phone'), manage() ? h('button', { type: 'button', onclick: act(async () => { const r = await api('POST /v1/sync', {}); toast(r.problem ?? (r.phone.applet ? 'Connected. The phone applet was found.' : 'Connected. The phone applet is not installed.')); }) }, 'Test connection') : null],
      camera: () => { const out = h('p', { className: 'soft small' }); return [h('button', { type: 'button', onclick: act(async () => { const r = await api('GET /v1/cameras'), l = r.cameras.filter(x => x.kind === 'house'); out.textContent = r.house_cameras_problem ?? (l.length ? 'House cameras: ' + l.map(x => `${x.name} (${x.id})`).join(', ') : 'The phone has no house cameras.'); }) }, 'Find house cameras'), out]; },
      painter: () => { const out = h('p', { className: 'soft small' }), k = keyField('painter_key', 'Image service key'); boxes['key'] = k; ONLY.key = r => r('painter.kind') === 'service'; const b = h('button', { type: 'button', onclick: act(async () => { const a = await api('GET /v1/allowance'); out.textContent = `${a.remaining} of ${a.limit} pictures left this month.`; }) }, 'Show pictures left'); boxes['left'] = h('div', null, b, out); ONLY.left = r => r('painter.kind') === 'bridgit'; return [k, boxes['left']]; }
    };
    const group = g => { const err = h('p', { className: 'bad', role: 'alert' }), body = g.fields.map(field), extra = more[g.id]?.() ?? null;
      const save = act(async () => { err.textContent = ''; const set = {}; for (const f of g.fields) { const v = read(f.path); if (v !== stored(f.path)) set[f.path.split('.')[1]] = v; }
        const keys = [extra].flat(9).filter(Boolean).flatMap(n => [...n.querySelectorAll('input[type=password]')]).filter(n => n.value.trim());
        try { for (const n of keys) { await api('PUT /v1/keys/' + n.id.slice(2), { value: n.value.trim() }); } if (Object.keys(set).length) { const r = await api('PATCH /v1/config', { set: { [g.id]: set }, if_revision: revision }); revision = r.revision; } }
        catch (e) { err.textContent = e.message; if (inputs[e.field]) inputs[e.field].el.focus(); return; }
        toast('Saved'); await refresh(true, g.id); });
      return h('section', { className: 'card', id: 'g-' + g.id }, h('h2', null, g.label), body, extra, err, manage() ? h('p', null, h('button', { type: 'button', className: 'primary', onclick: save }, 'Save')) : null); };
    const groups = c.schema.map(group); show(); const extras = await (manage() ? Promise.all([styleList(), accessList(), changeList()]) : styleList().then(x => [x]));
    return [todo(), h('div', { className: 'two' }, h('div', null, groups.filter((_, i) => i % 2 === 0)), h('div', null, groups.filter((_, i) => i % 2))), extras];
  }
  async function styleList() {
    const r = await api('GET /v1/styles');
    const one = s => { const n = h('input', { value: s?.name ?? '', maxLength: 40, id: 's-n-' + (s?.id ?? '') }), p = h('textarea', { value: s?.prompt ?? '', maxLength: 1000, id: 's-p-' + (s?.id ?? '') }), e = h('select', { id: 's-e-' + (s?.id ?? '') }, r.effects.map(x => h('option', { value: x, selected: x === s?.effect }, r.styles.find(y => y.id === x)?.name ?? x))), on = h('input', { type: 'checkbox', checked: s?.enabled ?? true });
      const save = act(async () => { const id = s?.id ?? n.value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 32); if (!s && r.styles.some(x => x.id === id)) throw new Error('There is already a style with that name.'); await api('PUT /v1/styles/' + encodeURIComponent(id || 'x!'), { name: n.value, prompt: p.value, effect: e.value, enabled: on.checked }); toast('Saved'); refresh(true, 'styles'); });
      return h('details', null, h('summary', null, s ? s.name + (s.enabled ? '' : ' (off)') : 'Add a style'), h('div', { className: 'field' }, h('label', { htmlFor: n.id }, 'Name'), n), h('div', { className: 'field' }, h('label', { htmlFor: p.id }, 'How it should look'), p), h('div', { className: 'field' }, h('label', { htmlFor: e.id }, 'Photo effect'), e, h('p', { className: 'soft small' }, 'Used when photo effects paint.')), h('label', { className: 'check' }, on, 'Offer this style'), h('div', { className: 'row' }, h('button', { type: 'button', onclick: save }, 'Save'), s ? h('button', { type: 'button', className: 'danger', onclick: act(async () => { await api('DELETE /v1/styles/' + s.id); refresh(true, 'styles'); }) }, s.built_in ? 'Reset' : 'Remove') : null)); };
    return h('section', { className: 'card', id: 'g-styles' }, h('h2', null, 'Styles'), manage() ? [r.styles.map(one), one(null)] : h('ul', null, r.styles.filter(s => s.enabled).map(s => h('li', null, h('strong', null, s.name), ': ' + s.prompt))));
  }
  async function accessList() {
    const r = await api('GET /v1/access'), n = h('input', { id: 'a-name', maxLength: 60 }), role = h('select', { id: 'a-role' }, h('option', { value: 'view' }, 'Can look'), h('option', { value: 'manage' }, 'Can change things')), out = h('p', { role: 'status', className: 'prompt' });
    return h('section', { className: 'card', id: 'g-access' }, h('h2', null, 'Access keys'), r.items.map(a => h('div', { className: 'row between' }, h('span', null, a.name, h('span', { className: 'soft small' }, ` ${a.role === 'manage' ? 'Can change things' : 'Can look'}${a.used_at ? ' · used ' + when(a.used_at) : ''}`)), h('button', { type: 'button', className: 'plain danger', 'aria-label': 'Remove ' + a.name, onclick: e => { if (confirm(`Remove the key for ${a.name}?`)) act(async () => { await api('DELETE /v1/access/' + a.id); refresh(true, 'access'); })(e); } }, 'Remove'))),
      h('div', { className: 'field' }, h('label', { htmlFor: 'a-name' }, 'New key for'), n), h('div', { className: 'field' }, h('label', { htmlFor: 'a-role' }, 'Access'), role), h('button', { type: 'button', onclick: act(async () => { const k = await api('POST /v1/access', { name: n.value, role: role.value }); out.textContent = `Key for ${k.name}, shown once:\n${k.key}`; n.value = ''; }) }, 'Make key'), out);
  }
  async function changeList() {
    const r = await api('GET /v1/changes?limit=30'), W = { config_set: 'changed settings', key_set: 'set a key', key_clear: 'removed a key', style_set: 'changed a style', style_reset: 'reset a style', style_delete: 'removed a style', access_add: 'made an access key', access_remove: 'removed an access key', portrait_delete: 'deleted a portrait' };
    return h('section', { className: 'card' }, h('h2', null, 'Changes'), r.items.length ? h('ul', { className: 'small' }, r.items.map(x => h('li', null, `${when(x.at)}: ${x.who} ${W[x.what] ?? x.what}`, x.detail?.fields ? ` (${x.detail.fields.join(', ')})` : x.detail?.name ? ` (${x.detail.name})` : ''))) : h('p', { className: 'soft' }, 'No changes yet.'));
  }

  // ---- Pages ----
  const PAGES = { portraits, how, history, setup };
  async function refresh(force, focus) {
    clearTimeout(timer); if (!key) return signIn();
    const [page, part] = location.hash.slice(1).split('/'), name = Object.hasOwn(PAGES, page) ? page : 'portraits', here = location.hash;
    for (const a of document.querySelectorAll('nav a')) if (a.hash === '#' + name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    try {
      status = await api('GET /v1/status'); const { now, phone, ...rest } = status, sign = name + JSON.stringify(rest) + phone.connected;
      // Setup is redrawn only on purpose, so nothing typed is lost.
      if (force || shown.split('{')[0] !== name || (shown !== sign && name !== 'setup' && !(name === 'history' && !force))) {
        const v = (await PAGES[name]()).flat(9).filter(Boolean); if (here !== location.hash) return refresh(true);
        const y = scrollY, same = shown.split('{')[0] === name; main.replaceChildren(...v); shown = sign; scrollTo(0, same ? y : 0);
        const to = (focus ?? part) && document.getElementById('g-' + (focus ?? part)); if (to && (!same || part)) to.scrollIntoView();
      }
    } catch (e) { if (me) { if (!shown) main.replaceChildren(h('p', { className: 'card bad' }, e.message)); else if (force) toast(e.message); } }
    if (me) { clearTimeout(timer); timer = setTimeout(() => document.hidden ? null : refresh(), status?.current || status?.counts.queued ? 2000 : 8000); }
  }
  async function start() { me = (await api('GET /v1')).you; $('#top').hidden = false; shown = ''; await refresh(true); }
  addEventListener('hashchange', () => { if (me) refresh(true); }); document.addEventListener('visibilitychange', () => { if (!document.hidden && me) refresh(); });
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  if (key) start().catch(e => { if ($('#top').hidden && !main.children.length) { main.replaceChildren(h('p', { className: 'card bad' }, e.message), h('button', { type: 'button', onclick: () => location.reload() }, 'Try again')); } }); else signIn();
})();
