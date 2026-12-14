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

async function open(stub) {
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: stub });
  await send('Page.navigate', { url: PAGE }); await sleep(1500);
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}
const results = [];
function ok(name, cond, info) { results.push([name, !!cond]); assert.ok(cond, name + ' ' + (info || '')); console.log('  ✓', name); }

try {
  ws = new WebSocket(await connect());
  await new Promise(r => ws.onopen = r);
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(Error(d.error.message)) : p.res(d.result); } };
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
  const wm = await ev(`const c=document.querySelector('.card[data-id="${firstId}"]'); c.querySelector('.water').click(); await new Promise(r=>setTimeout(r,300));
    return document.querySelector('.card[data-id="${firstId}"] .wmeta').textContent`);
  ok('watered sets last + next due', /Last .*Next /.test(wm), wm);
  const sym = await ev(`let c=document.querySelector('.card[data-id="${firstId}"]'); const i=c.querySelector('.symtext'); i.value='Brown needles at the bottom'; i.dispatchEvent(new Event('input'));
    c.querySelector('.symadd').click(); await new Promise(r=>setTimeout(r,300)); c=document.querySelector('.card[data-id="${firstId}"]');
    return c.querySelector('.sym ul').textContent`);
  ok('symptom listed with date', /Brown needles/.test(sym) && /20\d\d/.test(sym), sym);
  ok('symptom is a problem_flag care-log row', await ev(`return JSON.parse(localStorage.getItem('flora.outbox.v1')).some(x=>x.table==='flora_care_log'&&x.row.action==='problem'&&x.row.problem_flag===true)`));
  // move to Kitchen -> location history + prescription change
  await ev(`const c=document.querySelector('.card[data-id="${firstId}"]'); const s=c.querySelector('.space'); s.value='14c1b7bf-42b0-40cb-b93f-f7a2b582f4a4'; s.dispatchEvent(new Event('change')); await new Promise(r=>setTimeout(r,400))`);
  const tabs = await ev(`return JSON.parse(localStorage.getItem('flora.outbox.v1')).map(x=>x.table+':'+(x.row.action||''))`);
  ok('move writes flora_location_history', tabs.includes('flora_location_history:'));
  ok('move logs a prescription change (old kept in details.previous)', await ev(`return JSON.parse(localStorage.getItem('flora.outbox.v1')).some(x=>x.row.action==='prescription'&&x.row.details.previous&&/Kitchen/.test(x.row.details.text+x.row.details.reason))`));
  ok('card now under Kitchen', await ev(`const c=document.querySelector('.card[data-id="${firstId}"]'); let h=c.previousElementSibling; while(h&&!h.classList.contains('roomhead')) h=h.previousElementSibling; return h&&h.textContent`) === 'Kitchen');
  // inject two more photos -> timelapse
  await ev(`const ob=JSON.parse(localStorage.getItem('flora.outbox.v1')); ['2026-12-20T12:00:00Z','2026-12-27T12:00:00Z'].forEach((d,i)=>ob.push({table:'flora_photos',row:{id:'00000000-0000-4000-8000-00000000000'+i,flora_id:'${firstId}',photo_url:'../data/img/267'+(3+i)+'.jpg',source:'user',taken_at:d,is_current:true}}));
    localStorage.setItem('flora.outbox.v1',JSON.stringify(ob))`);
  await open(BROKEN);
  ok('play icon at 3+ frames only', await ev(`return document.querySelectorAll('.play').length`) === 1);
  const cap = await ev(`document.querySelector('.play').click(); await new Promise(r=>setTimeout(r,500)); return [document.querySelector('#tl').hidden, document.querySelectorAll('#tlStage img').length, document.querySelectorAll('#tlDots span').length, document.querySelector('#tlCap').textContent]`);
  ok('timelapse opens with 3 frames, dots, dated caption', cap[0] === false && cap[1] === 3 && cap[2] === 3 && /Dec 13, 2026 .*1 \/ 3/.test(cap[3]), JSON.stringify(cap));
  await ev(`document.querySelector('#tlClose').click()`);
  const lm = await ev(`document.querySelectorAll('.learn')[1].click(); await new Promise(r=>setTimeout(r,200)); const b=document.querySelector('#lmBody');
    return [document.querySelector('#lm').hidden, !!b.querySelector('svg.plate'), b.querySelectorAll('.cls tr').length, b.textContent.includes('Origin'), b.textContent.includes('Biggest threats'), b.textContent.includes('Prescription for Care'), b.textContent.includes('Interesting facts')]`);
  ok('Learn More: diagram, classification, origin, facts, threats, prescription', lm[0] === false && lm[1] && lm[2] === 5 && lm[3] && lm[4] && lm[5] && lm[6], JSON.stringify(lm));
  await ev(`document.querySelector('#lmClose').click()`);
  const chip = await ev(`[...document.querySelectorAll('.chip')].find(c=>c.dataset.room==='Living').click(); await new Promise(r=>setTimeout(r,100)); return [...document.querySelectorAll('.roomhead')].map(h=>h.textContent)`);
  ok('Living chip shows only Living Room', chip.length === 1 && chip[0] === 'Living Room', JSON.stringify(chip));
  ok('chips ordered All, Dining, Living, Kitchen, Master, Skyloft', (await ev(`return [...document.querySelectorAll('.chip')].slice(0,6).map(c=>c.dataset.room).join(',')`)) === ',Dining,Living,Kitchen,Master,Skyloft');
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
  const flow = await ev(`document.querySelector('.card[data-id="${id3}"] .snap').click(); await new Promise(r=>setTimeout(r,800));
    const c=document.querySelector('.card[data-id="${id3}"]');
    return [c.querySelector('.rxtext').textContent, c.querySelector('.rxpending').textContent, c.querySelector('.count')&&c.querySelector('.count').textContent, window.__acts.filter(a=>a.includes('images/find')).length]`);
  ok('card: new photo -> look -> prescription reassessed', /Yellowing leaves seen/.test(flow[0]) && /water today/.test(flow[0]) && flow[1] === '' && flow[2] === '2 photos' && flow[3] === 1, JSON.stringify(flow));
  const logged = await ev(`return window.__acts.filter(a=>a.startsWith('POST /v1/applet')).map(a=>a.split('/')[4])`);
  ok('card: photo, photo log, reassess, check, prescription rows appended', ['flora_care_log','flora_photos'].every(t=>logged.includes(t)) && logged.length === 6, JSON.stringify(logged));
  ok('card: health pill shows Watch', (await ev(`return document.querySelector('.card[data-id="${id3}"] .pill').textContent`)) === 'Watch');
  console.log(`\n${results.length} checks passed`);
} finally { proc.kill(); }
