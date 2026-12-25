// The portal in a real browser: the house page and the phone card, built from the same source, against the running
// monitor. Needs Playwright: PLAYWRIGHT=<folder with node_modules/playwright> [CHROMIUM=<browser program>] node --test
// service/test/portal.test.mjs. Skipped without it. SHOTS=<folder> saves screenshots.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { demo } from './demo.mjs';

let chromium; try { ({ chromium } = createRequire(join(process.env.PLAYWRIGHT ?? import.meta.dirname, 'x.js'))('playwright')); } catch { /* skipped below */ }
const skip = chromium ? false : 'Playwright is not here';
let b; // one browser for all tests: starting it is the slow part on a busy machine
before(async () => { if (chromium) b = await chromium.launch({ executablePath: process.env.CHROMIUM, timeout: 240_000, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] }); }, { timeout: 250_000 });
after(() => b?.close());
async function open(browser, d, { host = 'web', key = d.key, width = 390, dark = false } = {}) {
  const c = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: dark ? 'dark' : 'light' }), p = await c.newPage(), errors = []; p.setDefaultTimeout(60_000);
  p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  if (host === 'web') { await p.goto(d.url); await p.fill('[name=key]', key); await p.click('#key-form button'); }
  else {
    // A stand-in for the phone: Bridgit.act sends the card's request over the approved connection.
    await p.exposeFunction('toHouse', async data => (await fetch(d.url + 'v1/bridge', { method: 'POST', headers: { authorization: 'Bearer ' + key }, body: JSON.stringify(data) })).json());
    await p.addInitScript(() => { window.Bridgit = { act: async r => r.path === '/v1/connections/send' && r.body.wait_reply ? { ok: true, status: 200, body: { status: 'sent', reply: await window.toHouse(r.body.data) } } : { ok: false, error: 'not_available' } }; });
    const html = readFileSync(new URL('../../package/card.html', import.meta.url), 'utf8').replace('/*RECIPE*/{}/*END RECIPE*/', '/*RECIPE*/{"connection":"kitchen"}/*END RECIPE*/');
    await p.route('http://card.test/', r => r.fulfill({ contentType: 'text/html', body: html })); await p.goto('http://card.test/');
  }
  const shot = async (name, full = true) => { const over = await p.evaluate(() => Math.max(document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll('main .card, main .view')].map(e => Math.ceil(e.getBoundingClientRect().right - innerWidth + 15)))); assert.ok(over <= 0, `${name}: ${over}px too wide`); if (process.env.SHOTS) await p.screenshot({ path: join(process.env.SHOTS, name + '.png'), fullPage: full }); };
  return { p, errors, shot };
}
test('from no camera to a rated kitchen, on the house page', { skip, timeout: 280_000 }, async t => {
  const d = await demo({ camera: false }); t.after(() => d.close());
  const { p, errors, shot } = await open(b, d); await p.getByText('Found a Tapo C210').waitFor(); assert.equal(await p.textContent('#state'), 'Waiting for the camera'); await shot('01-no-camera');
  await p.click('text=Add this camera'); await p.waitForSelector('#camera-form'); assert.equal(await p.inputValue('[name=host]'), '127.0.0.1'); await p.waitForSelector('.how .pill'); await shot('02-setup-no-camera');
  await p.route('**/v1/camera', async r => { if (r.request().method() !== 'PUT') return r.continue(); await r.continue({ postData: JSON.stringify({ ...r.request().postDataJSON(), port: d.cameraArgs.port, onvif_port: d.cameraArgs.onvif_port }) }); }); // the stand-in can't use Tapo's own ports
  await p.fill('[name=username]', d.cameraArgs.username); await p.fill('[name=password]', 'wrong'); await p.click('#camera-form button.main'); await p.getByText('refused the user name or password').waitFor(); assert.ok(await p.locator('.bad [name=password]').count(), 'the password field is marked'); await shot('03-wrong-password', false);
  await p.fill('[name=password]', d.cameraArgs.password); await p.click('#camera-form button.main'); await p.waitForSelector('.verdict.v-dirty'); await p.waitForSelector('.view img'); assert.equal(await p.textContent('.verdict b'), 'Needs cleaning'); assert.equal(await p.textContent('#state'), 'Watching'); await shot('04-first-verdict');
  assert.deepEqual(errors, []);
});
for (const host of ['web', 'card']) test(`now, history and setup, on the ${host === 'web' ? 'house page' : 'phone card'}`, { skip, timeout: 280_000 }, async t => {
  const d = await demo(); t.after(() => d.close());
  {
    const { p, errors, shot } = await open(b, d, { host }); await p.waitForSelector('.verdict.v-dirty'); await p.waitForSelector('.view img'); assert.equal(await p.locator('.week button').count(), 7); await shot(host + '-now');
    await p.locator('.week button').nth(6).focus(); assert.ok(await p.locator('.week .tip').nth(6).isVisible(), 'numbers by keyboard too');
    await p.click('#t-history'); await p.waitForSelector('.checks button'); await p.click('text=Not clean'); await p.waitForFunction(() => ![...document.querySelectorAll('.checks b')].some(x => x.textContent === 'Clean')); if (host === 'web') await p.waitForSelector('.thumb[src]'); await shot(host + '-history', false);
    const before = d.m.db.listChecks({ verdicts: ['messy', 'dirty'], limit: 200 }).items.length; await p.locator('.checks button').first().click(); await p.waitForSelector('#big img'); await shot(host + '-detail', false);
    await p.click('text=Delete this check'); await p.click('text=Tap again to confirm'); await p.waitForFunction(() => !document.querySelector('dialog').open); assert.equal(d.m.db.listChecks({ verdicts: ['messy', 'dirty'], limit: 200 }).items.length, before - 1);
    await p.click('#t-setup'); await p.waitForSelector('.how .pill'); await p.click('#setup label:has([data-set="checks.floor"])'); await p.getByText('Saved').first().waitFor(); assert.equal(d.m.cfg.settings.checks.floor, false); await p.selectOption('[data-set="schedule.every_min"]', '30'); await p.waitForFunction(() => document.querySelector('#message.ok')); await new Promise(r => setTimeout(r, 300)); assert.equal(d.m.cfg.settings.schedule.every_min, 30); await shot(host + '-setup');
    assert.equal(await p.locator('input[type=password]').count() > 0, host === 'web', 'no password field on the phone'); assert.deepEqual(errors, []);
  }
});
test('dark, wide, read-only and unplugged', { skip, timeout: 280_000 }, async t => {
  const d = await demo(); t.after(() => d.close());
  const dark = await open(b, d, { dark: true, width: 1100 }); await dark.p.waitForSelector('.view img'); await dark.shot('dark-now');
  const v = await open(b, d, { key: d.viewKey, width: 320 }); await v.p.waitForSelector('.verdict.v-dirty'); assert.equal(await v.p.locator('text=Check now').count(), 0); await v.p.click('#t-setup'); await v.p.getByText('can look but not change').waitFor(); assert.equal(await v.p.locator('#setup input:not([disabled]), #setup select:not([disabled])').count(), 0); await v.shot('view-only-setup', false); await v.p.click('#t-now');
  d.m.io.frame = async () => { throw Object.assign(new Error('Nothing answers at 192.168.1.85. Check that the camera is on and on the house Wi-Fi.'), { code: 'address' }); }; await new Promise(r => setTimeout(r, 3500)); await d.m.frame(0).catch(() => {}); await dark.p.getByText('isn’t answering').first().waitFor(); assert.equal(await dark.p.textContent('#state'), 'Needs attention'); await dark.shot('dark-offline', false); assert.deepEqual([...dark.errors, ...v.errors], []);
});
