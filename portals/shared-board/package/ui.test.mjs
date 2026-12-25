// The board page in a real browser: what a person sees while loading, typing, saving, playing and failing.
// Node built-ins only (DevTools protocol). Run: BOARD_CHROME=<chrome or chrome-headless-shell> node --test portals/shared-board/package/ui.test.mjs
// BOARD_SHOTS=<folder> also writes screenshots. Skipped without BOARD_CHROME.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { journal } from './test/journal.mjs';

const CHROME = process.env.BOARD_CHROME, wait = ms => new Promise(r => setTimeout(r, ms));
// one second of quiet sound, as a WAV file
const wav = (() => { const n = 8000, b = Buffer.alloc(44 + n, 128); b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40); return b; })();

test('the board page in a browser', { skip: !CHROME && 'set BOARD_CHROME to a Chrome binary' }, async t => {
  const j = journal(), who = { page: 'a@example.org' }, html = readFileSync(new URL('../web/index.html', import.meta.url)); let slow = 0;
  const server = createServer(async (q, s) => {
    if (!q.url.startsWith('/v1/records')) { s.writeHead(200, { 'content-type': 'text/html' }); return s.end(html); }
    const parts = []; for await (const c of q) parts.push(c);
    if (slow) await wait(slow);
    let r; try { r = await j.fetchAs(who.page)('http://x' + q.url, { method: q.method, headers: q.headers, body: parts.length ? Buffer.concat(parts) : undefined }); } catch { return s.destroy(); }
    s.writeHead(r.status, Object.fromEntries(r.headers)); s.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); const url = 'http://127.0.0.1:' + server.address().port + '/p/board';
  const dir = mkdtempSync(join(tmpdir(), 'board-ui-')), chrome = spawn(CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=0', '--user-data-dir=' + dir, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const port = await new Promise((ok, no) => { let e = ''; chrome.stderr.on('data', d => { e += d; const m = /ws:\/\/[^:]+:(\d+)/.exec(e); if (m) ok(m[1]); }); chrome.on('exit', () => no(new Error('Chrome stopped: ' + e))); });
    const tab = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'page'), ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
    let id = 0; const calls = new Map(), errors = [];
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) { calls.get(d.id)(d); calls.delete(d.id); } else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); };
    const cdp = (method, params = {}) => new Promise((ok, no) => { calls.set(++id, d => d.error ? no(new Error(d.error.message)) : ok(d.result)); ws.send(JSON.stringify({ id, method, params })); });
    const js = async expression => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(expression + ': ' + r.exceptionDetails.exception?.description); return r.result.value; };
    const until = async (expression, what = expression) => { for (let i = 0; i < 300; i++) { if (await js(`!!(${expression})`)) return; await wait(50); } throw new Error('Never happened: ' + what + '\n' + await js('document.body.innerText')); };
    const text = () => js('document.body.innerText'), click = s => js(`(() => { const e = document.querySelector(${JSON.stringify(s)}); if (!e || e.disabled) throw new Error('not there: ' + ${JSON.stringify(s)}); e.click(); })()`);
    const type = (s, v) => js(`(() => { const e = document.querySelector(${JSON.stringify(s)}); e.focus(); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const refresh = async () => { await until(`!document.querySelector('#refresh').disabled`); await click('#refresh'); await until(`!document.querySelector('#refresh').disabled`); };
    const shot = async name => { if (process.env.BOARD_SHOTS) writeFileSync(join(process.env.BOARD_SHOTS, name + '.png'), Buffer.from((await cdp('Page.captureScreenshot', { captureBeyondViewport: true })).data, 'base64')); };
    const width = (w, dark) => Promise.all([cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 860, deviceScaleFactor: 1, mobile: w < 500 }), cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })]);
    const file = (s, name, type, bytes) => js(`(() => { const i = document.querySelector(${JSON.stringify(s)}), d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob('${Buffer.from(bytes).toString('base64')}'), c => c.charCodeAt(0))], '${name}', { type: '${type}' })); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const go = async () => { await cdp('Page.navigate', { url }); await until(`document.querySelector('#status') && !/Loading/.test(document.querySelector('#status').textContent)`); };
    const other = { origin: crypto.randomUUID(), n: 0 }; // the same account on another device
    const push = (table, values) => j.fetchAs('a@example.org')(`/v1/records/${j.scopes[0].id}/changes`, { method: 'POST', body: JSON.stringify({ origin: other.origin, generation: 1, grant_rev: 1, changes: [{ op_id: crypto.randomUUID(), origin_seq: ++other.n, table, row_id: values.uid, op: 'insert', values }] }) });
    await cdp('Runtime.enable'); await cdp('Page.enable'); await width(390);

    await t.test('signed out, unreachable and no board each say so, and none claims an empty board', async () => {
      who.page = null; await go(); assert.match(await text(), /Sign in to see your board/); assert.equal(await js(`document.querySelector('#blocked a').getAttribute('href')`), '/login/?next=%2Fp%2Fboard');
      who.page = 'a@example.org'; j.offline = true; await go(); assert.match(await text(), /Couldn’t load the board/); assert.doesNotMatch(await text(), /No notes yet|Not saved/);
      j.offline = false; await click('#blocked button'); await until(`/no shared board yet/.test(document.body.innerText)`); assert.equal(await js(`document.querySelector('#status').textContent`), 'No board yet.'); await shot('start');
      await click('#blocked button'); await until(`/No notes yet/.test(document.body.innerText)`);
    });
    await t.test('adding: off while empty, busy while saving, one note for two taps, then a time', async () => {
      assert.equal(await js(`document.querySelector('#add').disabled`), true); await type('#new-title', 'Load-in'); await type('#new-body', 'Truck at 4pm');
      slow = 150; await click('#add'); await js(`document.querySelector('#new').requestSubmit()`); assert.equal(await js(`document.querySelector('#status').textContent + document.querySelector('#add').disabled`), 'Saving…true');
      await until(`/^Saved at /.test(document.querySelector('#status').textContent)`); slow = 0;
      assert.equal(await js(`document.querySelectorAll('.note').length`), 1); assert.doesNotMatch(await text(), /rev \d|T\d\d:/);
    });
    await t.test('typing survives refreshes and another device’s change; a clash keeps both texts and offers a choice', async () => {
      await click('[data-act=edit]'); await type('.e-body', 'My own words'); const uid = await js(`document.querySelector('.note').dataset.uid`);
      const cid = crypto.randomUUID(); await push('board_changes', { uid: cid, target: 'note', target_uid: uid, op: 'edit', title: 'Load-in', set: { body: 'Their words' }, base: '', rev: 1, created_at: new Date().toISOString() });
      await refresh(); assert.deepEqual(await js(`[document.querySelector('.e-body').value, document.activeElement.className]`), ['My own words', 'e-body']);
      await click('[data-act=save]'); await until(`/while you were editing/.test(document.body.innerText)`); assert.match(await text(), /Their words/); assert.equal(await js(`document.querySelector('.e-body').value`), 'My own words'); await shot('clash');
      await click('[data-act=mine]'); await until(`document.querySelector('.note .body')?.textContent === 'My own words'`);
    });
    await t.test('files: a wrong type is explained on the note, a player survives a refresh and closes', async () => {
      await file('.note input[type=file]', 'plan.png', 'image/png', [1, 2, 3]); await until(`/Only video and audio/.test(document.querySelector('.note').innerText)`); await refresh(); assert.match(await js(`document.querySelector('.note').innerText`), /Only video and audio/);
      await file('.note input[type=file]', 'cue.wav', 'audio/wav', wav); await until(`document.querySelector('[data-act=play]')`); assert.match(await js(`document.querySelector('.media').innerText`), /cue\.wav Audio, 8 KB/);
      await until(`/^(Saved|Up to date)/.test(document.querySelector('#status').textContent)`);
      await click('[data-act=play]'); await until(`document.querySelector('audio').readyState > 0`); await refresh(); assert.equal(await js(`!!document.querySelector('audio')`), true); await click('[data-act=close]'); assert.equal(await js(`!!document.querySelector('audio')`), false);
      Object.values(j.scopes[0].files)[0].bytes = new Uint8Array([1]); await click('[data-act=play]'); await until(`/Couldn’t play cue\\.wav/.test(document.body.innerText)`);
    });
    await t.test('removing asks first and can be undone', async () => {
      await click('[data-act=ask-remove]'); assert.match(await text(), /Remove this note for everyone\?/); assert.equal(await js('document.activeElement.textContent'), 'Keep'); await click('[data-act=cancel]'); assert.equal(await js(`document.querySelectorAll('.note').length`), 1);
      await click('[data-act=ask-remove]'); await click('[data-act=remove]'); await until(`!document.querySelector('.note')`); await until(`!document.querySelector('#notice').hidden`); await js(`document.querySelector('#notice button').click()`); await until(`document.querySelector('.note')`);
    });
    await t.test('offline: a change is shown as waiting, never as saved, and is sent later', async () => {
      await until(`!document.querySelector('#refresh').disabled`); j.offline = true; await type('#new-title', 'Doors'); await click('#add'); await until(`/waiting on this device/.test(document.querySelector('#status').textContent)`); assert.match(await text(), /Waiting to be sent/); await shot('waiting');
      j.offline = false; await refresh(); await until(`/^Up to date/.test(document.querySelector('#status').textContent)`); assert.doesNotMatch(await text(), /Waiting to be sent/);
    });
    await t.test('history shows every change and brings an earlier version back', async () => {
      await click('#tab-history'); assert.match(await text(), /a@example\.org added Load-in/); await shot('history');
      await js(`[...document.querySelectorAll('[data-act=version]')].pop().click()`); await click('#tab-board'); await until(`[...document.querySelectorAll('.body')].some(b => b.textContent === 'Truck at 4pm')`);
    });
    await t.test('setup: about, settings with their source, people, devices and flows with their last run', async () => {
      await until(`/^Saved|^Up to date/.test(document.querySelector('#status').textContent)`); await click('#tab-setup'); await until(`document.querySelector('#s-invite')`); const s = await text(); for (const w of ['What it does', 'Your access', 'Managing agent', 'You are here'.toLowerCase(), 'Save a change: done']) assert(s.includes(w), w);
      await type('#s-board_name', 'Kitchen'); await refresh(); assert.equal(await js(`document.querySelector('#s-board_name').value`), 'Kitchen', 'a refresh keeps an unsaved setting');
      await click('#s-save'); await until(`document.querySelector('h1').textContent === 'Kitchen'`); assert.match(await text(), /Set for the board/); await click('#d-save_change summary'); await shot('setup');
      await until(`!document.querySelector('#refresh').disabled`); await type('#s-refresh_s', '3'); await js(`document.querySelector('#s-form').noValidate = true; document.querySelector('#s-form').requestSubmit()`); await until(`/from 15 to 3600/.test(document.body.innerText)`);
    });
    await t.test('fits 320, 768 and 1280 pixels and large text, with 44-pixel controls, light and dark', async () => {
      for (const [w, dark] of [[320, false], [390, true], [768, false], [1280, true]]) {
        await width(w, dark); for (const x of ['board', 'history', 'setup']) {
          await click('#tab-' + x); await js(`document.documentElement.style.fontSize = '${w === 320 ? '32px' : ''}'`);
          assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true, x + ' overflows at ' + w);
          assert.deepEqual(await js(`[...document.querySelectorAll('button, .file, select, summary, input:not([type=file]):not([type=checkbox])')].filter(e => e.offsetParent && e.getBoundingClientRect().height < 43.5).map(e => e.outerHTML.slice(0, 80))`), []);
          if (w !== 320) await shot(x + '-' + w + (dark ? '-dark' : ''));
        }
      }
    });
    await t.test('a viewer sees no controls that change the board', async () => {
      j.scopes[0].members['v@example.org'] = { role: 'viewer', grant: 9 }; who.page = 'v@example.org'; await js('localStorage.clear()'); await go();
      assert.equal(await js(`document.querySelectorAll('.note').length`), 2); assert.equal(await js(`[...document.querySelectorAll('#board button, #board input')].filter(e => e.offsetParent && e.dataset.act !== 'play').length`), 0); assert.match(await text(), /You can view this board but not change it/);
    });
    assert.deepEqual(errors, []); ws.close();
  } finally { chrome.kill(); server.close(); server.closeAllConnections(); await wait(200); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});
