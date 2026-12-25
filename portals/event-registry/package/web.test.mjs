// The page and the phone card in headless Chromium, over the DevTools protocol, with a stand-in for the account
// service that enforces revisions. Run: CHROME=<headless chromium> node --test portals/event-registry/package/web.test.mjs
// SHOTS=<folder> also saves screenshots. Skips without CHROME.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = process.env.CHROME, SHOTS = process.env.SHOTS;
const file = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const A = 'bgi_' + 'a'.repeat(24), B = 'bgi_' + 'b'.repeat(24), now = Date.now();
const fresh = () => ({ installed: true, writable: true, history: true, puts: 0, rows: { registry_changes: {}, registry_checks: {}, registry_settings: {} }, config: { revision: 7,
  types: { 'door.opened@1': { fields: { room: 'string' }, example: { room: 'hall' } }, 'music.on@1': { fields: { loud: 'boolean' }, example: { loud: true } } }, groups: { 'evening@1': { types: ['door.opened@1', 'music.on@1'] } },
  endpoints: { hall: { device: A, publish: ['door.opened@1'], receive: [] }, den: { device: B, publish: [], receive: ['door.opened@1', 'music.on@1'] }, 'den-door': { device: B, publish: ['door.opened@1'], receive: [] } },
  subscriptions: { greet: { receiver: 'den', types: ['door.opened@1'], groups: [], mode: 'immediate', resolved: ['door.opened@1'] } } } });
let s = fresh();
const server = createServer(async (q, r) => {
  let body = ''; for await (const c of q) body += c; body = body ? JSON.parse(body) : null;
  const u = new URL(q.url, 'http://x'), p = u.pathname, send = (v, code = 200) => { r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(v)); };
  // The page's own policy on bridgit.cc: no inline scripts.
  const html = (t, csp) => { r.writeHead(200, { 'content-type': 'text/html', ...(csp ? { 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'" } : {}) }); r.end(t); };
  if (p === '/event-registry/') return html(file('../web/index.html'), true);
  if (p === '/event-registry/app.js') { r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end(file('../web/app.js')); }
  if (p === '/card') return html(file('card.html'));
  if (p === '/api/account/applets') { if (q.method === 'POST') s.installed = true; if (q.method === 'DELETE') s.installed = false; return send({ applets: s.installed ? [{ applet: 'pkg.event-registry' }] : [] }); }
  if (q.headers.authorization !== 'Bearer good') return send({ error: 'signed_out' }, 401);
  if (p.endsWith('/v1/watch/phones')) return send({ phones: [{ phone: A, name: 'Hall phone', device_type: 'phone', last_push_at: now - 9e5 }, { phone: B, name: 'Den tablet <b>x</b>', device_type: 'tablet', last_push_at: now }] });
  if (p.endsWith('/v1/orchestration/history')) return s.history ? send({ history: [{ at: now - 5000, action: 'stored', subject: 'e1', type: 'door.opened@1', origin: JSON.stringify({ endpoint: 'hall', device: A }), expires: now + 1e6 }, { at: now - 9000, action: 'published', subject: 'e1', type: 'door.opened@1', origin: JSON.stringify({ endpoint: 'hall', device: A }), expires: now + 1e6 }, { at: now - 9e6, action: 'PUT', subject: 'subscriptions/greet' }] }) : send({ error: 'down' }, 503);
  const item = p.match(/\/v1\/orchestration(?:\/(\w+)\/(.+))?$/);
  if (item && !item[1]) return send(s.config);
  if (item) {
    if (!s.writable) return send({ error: 'Not found.' }, 404);
    s.puts++; if (body.revision !== s.config.revision) return send({ error: 'stale_revision' }, 409);
    if (q.method === 'PUT') s.config[item[1]][item[2]] = { ...body.value, ...(item[1] === 'subscriptions' ? { resolved: body.value.types } : {}) }; else delete s.config[item[1]][item[2]];
    s.config.revision++; return send({ revision: s.config.revision });
  }
  const m = p.match(/\/v1\/watch\/shared\/(rows|row)$/); if (!m) return send({ error: 'not_found' }, 404);
  const table = s.rows[u.searchParams.get('table') || body.table];
  if (q.method === 'POST') { table[body.uid] ||= { uid: body.uid, values: body.values, revision: 1, created_by: 'web:owner@example.org' }; return send({ row: table[body.uid] }, 201); }
  if (q.method === 'PATCH') { const x = table[body.uid]; if (body.if_revision && body.if_revision !== x.revision) return send({ error: 'revision_conflict' }, 409); Object.assign(x.values, body.set); x.revision++; return send({ row: x }); }
  return m[1] === 'row' ? send({ row: table[u.searchParams.get('uid')] }) : send({ items: Object.values(table), next: null });
});

test('Event Registry in a browser', { skip: !CHROME && 'set CHROME to a headless Chromium', timeout: 300000 }, async t => {
  await new Promise(r => server.listen(0, '127.0.0.1', r)); const site = 'http://127.0.0.1:' + server.address().port;
  const profile = mkdtempSync(join(tmpdir(), 'er-chrome-')), proc = spawn(CHROME, ['--no-sandbox', '--headless', '--disable-gpu', '--disable-dev-shm-usage', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(async () => { proc.kill(); server.closeAllConnections(); server.close(); await sleep(300); rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); });
  const port = await new Promise((ok, no) => { let e = ''; proc.stderr.on('data', d => { e += d; const m = /127\.0\.0\.1:(\d+)/.exec(e); if (m) ok(m[1]); }); proc.on('exit', () => no(new Error('Chromium ended: ' + e.slice(-400)))); });
  const ws = new WebSocket((await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page').webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
  let id = 0; const wait = new Map(), errors = [];
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); if (d.method === 'Log.entryAdded' && /Content Security|Refused/.test(d.params.entry.text)) errors.push(d.params.entry.text); wait.get(d.id)?.(d); wait.delete(d.id); };
  const cdp = (method, params = {}) => new Promise((ok, no) => { const i = ++id; wait.set(i, d => d.error ? no(new Error(d.error.message)) : ok(d.result)); ws.send(JSON.stringify({ id: i, method, params })); });
  const js = async e => { const r = await cdp('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
  const until = async (e, what = e) => { for (let i = 0; i < 300; i++) { if (await js(`(()=>{try{return !!(${e})}catch{return false}})()`)) return; await sleep(50); } throw new Error('Never happened: ' + what + '\n' + await js('(document.querySelector("dialog[open]")||document.body).innerText.slice(0,900)')); };
  const has = text => until(`document.body.innerText.includes(${JSON.stringify(text)})`, text), click = sel => js(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const size = (width, dark, height = 900) => Promise.all([cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 }), cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })]);
  const shot = async name => { if (SHOTS) writeFileSync(join(SHOTS, name + '.png'), Buffer.from((await cdp('Page.captureScreenshot', { captureBeyondViewport: true })).data, 'base64')); };
  const view = async v => { await click('#tab-' + v); await until(`document.querySelector('#tab-${v}').getAttribute('aria-current')`); };
  let boot; const open = async (path, head) => { if (boot) await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: boot }); boot = (await cdp('Page.addScriptToEvaluateOnNewDocument', { source: head })).identifier; await cdp('Page.navigate', { url: site + path }); };
  const start = (token = 'good') => open('/event-registry/', `localStorage.setItem('bridgit-watch-session','${token}');window.EVENT_REGISTRY={registry:'/api/watch',shared:'/shared',installs:'/api/account/applets'};`);
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Log.enable'); await size(1280);

  await start(); await has('Revision 7'); await has('den accepts music.on@1, but has no subscription'); await shot('overview-wide');
  assert.equal(await js("document.querySelectorAll('#view b x, #view b b').length"), 0);

  // A suggested fix: exact effect, then apply, read back, and history.
  await click('[data-do=fix]'); await has('Apply'); assert.equal(s.puts, 0); await click('#dialog [data-do=close]');
  // A form, with a mistake first.
  await view('registry'); await click('#add-types'); await js("document.querySelector('[name=id]').value='Lamp'"); await click('#form .main'); await has('like door.opened@1');
  await js("document.querySelector('[name=id]').value='lamp.on@1';document.querySelector('[name=fields]').value='level = number';document.querySelector('[name=example]').value='level = 3'"); await click('#form .main'); await has('No change to who hears what'); await shot('review-wide');
  await js("(()=>{const b=document.querySelector('#apply-');b.click();b.click()})()"); await has('Applied. Revision 8'); assert.equal(s.puts, 1); assert.deepEqual(s.config.types['lamp.on@1'], { fields: { level: 'number' }, example: { level: 3 } });
  // The registry moves while a removal is on screen: nothing is sent, and the new effect is shown.
  await js("document.getElementById('remove-endpoints|hall').click()"); await has('hall → den · door.opened@1'); s.config.subscriptions.also = { receiver: 'den', publisher: 'hall', types: ['door.opened@1'], groups: [], mode: 'immediate', resolved: ['door.opened@1'] }; s.config.revision++;
  await click('#apply-'); await has('Look at it again'); await has('Also removes subscriptions/also'); assert.equal(s.puts, 1); assert.ok(s.config.endpoints.hall); await click('#dialog [data-do=close]');
  // A site that cannot write says so and keeps the change waiting.
  s.writable = false; await view('overview'); await click('[data-do=review]'); await click('#apply-'); await has('Your agent can apply this change'); assert.deepEqual(Object.values(s.rows.registry_changes).map(r => r.values.state).sort(), ['applied', 'waiting']); s.writable = true; await click('#dialog [data-do=close]');

  // Sorting is by value, with its state announced. Text from the account is never markup.
  await view('devices'); await has('Den tablet <b>x</b>'); await js("(()=>{const b=document.getElementById('sort-Linked devices|0');b.focus();b.click()})()"); assert.equal(await js("document.querySelector('[aria-label=\"Linked devices\"] tbody td b').innerText"), 'Den tablet <b>x</b>');
  assert.equal(await js("document.querySelector('[aria-label=\"Linked devices\"] th').getAttribute('aria-sort')"), 'ascending'); assert.equal(await js("document.activeElement.id"), 'sort-Linked devices|0', 'focus stays'); assert.ok(await js("document.querySelectorAll('#map path').length") >= 1); await shot('devices-wide');
  await view('activity'); await has('door.opened@1'); await has('Received'); await shot('activity-wide');
  s.history = false; await click('[data-do=refresh]'); await has('Recent activity could not be loaded'); await view('registry'); await has('Subscriptions ('); s.history = true;
  await view('setup'); await js("document.querySelector('#flow-check').open=true;document.querySelector('#set-activity_rows').value=25"); await has('Read the registry'); await click('#settings .main'); await has('Settings saved'); assert.equal(Object.values(s.rows.registry_settings)[0].values.value, '25'); await shot('setup-wide');

  // Narrow, dark, and 200% text: no sideways scroll outside tables, and touch targets are big enough.
  for (const [w, dark] of [[320, true], [768, false]]) { await size(w, dark, 740);
    for (const v of ['overview', 'registry', 'activity', 'devices', 'setup']) { await view(v); await sleep(60);
      assert.ok(await js('document.documentElement.scrollWidth') <= w, v + ' scrolls sideways at ' + w); assert.deepEqual(await js("[...document.querySelectorAll('button,select,input:not([type=checkbox])')].filter(b=>b.offsetParent&&b.getBoundingClientRect().height<43.5&&!b.closest('th')).map(b=>b.id)"), [], v + ' has small targets'); await shot(v + '-' + w); } }
  await size(640); await js("document.documentElement.style.fontSize='200%'"); for (const v of ['overview', 'registry', 'activity', 'devices', 'setup']) { await view(v); assert.ok(await js('document.documentElement.scrollWidth') <= 640, v + ' at 200% text'); }

  // Removing the applet leaves the registry alone; an ended session leaves nothing on screen.
  await size(1280); s = fresh(); s.installed = false; await start(); await has('Add to my applets'); await click('[data-do=install]'); await has('Revision 7'); assert.equal(s.puts, 0);
  await start('bad'); await has('Sign in to see your event registry'); assert.equal(await js("document.querySelector('#view').innerText"), '');

  // The phone card.
  await size(390, false, 800);
  const row = { uid: 'u1', op: 'put', kind: 'types', item: 'x@1', state: 'waiting', reason: '<img src=x onerror=alert(1)>', by: 'device:a', revision: 1, proposed_at: new Date(now).toISOString() };
  await open('/card', `window.calls=[];const row=${JSON.stringify(row).replace(/</g, '\\u003c')};window.Bridgit={act:async q=>{calls.push(q);if(q.path==='/v1/orchestration')return{ok:true,body:{enabled:true,fresh:true,revision:7}};if(q.method==='PATCH'){row.state=q.body.set.state;return{ok:true,body:{row}}}return{ok:true,body:{items:q.path.includes('changes')?[row]:q.path.includes('checks')?[{uid:'c',state:'attention',problems:1,types:2,endpoints:3,subscriptions:1,revision_seen:7,checked_at:'${new Date(now).toISOString()}'}]:[]}}}};`);
  await has('This device sends and receives events'); await has('Needs attention'); await has('<img src=x'); await js("document.querySelector('details').open=true"); await shot('card'); await click('[data-uid]'); await has('None.');
  assert.equal(await js("calls.find(c=>c.method==='PATCH').body.set.state"), 'declined'); assert.ok(await js('document.documentElement.scrollWidth') <= 390);
  assert.deepEqual(errors, []);
});
