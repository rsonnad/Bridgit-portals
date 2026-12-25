// The portal in headless Chromium: the house page against the real service over HTTP, and the card against the same
// service through a stand-in for the phone's connection. Run: CHROME=/path/to/chrome-headless-shell node --test
// portals/front-door-monitor/package/web.test.mjs   (SHOTS=/some/folder also saves screenshots)
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { DRIVE, PORCH, setup } from '../service/test/helpers.mjs';
import { createServer } from '../service/lib/server.mjs';
import * as jpeg from '../service/lib/jpeg.mjs';

const { CHROME, SHOTS } = process.env, skip = CHROME ? false : 'set CHROME to a headless Chromium', timeout = 300_000;
const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url)), CARD = fileURLToPath(new URL('card.html', import.meta.url));
let proc, port, profile; const shots = {};
before(async () => {
  if (skip) return;
  profile = mkdtempSync(join(tmpdir(), 'fdm-chrome-')); port = 9400 + Math.floor(Math.random() * 500);
  proc = spawn(CHROME, ['--no-sandbox', '--headless', '--disable-gpu', '--disable-dev-shm-usage', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore' });
  for (const [k, src] of [['porch', 'testsrc2=s=640x360'], ['drive', 'smptebars=s=640x360']]) shots[k] = await jpeg.ffmpeg(['-f', 'lavfi', '-i', src, '-frames:v', '1', '-f', 'mjpeg', 'pipe:1']);
});
after(async () => { if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } });

async function open(t, url, { width = 1000, height = 900, dark = false, before = '' } = {}) {
  let page; for (let i = 0; i < 100 && !page; i++) { try { page = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json(); } catch { await sleep(200); } }
  const ws = new WebSocket(page.webSocketDebuggerUrl), waiting = new Map(), errors = []; let n = 0;
  await new Promise(r => ws.onopen = r);
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) { const p = waiting.get(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text); else if (d.method === 'Log.entryAdded' && d.params.entry.source === 'security') errors.push(d.params.entry.text); };
  const send = (method, params = {}) => new Promise((res, rej) => { waiting.set(++n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
  const p = {
    errors,
    async run(code) { const r = await send('Runtime.evaluate', { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; },
    async until(what, code) { for (let i = 0; i < 150; i++) { if (await p.run('return ' + code)) return; await sleep(100); } throw new Error('Never happened: ' + what + '\n' + await p.run('return document.body.innerText.slice(0,1500)')); },
    text: () => p.run('return document.querySelector("main").innerText'),
    click: label => p.run(`const b=[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&b.innerText.trim()===${JSON.stringify(label)})[0]; if(!b) throw Error('no button '+${JSON.stringify(label)}); b.click()`),
    set: (id, v) => p.run(`const e=document.getElementById(${JSON.stringify(id)}); if(e.type==='checkbox') e.checked=${JSON.stringify(v)}; else e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('change',{bubbles:true}))`),
    async shot(name) { if (!SHOTS) return; const h = await p.run('return document.documentElement.scrollHeight'); const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.min(h, 3200), scale: 1 } }); writeFileSync(join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64')); },
    fits: () => p.run('return document.documentElement.scrollWidth<=innerWidth'),
    small: () => p.run(`return [...document.querySelectorAll('button,input:not([type=checkbox]),select,summary')].filter(e=>e.offsetParent&&e.getBoundingClientRect().height<44).map(e=>e.outerHTML.slice(0,80))`),
    unlabelled: () => p.run(`return [...document.querySelectorAll('input,select,textarea')].filter(e=>!e.labels.length).map(e=>e.outerHTML.slice(0,80))`)
  };
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
  if (before) await send('Page.addScriptToEvaluateOnNewDocument', { source: before });
  await send('Page.navigate', { url });
  t.after(() => { send('Page.close').catch(() => {}); ws.close(); }); // a closing page may never answer
  return p;
}
async function house(t) {
  const w = await setup(t); w.t = Date.now();
  w.m.io.snapshot = async c => { if (w.offline) throw new Error('no answer in time'); return shots[c.role === 'driveway' ? 'drive' : 'porch']; };
  const s = createServer(w.m, { page: PAGE }); await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => { s.close(); s.closeAllConnections(); });
  w.url = `http://127.0.0.1:${s.address().port}/`; w.key = w.m.db.addAccess('Test', 'configure', w.t).token;
  w.seed = () => { const add = (kind, change, min, x = {}) => { const e = w.m.db.addEvent({ kind, change, camera_id: kind === 'vehicle' ? 'drive' : 'porch', camera_name: kind === 'vehicle' ? 'Drive' : 'Porch', source: 'vision', confidence: 0.91, started_at: w.t - min * 60000, ...x }); w.m.keepPhoto(e, shots.porch); return e; };
    return { car: add('vehicle', 'arrived', 1500, { count: 2 }), visit: add('person', 'arrived', 42, { greeted: true, ended_at: w.t - 40 * 60000 }), box: add('package', 'delivered', 41, { waiting: true, note: '<img src=x onerror=alert(1)>' }) }; };
  return w;
}

test('house page: from an empty monitor to a checked camera, settings and credentials, all in Setup', { skip, timeout }, async t => {
  const w = await house(t), p = await open(t, w.url);
  await p.until('key form', `!!document.getElementById('key')`);
  await p.set('key', 'wrong'); await p.click('Open'); await p.until('refused', `document.querySelector('#gate .msg')?.innerText.includes('valid access key')`);
  await p.set('key', w.key); await p.click('Open'); await p.until('now', `document.querySelector('#now').innerText.includes('Left to set up')`);
  assert.match(await p.text(), /No front porch camera yet/); await p.shot('web-empty');
  await p.click('Setup'); await p.until('setup', `!!document.getElementById('c-name-new')&&document.querySelectorAll('#streams option').length===2`);
  await p.set('c-name-new', 'Porch'); await p.set('c-stream-new', 'porch-med'); await p.click('Add camera');
  await p.until('added', `document.getElementById('cams').innerText.includes('view not checked yet')`);
  await p.click('Check its view'); await p.until('picture', `document.querySelector('#cams img')?.naturalWidth>0`); await p.shot('web-check-view');
  await p.click('Yes, this view works'); await p.until('checked', `document.getElementById('cams').innerText.includes('view checked')`);
  assert.equal(w.m.camera('porch').view_confirmed, true);
  // Unsaved text in one part survives saving another.
  await p.set('f-greeting.text', 'Welcome!'); await p.set('f-notify.vehicle', true); await p.set('s-webhook_url', 'https://hooks.test/abc');
  await p.run(`document.getElementById('f-notify.vehicle').form.querySelector('button.main').click()`);
  await p.until('saved', `document.getElementById('f-notify.vehicle').form.querySelector('.msg').innerText==='Saved'`);
  assert.deepEqual([w.m.cfg.settings.notify.vehicle, w.m.secrets.get('webhook_url'), await p.run(`return document.getElementById('f-greeting.text').value`)], [true, 'https://hooks.test/abc', 'Welcome!']);
  assert.ok(!(await p.run('return document.documentElement.innerHTML')).includes('hooks.test/abc'));
  await p.set('f-greeting.volume', '500'); await p.click('Say it now');
  await p.until('error', `document.getElementById('f-greeting.volume').form.querySelector('.msg').innerText.includes('1 to 80')`); assert.equal(w.spoken.length, 0);
  await p.set('f-greeting.volume', '35'); await p.click('Say it now'); await p.until('spoken', `document.getElementById('f-greeting.volume').form.querySelector('.msg').innerText==='Done'`); assert.deepEqual(w.spoken, ['Welcome!']);
  w.run('config_set', { set: { retention: { days: 5 } } }); await p.set('f-retention.days', '7');
  await p.run(`document.getElementById('f-retention.days').form.querySelector('button.main').click()`); await p.until('conflict', `document.getElementById('setup').innerText.includes('changed by someone else')`);
  assert.equal(w.m.cfg.settings.retention.days, 5); assert.deepEqual(await p.unlabelled(), []); assert.deepEqual(await p.small(), []); await p.shot('web-setup'); assert.deepEqual(p.errors, []);
});

test('house page: live pictures from both cameras, waiting package, history, a note, and a camera going offline', { skip, timeout }, async t => {
  const w = await house(t); await w.run('camera_add', { camera: PORCH }); await w.run('camera_add', { camera: DRIVE }); const seed = w.seed();
  const p = await open(t, w.url, { before: `localStorage.setItem('front-door-key',${JSON.stringify(w.key)})` });
  await p.until('two live pictures', `[...document.querySelectorAll('.views img')].filter(i=>i.naturalWidth>0).length===2`);
  const src = await p.run(`return document.querySelector('.views img').src`); w.t += 5000; await p.until('next picture', `document.querySelector('.views img').src!==${JSON.stringify(src)}`);
  assert.match(await p.run(`return document.getElementById('line').innerText`), /^1 package waiting outside/); await p.shot('web-now');
  await p.click('History'); await p.until('history', `document.querySelectorAll('#history li').length===3`); assert.match(await p.text(), /2 vehicles arrived/);
  await p.until('thumbnails', `[...document.querySelectorAll('#history img')].every(i=>i.naturalWidth>0)`); await p.shot('web-history');
  await p.run(`document.querySelector('[data-event="${seed.box.id}"]').click()`); await p.until('photo', `document.querySelector('#detail img')?.naturalWidth>0`);
  assert.equal(await p.run(`return document.getElementById('note').value`), '<img src=x onerror=alert(1)>'); await p.shot('web-event');
  await p.set('note', 'On the kitchen table'); await p.click('Save note'); await p.until('closed', `!document.getElementById('detail').open`); assert.equal(w.m.db.getEvent(seed.box.id).note, 'On the kitchen table');
  await p.click('Packages'); await p.until('filtered', `document.querySelectorAll('#history li').length===1`);
  await p.click('Brought in'); await p.until('done', `document.getElementById('line').innerText.startsWith('No packages waiting')`); assert.equal(w.m.db.getEvent(seed.box.id).waiting, false);
  w.offline = true; w.t += 60000; await p.click('Now'); await p.until('offline', `document.querySelector('#now').innerText.includes('Offline since')`); assert.deepEqual(p.errors, []);
});

test('card: pictures, news and settings through the phone’s connection; no credentials; clear words when the house is away', { skip, timeout }, async t => {
  const w = await house(t); await w.run('camera_add', { camera: PORCH }); await w.run('camera_add', { camera: DRIVE }); w.seed();
  const file = join(profile, 'card.html'); // as the phone loads it: its data filled in, and Bridgit's own page rules first
  writeFileSync(file, readFileSync(CARD, 'utf8').replace('/*RECIPE*/{}/*END RECIPE*/', '{"connection":"conn_1"}').replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src ${w.url}">`));
  const phone = `{const real=window.fetch.bind(window);window.sends=0;window.big=0;delete window.fetch;window.fetch=undefined;window.Bridgit={async act(r){window.sends++;
    if(window.away)return{ok:false,status:502,body:{error:'upstream_failed',message:'Front door answered nothing'}};
    if(r.method!=='POST'||r.path!=='/v1/connections/send'||r.body.to!=='conn_1'||r.body.wait_reply!==true)return{ok:false,status:404,body:{error:'not_found'}};
    const t=await window.relay(JSON.stringify({...r.body.data,applet:'pkg',flow:'',phone:'P'}));window.big=Math.max(window.big,t.length);return{ok:true,status:200,body:{status:200,queued:false,reply:JSON.parse(t)}}}};
    window.relay=b=>new Promise((res,rej)=>{const x=new XMLHttpRequest();x.open('POST',${JSON.stringify(w.url)}+'v1/bridge');x.setRequestHeader('authorization','Bearer ${w.key}');x.onload=()=>res(x.responseText);x.onerror=rej;x.send(b)})}`;
  // The stand-in runs in the page, so the test server has to allow the card's origin; the phone needs none of this.
  const { default: http } = await import('node:http'); const real = new URL(w.url);
  const proxy = http.createServer((q, r) => { const h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }; if (q.method === 'OPTIONS') { r.writeHead(204, h); return r.end(); } q.pipe(http.request({ host: real.hostname, port: real.port, path: q.url, method: q.method, headers: q.headers }, a => { r.writeHead(a.statusCode, { ...a.headers, ...h }); a.pipe(r); })); });
  await new Promise(r => proxy.listen(0, '127.0.0.1', r)); t.after(() => { proxy.close(); proxy.closeAllConnections(); }); const via = `http://127.0.0.1:${proxy.address().port}/`;
  writeFileSync(file, readFileSync(file, 'utf8').replaceAll(w.url, via));
  const p = await open(t, 'file://' + file, { width: 360, height: 760, dark: true, before: phone.replaceAll(w.url, via) });
  await p.until('pictures', `[...document.querySelectorAll('.views img')].filter(i=>i.naturalWidth>0).length===2`); assert.match(await p.text(), /Waiting outside/); await p.shot('card-now');
  assert.ok(await p.run('return window.sends') <= 3); assert.ok(await p.fits());
  await p.click('Update now'); await sleep(1500); assert.ok(await p.run('return window.sends') <= 6);
  await p.click('Setup'); await p.until('setup', `!!document.getElementById('f-greeting.text')`); assert.equal(await p.run(`return document.querySelectorAll('input[type=password]').length`), 0); assert.match(await p.text(), /Set it on the monitor’s own page/);
  await p.set('f-greeting.text', 'Hello from the card'); await p.run(`document.getElementById('f-greeting.text').form.querySelector('button.main').click()`);
  await p.until('saved', `document.getElementById('f-greeting.text').form.querySelector('.msg').innerText==='Saved'`); assert.equal(w.m.cfg.settings.greeting.text, 'Hello from the card');
  assert.ok(await p.fits()); assert.deepEqual(await p.small(), []); assert.deepEqual(await p.unlabelled(), []); await p.shot('card-setup');
  await p.click('History'); await p.until('history', `document.querySelectorAll('#history li').length===3`); assert.ok(await p.fits()); assert.ok(await p.run('return window.big') <= 16384);
  await p.run('window.away=true'); await p.click('Now'); await p.until('away', `document.getElementById('line').innerText.includes('answered nothing')`); assert.match(await p.text(), /Porch/); assert.deepEqual(p.errors, []);
});
