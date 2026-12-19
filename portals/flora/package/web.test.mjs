// End-to-end check of the web build in headless Chromium over the DevTools protocol.
// Run: CHROME=/path/to/chrome-headless-shell node portals/flora/package/web.test.mjs
// Scenario A: the gateway rejects writes -> nothing may be reported as saved.
// Scenario B: a fake gateway that stores rows -> "saved" only after read-back.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = process.env.CHROME;
if (!CHROME) { console.log('skip: set CHROME to a headless Chromium'); process.exit(0); }
const PAGE = 'file://' + new URL('../web/index.html', import.meta.url).pathname;
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(CHROME, ['--no-sandbox', '--headless', '--disable-gpu', `--remote-debugging-port=${port}`, '--window-size=412,900', 'about:blank'], { stdio: 'ignore' });
let ws, id = 0; const pending = new Map();
async function connect() {
  for (let i = 0; i < 50; i++) {
    try { const t = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); const p = t.find(x => x.type === 'page'); if (p) return p.webSocketDebuggerUrl; } catch {}
    await sleep(200);
  }
  throw Error('chrome did not start');
}
function send(method, params = {}) {
  return new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
}
const FAKE = `(() => {
  const db = {flora:{},flora_photos:{},flora_care_log:{},flora_location_history:{}};
  window.__fakeCalls = [];
  window.fetch = async (url, opt) => {
    const b = JSON.parse(opt.body); window.__fakeCalls.push(b.resource + ':' + b.action);
    const t = db[b.resource]; const json = o => ({ ok: true, status: 200, json: async () => o });
    if (!t) return json({ data: null, error: 'Unknown resource: ' + b.resource });
    if (b.action === 'list') return json({ data: Object.values(t) });
    if (b.action === 'create') { t[b.data.id] = b.data; return json({ data: b.data }); }
    if (b.action === 'get') return json(t[b.id] ? { data: t[b.id] } : { data: null, error: 'Not found' });
    if (b.action === 'update' || b.action === 'delete') throw Error('client must never ' + b.action);
  };
})();`;
const BROKEN = `window.fetch = async () => ({ ok: false, status: 400, json: async () => ({ data: null, error: 'Unknown resource: flora' }) });`;

const waiters = [];
function nextEvent(method, ms = 10000) {
  return new Promise(res => { const w = { method, res }; waiters.push(w); setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); res(null); } }, ms); });
}
// navigate/reload and wait for the real load event, then for the page's async boot (Host.load)
async function nav(go) { const loaded = nextEvent('Page.loadEventFired'); await go(); await loaded; await sleep(1200); }
// Open the web build with a fetch stub. A leading 'localStorage.clear();' is run explicitly on the
// loaded page followed by a reload, instead of inside the per-navigation script, so a clear can
// never land on the wrong navigation. The stub marks the page; if it did not apply, reload once.
async function open(stub) {
  const CLEAR = 'localStorage.clear();', clear = stub.startsWith(CLEAR);
  const src = (clear ? stub.slice(CLEAR.length) : stub) + ';window.__stubbed=1;';
  await sleep(500); // let the previous page finish its async writes before leaving it
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: src });
  await nav(() => send('Page.navigate', { url: PAGE }));
  if (clear) { await ev('localStorage.clear()'); await nav(() => send('Page.reload', {})); }
  if (!(await ev('return window.__stubbed === 1'))) await nav(() => send('Page.reload', {}));
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  if (!(await ev('return window.__stubbed === 1'))) throw Error('fetch stub did not apply');
}
const results = [];
function ok(name, cond, info) { results.push([name, !!cond]); assert.ok(cond, name + ' ' + (info || '')); console.log('  ✓', name); }

try {
  ws = new WebSocket(await connect());
  await new Promise(r => ws.onopen = r);
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(Error(d.error.message)) : p.res(d.result); }
    else if (d.method) for (const w of waiters.filter(w => w.method === d.method)) { waiters.splice(waiters.indexOf(w), 1); w.res(d.params); }
  };
  await send('Page.enable'); await send('Runtime.enable');

  console.log('A. gateway rejects flora');
  await open('localStorage.clear();' + BROKEN);
  ok('12 plant cards render', await ev(`return document.querySelectorAll('.card').length`) === 12);
  ok('status line says not connected', /unavailable/.test(await ev(`return document.querySelector('#status').textContent`)));
  ok('top Save disabled until text', await ev(`return document.querySelector('#qnSave').disabled`));
  const firstId = await ev(`return document.querySelector('.card').dataset.id`);
  const msg = await ev(`const s=document.querySelector('#qnPlant'); s.value='${firstId}';
    const t=document.querySelector('#qnText'); t.value='Watered and misted'; t.dispatchEvent(new Event('input'));
    if (document.querySelector('#qnSave').disabled) return 'still disabled';
    document.querySelector('#qnSave').click(); await new Promise(r=>setTimeout(r,400)); return document.querySelector('#qnStatus').textContent`);
  ok('note not claimed saved', /not saved to the shared backend/.test(msg) && !/✓/.test(msg), msg);
  const ob = await ev(`return JSON.parse(localStorage.getItem('flora.outbox.v1'))`);
  ok('outbox row carries flora_id + uuid', ob.length === 1 && ob[0].row.flora_id === firstId && /^[0-9a-f-]{36}$/.test(ob[0].row.id));
  ok('note shows in card history', await ev(`const c=document.querySelector('.card[data-id="${firstId}"]'); return c.querySelector('details').textContent.includes('Watered and misted')`));
  ok('no watering recorded -> "Last watered: not known"', (await ev(`return document.querySelector('.card[data-id="${firstId}"] .lastwater').textContent`)) === 'Last watered: not known');
  ok('a note that says "Watered" is not a watering', (await ev(`return document.querySelector('.card[data-id="${firstId}"] .lastwater').textContent`)) === 'Last watered: not known');
  const wm = await ev(`const c=document.querySelector('.card[data-id="${firstId}"]'); const w=c.querySelector('.watered'); w.checked=true; w.dispatchEvent(new Event('change'));
    if (c.querySelector('.save').disabled) return 'save disabled'; c.querySelector('.save').click(); await new Promise(r=>setTimeout(r,300));
    const d=document.querySelector('.card[data-id="${firstId}"]'); return d.querySelector('.lastwater').textContent+' | '+d.querySelector('.wmeta').textContent`);
  ok('Watered checkbox records a watering: last watered + next due', /^Last watered: \w{3} \d+, 20\d\d \| Next due /.test(wm), wm);
  const sym = await ev(`let c=document.querySelector('.card[data-id="${firstId}"]'); const i=c.querySelector('.symtext'); i.value='Brown needles at the bottom'; i.dispatchEvent(new Event('input'));
    c.querySelector('.symadd').click(); await new Promise(r=>setTimeout(r,300)); c=document.querySelector('.card[data-id="${firstId}"]');
    return c.querySelector('.sym ul').textContent`);
  ok('symptom listed with date', /Brown needles/.test(sym) && /20\d\d/.test(sym), sym);
  ok('symptom is a problem_flag care-log row', await ev(`return JSON.parse(localStorage.getItem('flora.outbox.v1')).some(x=>x.table==='flora_care_log'&&x.row.action==='problem'&&x.row.problem_flag===true)`));
  // move to Kitchen -> location history + prescription change
  await ev(`const c=document.querySelector('.card[data-id="${firstId}"]'); const s=c.querySelector('.space'); s.value='14c1b7bf-42b0-40cb-b93f-f7a2b582f4a4'; s.dispatchEvent(new Event('change')); await new Promise(r=>setTimeout(r,400))`);
  const tabs = await ev(`return JSON.parse(localStorage.getItem('flora.outbox.v1')).map(x=>x.table+':'+(x.row.action||''))`);
  ok('move writes flora_location_history', tabs.includes('flora_location_history:'));
  ok('move logs an Ongoing care change (old kept in details.previous)', await ev(`return JSON.parse(localStorage.getItem('flora.outbox.v1')).some(x=>x.row.action==='ongoing_care'&&x.row.details.previous&&/Kitchen/.test(x.row.details.text+x.row.details.reason))`));
  ok('card now under Kitchen', await ev(`const c=document.querySelector('.card[data-id="${firstId}"]'); let h=c.previousElementSibling; while(h&&!h.classList.contains('roomhead')) h=h.previousElementSibling; return h&&h.textContent`) === 'Kitchen');
  // inject two more photos -> timelapse
  await ev(`const ob=JSON.parse(localStorage.getItem('flora.outbox.v1')); ['2026-12-20T12:00:00Z','2026-12-27T12:00:00Z'].forEach((d,i)=>ob.push({table:'flora_photos',row:{id:'00000000-0000-4000-8000-00000000000'+i,flora_id:'${firstId}',photo_url:'../data/img/267'+(3+i)+'.jpg',source:'user',taken_at:d,is_current:true}}));
    localStorage.setItem('flora.outbox.v1',JSON.stringify(ob))`);
  await open(BROKEN);
  const plays = await ev(`return [document.querySelectorAll('.play').length, document.querySelectorAll('.card').length, document.querySelector('#status').textContent, JSON.parse(localStorage.getItem('flora.outbox.v1')).filter(x=>x.table==='flora_photos').length]`);
  ok('play icon at 3+ frames only', plays[0] === 1, JSON.stringify(plays));
  const cap = await ev(`document.querySelector('.play').click(); await new Promise(r=>setTimeout(r,500)); return [document.querySelector('#tl').hidden, document.querySelectorAll('#tlStage img').length, document.querySelectorAll('#tlDots span').length, document.querySelector('#tlCap').textContent]`);
  ok('timelapse opens with 3 frames, dots, dated caption', cap[0] === false && cap[1] === 3 && cap[2] === 3 && /Dec 13, 2026 .*1 \/ 3/.test(cap[3]), JSON.stringify(cap));
  await ev(`document.querySelector('#tlClose').click()`);
  const lm = await ev(`document.querySelectorAll('.learn')[1].click(); await new Promise(r=>setTimeout(r,200)); const b=document.querySelector('#lmBody');
    return [document.querySelector('#lm').hidden, !!b.querySelector('svg.plate'), b.querySelectorAll('.cls tr').length, b.textContent.includes('Origin'), b.textContent.includes('Biggest threats'), b.textContent.includes('Ongoing care') && b.textContent.includes('General notes') && b.textContent.includes('Last watered:'), b.textContent.includes('Interesting facts')]`);
  ok('Learn More: diagram, classification, origin, facts, threats, Ongoing care + General notes', lm[0] === false && lm[1] && lm[2] === 5 && lm[3] && lm[4] && lm[5] && lm[6], JSON.stringify(lm));
  await ev(`document.querySelector('#lmClose').click()`);
  const chip = await ev(`[...document.querySelectorAll('.chip')].find(c=>c.dataset.room==='Living').click(); await new Promise(r=>setTimeout(r,100)); return [...document.querySelectorAll('.roomhead')].map(h=>h.textContent)`);
  ok('Living chip shows only Living Room', chip.length === 1 && chip[0] === 'Living Room', JSON.stringify(chip));
  // this device's last interaction was on the plant it just moved to Kitchen -> Kitchen leads, rest standard
  ok('chips: All, then this person\'s last room (Kitchen), then Dining, Living, Master, Skyloft', (await ev(`return [...document.querySelectorAll('.chip')].slice(0,6).map(c=>c.dataset.room).join(',')`)) === ',Kitchen,Dining,Living,Master,Skyloft');
  ok('cards: Kitchen group first for this person', (await ev(`[...document.querySelectorAll('.chip')][0].click(); await new Promise(r=>setTimeout(r,100)); return document.querySelector('.roomhead').textContent`)) === 'Kitchen');
  ok('add-plant lives at the bottom', await ev(`const a=document.querySelector('.addplant'); return !a.nextElementSibling && document.querySelector('#plants').compareDocumentPosition(a) & 4`));

  console.log('B. fake gateway that stores rows');
  await open('localStorage.clear();' + FAKE);
  ok('status line connected', /Connected/.test(await ev(`return document.querySelector('#status').textContent`)));
  const id2 = await ev(`return document.querySelectorAll('.card')[2].dataset.id`);
  const m2 = await ev(`const c=document.querySelector('.card[data-id="${id2}"]'); const t=c.querySelector('.care'); t.value='Rotated a quarter turn'; t.dispatchEvent(new Event('input'));
    c.querySelector('.save').click(); await new Promise(r=>setTimeout(r,400)); return document.querySelector('.card[data-id="${id2}"] .st').textContent`);
  ok('saved only after read-back', /Saved to the shared backend/.test(m2) && (await ev(`return window.__fakeCalls.slice(-2).join(',')`)) === 'flora_care_log:create,flora_care_log:get', m2);
  ok('outbox empty after confirmed save', (await ev(`return JSON.parse(localStorage.getItem('flora.outbox.v1')).length`)) === 0);
  ok('no update/delete calls ever made', (await ev(`return window.__fakeCalls.filter(c=>/:(update|delete)$/.test(c)).length`)) === 0);

  console.log('C. Bridgit card with a simulated phone bridge (tables, camera, image finder)');
  const BRIDGE = `(() => {
    const T = {}; let n = 0; window.__acts = [];
    window.Bridgit = { act: async (req) => {
      window.__acts.push((req.method||'GET') + ' ' + req.path);
      const m = req.path.match(/^\\/v1\\/applet\\/tables\\/([a-z_]+)\\/rows$/);
      if (m && req.method === 'POST') { (T[m[1]] = T[m[1]] || []).push({ id: 'r' + (++n), row: req.body.row }); return { ok: true, body: { id: 'r' + n } }; }
      if (m) return { ok: true, body: { items: T[m[1]] || [], next: null } };
      if (req.path === '/v1/camera/snapshot') return { ok: true, body: { capture: { capture_id: 'cap' + (++n) } } };
      if (req.path.startsWith('/v1/captures/')) return { ok: true, body: { data_base64: '/9j/4AAQSkZJRgABAQ' } };
      if (req.path === '/v1/images/find') return { ok: true, body: { items: [{ label: 'yellow leaves' }, { label: 'dry soil' }] } };
      return { ok: false, body: { message: 'unexpected ' + req.path } };
    } };
  })();`;
  const CARD = 'file://' + new URL('./card.html', import.meta.url).pathname;
  { const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: BRIDGE });
    await send('Page.navigate', { url: CARD }); await sleep(1200); await send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
  ok('card renders 12 plants', await ev(`return document.querySelectorAll('.card').length`) === 12);
  const id3 = await ev(`return document.querySelectorAll('.card')[0].dataset.id`);
  const m3 = await ev(`const c=document.querySelector('.card[data-id="${id3}"]'); const t=c.querySelector('.care'); t.value='Misted'; t.dispatchEvent(new Event('input'));
    c.querySelector('.save').click(); await new Promise(r=>setTimeout(r,300)); return document.querySelector('.card[data-id="${id3}"] .st').textContent`);
  ok('card: saved on phone after read-back, cloud not claimed', /Saved on this phone ✓ · not synced/.test(m3), m3);
  const pre = await ev(`const c=document.querySelector('.card[data-id="${id3}"]'); return [c.querySelector('.gntext').textContent, c.querySelector('.lastwater').textContent, c.querySelector('.octext').textContent]`);
  const flow = await ev(`document.querySelector('.card[data-id="${id3}"] .snap').click(); await new Promise(r=>setTimeout(r,800));
    const c=document.querySelector('.card[data-id="${id3}"]');
    return [c.querySelector('.octext').textContent, c.querySelector('.rxpending').textContent, c.querySelector('.count')&&c.querySelector('.count').textContent, window.__acts.filter(a=>a.includes('images/find')).length]`);
  ok('card: new photo -> look -> Ongoing care reassessed', /Yellowing leaves seen/.test(flow[0]) && /water today/.test(flow[0]) && flow[1] === '' && flow[2] === '2 photos' && flow[3] === 1, JSON.stringify(flow));
  const logged = await ev(`return window.__acts.filter(a=>a.startsWith('POST /v1/applet')).map(a=>a.split('/')[4])`);
  ok('card: photo, photo log, reassess, check, ongoing_care rows appended', ['flora_care_log','flora_photos'].every(t=>logged.includes(t)) && logged.length === 6, JSON.stringify(logged));
  ok('card: health pill shows Watch', (await ev(`return document.querySelector('.card[data-id="${id3}"] .pill').textContent`)) === 'Watch');
  const post = await ev(`const c=document.querySelector('.card[data-id="${id3}"]'); return [c.querySelector('.gntext').textContent, c.querySelector('.lastwater').textContent, c.querySelector('.octext').textContent]`);
  ok('(c) new photo: Ongoing care changed, General notes byte-identical', post[2] !== pre[2] && post[0] === pre[0] && post[0].length > 40, JSON.stringify([pre, post]));
  ok('(e) new photo without a watering record leaves "Last watered" unchanged', pre[1] === 'Last watered: not known' && post[1] === pre[1], JSON.stringify([pre[1], post[1]]));
  const w3 = await ev(`const c=document.querySelector('.card[data-id="${id3}"]'); const w=c.querySelector('.watered'); w.checked=true; w.dispatchEvent(new Event('change'));
    c.querySelector('.save').click(); await new Promise(r=>setTimeout(r,300)); return document.querySelector('.card[data-id="${id3}"] .lastwater').textContent`);
  const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  ok('(e) a new recorded watering updates "Last watered"', w3 === 'Last watered: ' + today, w3);
  const lt = await ev(`let c=document.querySelector('.card[data-id="${id3}"]'); const l=c.querySelector('.light'); l.value='North window, two metres away'; l.dispatchEvent(new Event('input'));
    c.querySelector('.lightsave').click(); await new Promise(r=>setTimeout(r,400)); c=document.querySelector('.card[data-id="${id3}"]'); return [c.querySelector('.octext').textContent, c.querySelector('.gntext').textContent]`);
  ok('light note re-tunes Ongoing care but keeps the latest photo findings; General notes unchanged', /Yellowing leaves seen/.test(lt[0]) && /light is low/.test(lt[0]) && lt[1] === pre[0], JSON.stringify(lt));
  ok('card: watering is its own care-log row', (await ev(`return window.__acts.filter(a=>a.startsWith('POST /v1/applet/tables/flora_care_log')).length`)) === 8); // note, photo, reassess, check, ongoing_care, watered, light_note, ongoing_care
  // Ongoing care "Completed": stamped at tick time in the person's local day — 22:30 in Chicago stays Dec 19
  await send('Emulation.setTimezoneOverride', { timezoneId: 'America/Chicago' });
  const eve = await ev(`const real=Flora.now; Flora.now=()=>'2026-12-20T04:30:00.000Z'; // = Dec 19, 22:30 in Chicago
    const c=document.querySelector('.card[data-id="${id3}"]'), b=c.querySelector('.completed'); b.checked=true; b.dispatchEvent(new Event('change')); Flora.now=real;
    return [c.querySelector('.donedate').textContent, c.querySelector('.donedate').dataset.on, c.querySelector('.save').disabled, c.querySelector('.care').value]`);
  ok('(c) card: evening tick stamps the local day (Dec 19 22:30 Chicago -> Dec 19, not Dec 20); Save enabled with an empty note', eve[0] === 'Completed: Dec 19, 2026' && eve[1] === '2026-12-19' && eve[2] === false && eve[3] === '', JSON.stringify(eve));
  const cs = await ev(`document.querySelector('.card[data-id="${id3}"] .save').click(); await new Promise(r=>setTimeout(r,300)); const c=document.querySelector('.card[data-id="${id3}"]');
    return [c.querySelector('.completed').checked, c.querySelector('.donedate').textContent, c.querySelector('.st').textContent, window.__acts.filter(a=>a.startsWith('POST /v1/applet/tables/flora_care_log')).length]`);
  ok('(c) card: Save with no note records only the completion; checkbox stays ticked with its date', cs[0] === true && cs[1] === 'Completed: Dec 19, 2026' && /Saved on this phone/.test(cs[2]) && cs[3] === 9, JSON.stringify(cs));
  await send('Emulation.setTimezoneOverride', { timezoneId: '' });
  const reset = await ev(`document.querySelector('.card[data-id="${id3}"] .snap').click(); await new Promise(r=>setTimeout(r,800)); const c=document.querySelector('.card[data-id="${id3}"]');
    return [c.querySelector('.completed').checked, c.querySelector('.completed').disabled, c.querySelector('.donedate').textContent, c.querySelector('.count').textContent]`);
  ok('(d) card: a newer photo (new Ongoing care) resets Completed to unticked with no date', reset[0] === false && reset[1] === false && reset[2] === '' && reset[3] === '3 photos', JSON.stringify(reset));

  console.log('D. two people, one shared store (fake gateway persisted across visits)');
  const SHARED = `(() => {
    const K='__fakedb'; const load=()=>JSON.parse(localStorage.getItem(K)||'{"flora":{},"flora_photos":{},"flora_care_log":{},"flora_location_history":{}}');
    window.fetch = async (url, opt) => {
      const b = JSON.parse(opt.body), db = load(), t = db[b.resource]; const json = o => ({ ok: true, status: 200, json: async () => o });
      if (!t) return json({ data: null, error: 'Unknown resource: ' + b.resource });
      if (b.action === 'list') return json({ data: Object.values(t) });
      if (b.action === 'create') { t[b.data.id] = b.data; localStorage.setItem(K, JSON.stringify(db)); return json({ data: b.data }); }
      if (b.action === 'get') return json(t[b.id] ? { data: t[b.id] } : { data: null, error: 'Not found' });
      throw Error('client must never ' + b.action);
    };
  })();`;
  const as = who => `window.FLORA_AUTH={name:${JSON.stringify(who)}};` + SHARED;
  const heads = `return [...document.querySelectorAll('#plants .roomhead')].map(h=>h.textContent)`;
  const optgroups = `return [...document.querySelectorAll('#qnPlant optgroup')].map(g=>g.label)`;
  const STD = ['Dining Room', 'Living Room', 'Unassigned'];
  await open('localStorage.clear();' + as('Amber'));
  ok('(b) Amber, first visit (no history): standard room order, no error', JSON.stringify(await ev(heads)) === JSON.stringify(STD) && /Connected/.test(await ev(`return document.querySelector('#status').textContent`)));
  ok('(a) dropdown: "— Which plant? —" default, then optgroups by room in the standard order',
    (await ev(`const o=document.querySelector('#qnPlant').options[0]; return o.value+'|'+o.textContent`)) === '|— Which plant? —' && JSON.stringify(await ev(optgroups)) === JSON.stringify(STD));
  ok('(a) dropdown plants A–Z within a room', JSON.stringify(await ev(`return [...document.querySelectorAll('#qnPlant optgroup')].map(g=>[...g.children].map(o=>o.textContent))`)) === JSON.stringify([
    ['Norfolk Island pine', 'Succulents — tray'], ['Monstera', 'Palm', 'Rubber plant', 'Succulents — pencil cactus mix'],
    ['Bromeliad', 'Calathea', 'Christmas cactus', 'Curly spider plant', 'Golden pothos', 'Money tree']].map((g, i) => g.map(n => n + ' — ' + STD[i])))); // labels carry the room
  const allRx = await ev(`return [...document.querySelectorAll('.card')].map(c=>[[...c.querySelectorAll('.rx section > b, .rx section .gnhead > b')].map(b=>b.textContent).join('/'), c.querySelector('.octext').textContent.trim().length, c.querySelector('.gntext').textContent.trim().length, c.querySelector('.lastwater').textContent])`);
  ok('(d) all 12 cards: "Ongoing care" then "General notes", both non-empty, with Last watered', allRx.length === 12 && allRx.every(r => r[0] === 'Ongoing care/General notes' && r[1] > 20 && r[2] > 40 && r[3] === 'Last watered: not known'), JSON.stringify(allRx));
  ok('(d) no card still shows a single "Prescription for Care"', !(await ev(`return document.querySelector('#plants').textContent.includes('Prescription for Care')`)));
  const calathea = await ev(`return [...document.querySelectorAll('#qnPlant option')].find(o=>o.textContent==='Calathea — Unassigned').value`);
  await ev(`const s=document.querySelector('#qnPlant'); s.value='${calathea}'; s.dispatchEvent(new Event('change')); await new Promise(r=>setTimeout(r,400))`);
  ok('(b) picking a plant does not reshuffle lists mid-visit', JSON.stringify(await ev(heads)) === JSON.stringify(STD));
  const readA = await ev(`return Object.values(JSON.parse(localStorage.getItem('__fakedb')).flora_care_log).map(r=>({created_by:r.created_by,action:r.action,flora_id:r.flora_id,space_id:(r.details||{}).space_id===undefined?undefined:(r.details||{}).space_id}))`);
  console.log('    shared store after Amber picked Calathea:', JSON.stringify(readA));
  ok('(b) the pick is a shared care-log row by Amber', readA.length === 1 && readA[0].created_by === 'Amber' && readA[0].action === 'selected' && readA[0].flora_id === calathea);

  await open(as('Amber'));
  const lrA = await ev(`const st=FloraApp._state(); return { me: st.me, firstRoom: st.firstRoom, readback: Flora.lastRoom(st.rows, 'Amber', st.S) }`);
  console.log('    Amber next visit, read back from the shared store:', JSON.stringify(lrA));
  const hA = await ev(heads);
  ok('(b) Amber next visit: her last room (Unassigned) leads the card list', JSON.stringify(hA) === JSON.stringify(['Unassigned', 'Dining Room', 'Living Room']), JSON.stringify([hA, lrA, await ev(`return [document.querySelector('#status').textContent, FloraApp._state().rows.flora_care_log.length]`)]));
  ok('(b) … and the dropdown', JSON.stringify(await ev(optgroups)) === JSON.stringify(['Unassigned', 'Dining Room', 'Living Room']));
  ok('(b) … and the room filter chips (after All rooms)', (await ev(`return [...document.querySelectorAll('.chip')].slice(0,2).map(c=>c.dataset.room).join(',')`)) === ',Unassigned');
  // Amber saves a note in the Living Room -> her next visit leads with Living
  const monstera = await ev(`return [...document.querySelectorAll('#qnPlant option')].find(o=>o.textContent==='Monstera — Living Room').value`);
  await ev(`const s=document.querySelector('#qnPlant'); s.value='${monstera}'; const t=document.querySelector('#qnText'); t.value='Wiped leaves'; t.dispatchEvent(new Event('input'));
    document.querySelector('#qnSave').click(); await new Promise(r=>setTimeout(r,400))`);

  await open(as('Bob'));
  const lrB = await ev(`const st=FloraApp._state(); return { me: st.me, firstRoom: st.firstRoom, readback: Flora.lastRoom(st.rows, 'Bob', st.S) }`);
  console.log('    Bob first visit, read back from the same shared store:', JSON.stringify(lrB));
  ok('(b) Bob (no history) is unaffected by Amber: standard order', lrB.firstRoom === null && lrB.readback === null && JSON.stringify(await ev(heads)) === JSON.stringify(STD));
  await ev(`const s=document.querySelector('#qnPlant'); s.value='${calathea}'; const w=document.querySelector('#qnWatered'); w.checked=true; w.dispatchEvent(new Event('change'));
    if (document.querySelector('#qnSave').disabled) throw Error('save disabled with Watered ticked'); document.querySelector('#qnSave').click(); await new Promise(r=>setTimeout(r,400))`);
  ok('(e) top box "Watered" alone records a watering (no note text needed)', (await ev(`return document.querySelector('.card[data-id="${calathea}"] .lastwater').textContent`)) === 'Last watered: ' + today);

  await open(as('Amber'));
  const lrA2 = await ev(`const st=FloraApp._state(); return { firstRoom: st.firstRoom, readback: Flora.lastRoom(st.rows, 'Amber', st.S) }`);
  console.log('    Amber third visit:', JSON.stringify(lrA2));
  ok('(b) Amber: latest interaction (note on Monstera) -> Living Room leads; Bob\'s watering did not change hers', JSON.stringify(await ev(heads)) === JSON.stringify(['Living Room', 'Dining Room', 'Unassigned']) && lrA2.readback.plant_id === monstera);
  await open(as('Bob'));
  ok('(b) Bob: his own last room (Unassigned, Calathea) leads', JSON.stringify(await ev(heads)) === JSON.stringify(['Unassigned', 'Dining Room', 'Living Room']));
  ok('(e) recorded watering read back from the shared store on another visit', (await ev(`return document.querySelector('.card[data-id="${calathea}"] .lastwater').textContent`)) === 'Last watered: ' + today &&
    (await ev(`return document.querySelectorAll('.lastwater')`)) && (await ev(`return [...document.querySelectorAll('.lastwater')].filter(e=>e.textContent==='Last watered: not known').length`)) === 11);
  const finalRows = await ev(`return Object.values(JSON.parse(localStorage.getItem('__fakedb')).flora_care_log).sort((a,b)=>a.created_at.localeCompare(b.created_at)).map(r=>r.created_by+':'+r.action)`);
  console.log('    shared care log (created_by:action):', JSON.stringify(finalRows));

  console.log('E. room from the card, room in titles, Ongoing care "Completed" — read back by a second person');
  const KITCHEN = '14c1b7bf-42b0-40cb-b93f-f7a2b582f4a4';
  const card = (pid, js) => `const c=document.querySelector('.card[data-id="${pid}"]'); ${js}`;
  const headOf = pid => card(pid, `let h=c.previousElementSibling; while(h&&!h.classList.contains('roomhead')) h=h.previousElementSibling; return h&&h.textContent`);
  const chipN = r => `const c=[...document.querySelectorAll('.chip')].find(c=>c.dataset.room==='${r}'); return c ? Number((c.querySelector('i')||{}).textContent||0) : 0`;
  await open(as('Amber'));
  const titles = await ev(`return [...document.querySelectorAll('#plants .card')].map(c=>{let h=c.previousElementSibling; while(!h.classList.contains('roomhead')) h=h.previousElementSibling; return [c.querySelector('h3').textContent, h.textContent]})`);
  ok('(b) every card title is "<name> — <room>" for its room group', titles.length === 12 && titles.every(([t, r]) => t.endsWith(' — ' + (r === 'Unassigned' ? 'Unassigned' : r)) && !t.startsWith(' ')), JSON.stringify(titles));
  const bromeliad = await ev(`return [...document.querySelectorAll('#qnPlant option')].find(o=>o.textContent==='Bromeliad — Unassigned').value`);
  ok('(b) "Bromeliad — Unassigned" and "Monstera — Living Room" titles', (await ev(card(bromeliad, `return c.querySelector('h3').textContent`))) === 'Bromeliad — Unassigned' &&
    (await ev(card(monstera, `return c.querySelector('h3').textContent`))) === 'Monstera — Living Room');
  const rs = await ev(card(bromeliad, `const s=c.querySelector('.roomsel'); return [!!s, s.value, [...s.options].map(o=>o.textContent), !c.querySelector('details').contains(s)]`));
  const ordered = await ev(`return ['Unassigned', ...FloraApp._state().S.spaces.map(s=>s.name)]`);
  ok('(a) every card has a visible Room select (outside the collapsed section): Unassigned + spaces in room order, current room shown', rs[0] && rs[1] === '' && JSON.stringify(rs[2]) === JSON.stringify(ordered) && rs[3] &&
    (await ev(`return document.querySelectorAll('#plants .card .roomsel').length`)) === 12 && (await ev(card(monstera, `return c.querySelector('.roomsel').selectedOptions[0].textContent`))) === 'Living Room', JSON.stringify(rs));
  ok('no card shows Completed ticked from notes or waterings already in the store', (await ev(`return document.querySelectorAll('.completed:checked').length`)) === 0);
  const un0 = await ev(chipN('Unassigned'));
  await ev(card(bromeliad, `const s=c.querySelector('.roomsel'); s.value='${KITCHEN}'; s.dispatchEvent(new Event('change')); await new Promise(r=>setTimeout(r,500))`));
  const mv = await ev(card(bromeliad, `return [c.querySelector('h3').textContent, c.querySelector('.roomsel').value, c.querySelector('.space').value, c.querySelector('.st').textContent]`));
  ok('(a) card Room select: Unassigned Bromeliad moves under Kitchen at once; title + Space select (same field) follow', (await ev(headOf(bromeliad))) === 'Kitchen' && mv[0] === 'Bromeliad — Kitchen' && mv[1] === KITCHEN && mv[2] === KITCHEN && /Saved to the shared backend/.test(mv[3]), JSON.stringify(mv));
  ok('(a) room chips/counts update: Kitchen 1, Unassigned one fewer', (await ev(chipN('Kitchen'))) === 1 && (await ev(chipN('Unassigned'))) === un0 - 1);
  ok('(a) dropdown re-groups: Bromeliad under a Kitchen optgroup, labelled with the room', (await ev(`const g=[...document.querySelectorAll('#qnPlant optgroup')].find(g=>g.label==='Kitchen'); return g && [...g.children].map(o=>o.textContent).join('|')`)) === 'Bromeliad — Kitchen');
  const mvRows = await ev(`return Object.values(JSON.parse(localStorage.getItem('__fakedb')).flora_location_history).filter(r=>r.flora_id==='${bromeliad}')`);
  ok('(a) a "moved" flora_location_history row (from Unassigned to Kitchen, by Amber) is in the shared store', mvRows.length === 1 && mvRows[0].from_space_id === null && mvRows[0].to_space_id === KITCHEN && mvRows[0].moved_by === 'Amber', JSON.stringify(mvRows));

  // Completed: tick -> date -> untick clears -> tick -> Save (empty note) -> recorded
  const today2 = await ev(`return new Date().toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})`);
  const tick = await ev(card(monstera, `const b=c.querySelector('.completed'), sv=c.querySelector('.save'), d=c.querySelector('.donedate');
    b.checked=true; b.dispatchEvent(new Event('change')); const a=[d.textContent, sv.disabled];
    b.checked=false; b.dispatchEvent(new Event('change')); const u=[d.textContent, sv.disabled, d.dataset.on||null];
    b.checked=true; b.dispatchEvent(new Event('change')); return [a, u, d.textContent, sv.disabled, d.dataset.on]`));
  const localToday = await ev(`return Flora.today()`);
  ok('(c) ticking stamps today\'s date next to the box; unticking before Save clears it; Save enabled with an empty note', tick[0][0] === 'Completed: ' + today2 && tick[0][1] === false && tick[1][0] === '' && tick[1][1] === true && tick[1][2] === null && tick[2] === 'Completed: ' + today2 && tick[3] === false && tick[4] === localToday, JSON.stringify(tick));
  ok('(c) nothing is written before Save', (await ev(`return Object.values(JSON.parse(localStorage.getItem('__fakedb')).flora_care_log).filter(r=>r.action==='ongoing_completed').length`)) === 0);
  const sv = await ev(card(monstera, `c.querySelector('.save').click(); await new Promise(r=>setTimeout(r,500)); const d=document.querySelector('.card[data-id="${monstera}"]');
    return [d.querySelector('.completed').checked, d.querySelector('.completed').disabled, d.querySelector('.donedate').textContent, d.querySelector('.st').textContent]`));
  const cRows = await ev(`return Object.values(JSON.parse(localStorage.getItem('__fakedb')).flora_care_log).filter(r=>r.action==='ongoing_completed')`);
  ok('(c) Save writes one ongoing_completed care-log row with the date in details (no note row)', cRows.length === 1 && cRows[0].flora_id === monstera && cRows[0].details.completed_on === localToday && cRows[0].created_by === 'Amber' &&
    (await ev(`return Object.values(JSON.parse(localStorage.getItem('__fakedb')).flora_care_log).filter(r=>r.action==='note'&&r.flora_id==='${monstera}').length`)) === 1, JSON.stringify(cRows)); // the 1 note is Amber's 'Wiped leaves' from D
  ok('(c) after Save the box stays ticked with its recorded date, saved to the shared backend', sv[0] && sv[1] && sv[2] === 'Completed: ' + today2 && /Saved to the shared backend/.test(sv[3]), JSON.stringify(sv));
  ok('(c) card history lists the completion', (await ev(card(monstera, `return c.querySelector('.hist').textContent`))).includes('Ongoing care completed (' + today2 + ')'));

  await open(as('Bob'));
  ok('(a) second person reads the move back: Bromeliad under Kitchen, Room select + title show Kitchen', (await ev(headOf(bromeliad))) === 'Kitchen' &&
    JSON.stringify(await ev(card(bromeliad, `return [c.querySelector('h3').textContent, c.querySelector('.roomsel').value, c.querySelector('.hist').textContent.includes('Moved to Kitchen')]`))) === JSON.stringify(['Bromeliad — Kitchen', KITCHEN, true]));
  const bobDone = await ev(card(monstera, `return [c.querySelector('.completed').checked, c.querySelector('.donedate').textContent, c.querySelector('.donedate').dataset.on]`));
  ok('(c) second person reads the completion back: ticked, same recorded date', bobDone[0] === true && bobDone[1] === 'Completed: ' + today2 && bobDone[2] === localToday, JSON.stringify(bobDone));
  // a later note + watering is not new Ongoing care: the completion stays
  await ev(card(monstera, `const t=c.querySelector('.care'); t.value='Misted'; t.dispatchEvent(new Event('input')); const w=c.querySelector('.watered'); w.checked=true; w.dispatchEvent(new Event('change'));
    c.querySelector('.save').click(); await new Promise(r=>setTimeout(r,500))`));
  ok('a later note + watering leaves Completed as recorded (and writes no completion)', JSON.stringify(await ev(card(monstera, `return [c.querySelector('.completed').checked, c.querySelector('.donedate').textContent]`))) === JSON.stringify([true, 'Completed: ' + today2]) &&
    (await ev(`return Object.values(JSON.parse(localStorage.getItem('__fakedb')).flora_care_log).filter(r=>r.action==='ongoing_completed').length`)) === 1);
  // Room select back to Unassigned works the same way; the Space select drives the same field
  const moneytree = await ev(`return [...document.querySelectorAll('#qnPlant option')].find(o=>o.textContent==='Money tree — Unassigned').value`);
  await ev(card(bromeliad, `const s=c.querySelector('.roomsel'); s.value=''; s.dispatchEvent(new Event('change')); await new Promise(r=>setTimeout(r,500))`));
  await ev(card(moneytree, `const s=c.querySelector('.space'); s.value='${KITCHEN}'; s.dispatchEvent(new Event('change')); await new Promise(r=>setTimeout(r,500))`));
  ok('(a) card Room select back to Unassigned, and the Space select keeps working and syncs the card Room select', (await ev(headOf(bromeliad))) === 'Unassigned' && (await ev(headOf(moneytree))) === 'Kitchen' &&
    JSON.stringify(await ev(card(moneytree, `return [c.querySelector('.roomsel').value, c.querySelector('h3').textContent]`))) === JSON.stringify([KITCHEN, 'Money tree — Kitchen']) &&
    (await ev(`return Object.values(JSON.parse(localStorage.getItem('__fakedb')).flora_location_history).filter(r=>r.flora_id==='${bromeliad}').map(r=>(r.from_space_id||'-')+'>'+(r.to_space_id||'-')).sort().join(',')`)) === '->' + KITCHEN + ',' + KITCHEN + '>-');
  // a newer photo (from any device) = new Ongoing care: the completion resets for everyone
  await ev(`const db=JSON.parse(localStorage.getItem('__fakedb')); const id='00000000-0000-4000-8000-0000000000e1';
    db.flora_photos[id]={id,flora_id:'${monstera}',photo_url:'../data/img/2670.jpg',source:'user',added_by_name:'Bob',taken_at:new Date(Date.now()+1000).toISOString(),is_current:true,created_at:new Date(Date.now()+1000).toISOString()};
    localStorage.setItem('__fakedb', JSON.stringify(db))`);
  await open(as('Amber'));
  const after = await ev(card(monstera, `return [c.querySelector('.completed').checked, c.querySelector('.completed').disabled, c.querySelector('.donedate').textContent, c.querySelector('.count').textContent]`));
  ok('(d) a newer photo after the completion resets it: unticked, no date (read back by Amber)', after[0] === false && after[1] === false && after[2] === '' && after[3] === '2 photos', JSON.stringify(after));
  console.log(`\n${results.length} checks passed`);
} finally { proc.kill(); }
