// The built card in headless Chromium, over the DevTools protocol, with a simulated phone behind window.Bridgit.
// Drives one whole check by real clicks, then checks every screen for page errors, sideways scrolling and small buttons.
// Run: CHROME=/path/to/chrome-headless-shell node portals/exercise-check/test/card.browser.mjs [folder for screenshots]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = process.env.CHROME, shots = process.argv[2];
if (!CHROME) { console.log('skip: set CHROME to a headless Chromium'); process.exit(0); }
const pkg = JSON.parse(readFileSync(new URL('../package/applet.json', import.meta.url), 'utf8'));
const walk = v => Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? ('$input' in v ? pkg.defaults[v.$input] : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))) : v;

// Runs in the page before the card. Time runs 8 times faster, so a 20 s set takes about 3 s.
function phone() {
  const now = performance.now.bind(performance), later = window.setTimeout.bind(window), SPEED = 8;
  performance.now = () => now() * SPEED; window.setTimeout = (f, ms, ...a) => later(f, (ms || 0) / SPEED, ...a);
  window.__errors = []; addEventListener('error', e => __errors.push(e.message)); addEventListener('unhandledrejection', e => __errors.push(String(e.reason)));
  const ago = h => new Date(Date.now() - h * 3600e3).toISOString();
  const db = window.__db = {
    settings: [{ id: 'r1', kind: 'routine', name: 'Morning squats', seconds: 20, active: true, goals: [{ move: 'squat', reps: 6, depth_deg: 120 }] }, { id: 'r2', kind: 'routine', name: 'Hold still', seconds: 30, active: false, goals: [{ move: 'plank', seconds: 20 }, { move: 'balance', seconds: 5 }] }],
    checks: [{ id: 'c1', state: 'done', verdict: 'self_reported', routine_name: 'Morning squats', finished_at: ago(50), started_at: ago(50), evidence: { source: 'self', why: 'Logged by you. The camera didn’t check it.', goals: [{ move: 'squat', want: 6, unit: 'reps', got: null, ok: false }] }, steps: [{ id: 'request', s: 'ok' }, { id: 'camera', s: 'fail', note: 'The camera is busy.' }] },
      { id: 'c2', state: 'failed', error: 'The phone stopped answering.', routine_name: 'Free workout', finished_at: ago(20), started_at: ago(20), steps: [{ id: 'track', s: 'fail' }] },
      { id: 'c3', state: 'requested', routine: 'r1', by: { type: 'agent' }, note: 'A quick set before lunch?', due_at: new Date(Date.now() + 7200e3).toISOString() }],
    workouts: [] };
  let n = 0, pose = null;
  const wave = (t, p) => (1 - Math.cos(2 * Math.PI * t / p)) / 2;
  function body(t) {
    const drop = t < 5000 ? 0 : 80 * wave(t, 2500), p = Array.from({ length: 99 }, (_, i) => i % 3 === 2 ? 0.95 : 0.5), put = (k, x, y) => { p[k * 3] = x / 480; p[k * 3 + 1] = y / 640; };
    put(0, 240, 110 + drop); put(11, 205, 160 + drop); put(12, 275, 160 + drop); put(13, 180, 220 + drop); put(14, 300, 220 + drop); put(15, 175, 280 + drop); put(16, 305, 280 + drop);
    put(19, 172, 292 + drop); put(20, 308, 292 + drop); put(23, 220, 320 + drop); put(24, 260, 320 + drop); put(25, 220 - drop * 0.75, 410 + drop / 2); put(26, 260 + drop * 0.75, 410 + drop / 2);
    put(27, 220, 500); put(28, 260, 500); put(29, 215, 510); put(30, 265, 510); put(31, 205, 515); put(32, 275, 515); return p;
  }
  const ok = b => ({ ok: true, status: 200, body: JSON.parse(JSON.stringify(b)) }), no = (status, error, message) => ({ ok: false, status, body: { error, message } });
  window.__calls = [];
  window.Bridgit = { async act(r) {
    __calls.push(r.method + ' ' + r.path); await new Promise(z => later(z, 5));
    const t = r.path.match(/^\/v1\/applet\/tables\/(\w+)\/rows(?:\/(\w+))?$/);
    if (t) {
      const rows = db[t[1]], row = rows.find(x => x.id === t[2]);
      if (r.method === 'GET') return ok({ items: rows, next: null });
      if (r.method === 'POST') { const x = { id: 'n' + ++n, at: Date.now(), by: { type: 'card' }, ...r.body.row }; rows.push(x); return ok(x); }
      if (!row) return no(404, 'row_not_found', 'No such row.');
      if (r.method === 'DELETE') { rows.splice(rows.indexOf(row), 1); return ok({ existed: true }); }
      return ok(Object.assign(row, r.body.set));
    }
    if (r.path === '/v1/camera/pose/start') { if (window.__refuse) return no(409, window.__refuse, 'Refused'); pose = { t0: performance.now(), end: null, max: r.body.seconds * 1000 }; return ok({ session_id: 'p' + ++n, camera: r.body.camera, mirror: true }); }
    if (r.path.endsWith('/stop')) { pose.end = performance.now(); return ok({}); }
    if (r.path.endsWith('/picture')) return no(404, 'not_found', 'Gone.');
    if (r.path.startsWith('/v1/camera/pose/')) { const last = (pose.end ?? performance.now()) - pose.t0, frames = []; for (let i = +r.query.since; i * 60 <= last && frames.length < r.query.limit; i++) frames.push({ i, t: i * 60, p: body(i * 60) }); return ok({ state: pose.end ? 'stopped' : 'running', width_px: 480, height_px: 640, elapsed_ms: last, frames, next: +r.query.since + frames.length, fps: 16.7 }); }
    if (r.path === '/v1/judgment') return ok({ cost_usd: 0.00002, answers: { difficulty: { choice: 'moderate', confidence: 0.82 }, focus: { choice: 'strength', confidence: 0.9 }, effort: { choice: 'strong', confidence: 0.7 }, consistency: { noul: 0.93 }, beginner_friendly: { noul: 0.6 } } });
    if (r.path === '/v1/applet/portal/record') return ok({ portal: 'on', row_id: 'w1' });
    if (r.path === '/v1/capabilities') return ok({ capabilities: { camera: { enabled: true, ready: true, agent_allowed: true } } });
    return ok({});
  } };
}
const html = pkg.assets['card.html'].text.replace(/\/\*RECIPE\*\/\{\}\/\*END RECIPE\*\//, () => JSON.stringify(walk(pkg.ui.card.data)).replace(/</g, '\\u003c'));
const dir = mkdtempSync(join(tmpdir(), 'exercise-check-')), file = join(dir, 'card.html');
writeFileSync(file, html.replace('<style>', () => `<script>(${phone})()</script><style>`));

// Chromium picks a free port and writes it in its own profile, so this never attaches to another browser.
const chrome = spawn(CHROME, ['--no-sandbox', '--headless', '--disable-gpu', '--no-first-run', '--disable-extensions', '--disable-background-networking', `--user-data-dir=${join(dir, 'profile')}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
let ws, id = 0; const waiting = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { waiting.set(++id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const ev = async expression => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
async function until(expression, what, ms = 60000) { const end = Date.now() + ms; while (Date.now() < end) { if (await ev(expression)) return; await sleep(150); } throw Error(`Timed out: ${what}. Page errors: ${JSON.stringify(await ev('__errors'))}`); }
const click = sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e||!e.offsetParent)throw Error('not visible: '+${JSON.stringify(sel)});e.click()})()`);
async function screen(name) {
  for (const width of [320, 412, 768]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: true }); await sleep(120);
    const r = await ev(`(()=>{const w=document.documentElement.clientWidth,seen=e=>e.offsetParent;return{over:document.documentElement.scrollWidth-w,small:[...document.querySelectorAll('button,select,input:not([type=range]):not([type=checkbox])')].filter(seen).filter(e=>e.getBoundingClientRect().height<43.5).map(e=>e.id||e.textContent),unnamed:[...document.querySelectorAll('button,select,input')].filter(seen).filter(e=>!(e.textContent.trim()||e.getAttribute('aria-label')||e.labels&&e.labels.length)).map(e=>e.id)}})()`);
    assert.ok(r.over <= 0, `${name} at ${width}px scrolls sideways by ${r.over}px`); assert.deepEqual(r.small, [], `${name} at ${width}px: small controls`); assert.deepEqual(r.unnamed, [], `${name}: controls without a name`);
    if (shots && width === 412) { const h = Math.min(4000, await ev('document.documentElement.scrollHeight')); const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: h, scale: 1 } }); writeFileSync(join(shots, name + '.png'), Buffer.from(s.data, 'base64')); }
  }
  console.log('  ✓', name);
}
try {
  let target; for (let i = 0; i < 400 && !target; i++) { try { const port = readFileSync(join(dir, 'profile', 'DevToolsActivePort'), 'utf8').split('\n')[0]; target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch {} if (!target) await sleep(200); }
  assert.ok(target, 'Chromium started'); ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
  ws.onmessage = m => { const d = JSON.parse(m.data), p = waiting.get(d.id); if (p) { waiting.delete(d.id); d.error ? p.rej(Error(d.error.message)) : p.res(d.result); } };
  await send('Page.enable'); await send('Runtime.enable'); await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 900, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: 'file://' + file });
  await until(`window.loaded==='ready'&&document.querySelector('#ask').textContent.includes('lunch')`, 'the request shows'); await screen('check');
  await click('#start'); await until(`phase==='go'&&lastAn&&lastAn.segs.some(s=>s.reps>1)`, 'reps are counted live'); await screen('live');
  await until(`phase==='done'&&run.log.some(l=>l.id==='share'&&l.s==='ok')`, 'the check finishes');
  assert.equal(await ev(`__db.checks.find(c=>c.id==='c3').verdict`), 'verified'); assert.match(await ev(`document.querySelector('#verdict').innerText`), /Verified[\s\S]*Squats: \d+ of 6 reps/); await screen('result');
  await click('#verdict [data-see]'); assert.match(await ev(`document.querySelector('#rmove').textContent`), /Squats/);
  await click('[data-t=history]'); await until(`document.querySelectorAll('#hist details[data-h]').length===3`, 'history lists the checks'); await ev(`document.querySelector('#hist details').open=true`); await screen('history');
  await click('[data-t=config]'); await ev(`document.querySelectorAll('#config details').forEach((d,i)=>{d.open=i<2})`); await screen('setup'); assert.match(await ev(`document.querySelector('#devices').innerText`), /Camera ready/);
  await click('[data-on=r2]'); await until(`__db.settings.find(s=>s.id==='r2').active===true&&__db.settings.find(s=>s.id==='r1').active===false`, 'one default routine');
  await click('[data-rdel=r1]'); assert.equal(await ev(`__db.settings.some(s=>s.id==='r1')`), true, 'the first tap only asks'); await click('[data-rdel=r1]'); await until(`!__db.settings.some(s=>s.id==='r1')`, 'the second tap deletes');
  await click('[data-t=setup]'); await click('#again'); await ev(`window.__refuse='viewfinder_required'`); await click('#start'); await until(`document.querySelector('#self').offsetParent`, 'a refused camera offers a self-log'); await screen('refused');
  assert.deepEqual(await ev('__errors'), [], 'no page errors'); console.log('card.browser: all screens passed');
} finally { chrome.kill('SIGKILL'); await sleep(300); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
