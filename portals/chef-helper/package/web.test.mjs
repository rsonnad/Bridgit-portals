// The built page in a real browser, on the cooking phone (through the app's message channel) and on another device
// (through the signed-in portal), with the package's flows running on the reference phone behind it.
// Run: PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs CHROME_EXECUTABLE=/path/to/chrome node --test portals/chef-helper/package/web.test.mjs
// Skips without PLAYWRIGHT_MODULE. SHOTS=<folder> also saves screenshots.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { Phone } from './reference/phone.mjs'

const module = process.env.PLAYWRIGHT_MODULE
const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url)))
const T = 1_800_000_000_000 // one clock for the page and the phone, moved only by the test
const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8')
const answers = {
  scan: { items: [{ label: 'Chickpeas', category: 'Cupboard', note: 'tinned' }, { label: 'Smoked paprika', category: 'Spices', note: '' }, { label: 'Greek yoghurt', category: 'Fridge', note: 'open' }] },
  observe: { cooking: true, action: 'Onions softening in a pan', tip: 'Stir in a spoon of smoked paprika now, before the liquid.' }
}

test('Chef’s Helper page', { skip: !module && 'set PLAYWRIGHT_MODULE', timeout: 600000 }, async t => {
  const { chromium } = await import(module.startsWith('/') ? pathToFileURL(module).href : module)
  const browser = await chromium.launch({ headless: true, args: ['--disable-gpu'], timeout: 120000, executablePath: process.env.CHROME_EXECUTABLE || undefined })
  t.after(() => browser.close())

  async function open({ width = 390, scheme = 'light', phone, remote, url = 'https://bridgit.cc/chef' }) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme: scheme, reducedMotion: 'reduce' }), errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.route('**/*', route => {
      const u = new URL(route.request().url())
      if (u.pathname.startsWith('/api/watch/')) return remote ? remote(route, u) : route.fulfill({ status: 401, json: { message: 'Sign in to see your kitchen.' } })
      return route.fulfill({ contentType: 'text/html', body: html })
    })
    await page.addInitScript(t => { window.testNow = t; Date.now = () => window.testNow }, T)
    if (phone) {
      await page.exposeFunction('askPhone', async (method, args) => { asked++; try { return { ok: true, ...(await phone.bridge(method, args)) } } catch (e) { return { ok: false, message: e.message } } })
      await page.addInitScript(() => {
        window.BridgitApp = { postMessage(m) { const r = JSON.parse(m); window.askPhone(r.method, r.args).then(a => this.onmessage({ data: JSON.stringify({ id: r.id, ...a }) })) } }
      })
    }
    await page.goto(url)
    return { page, errors, tab: name => page.getByRole('tab', { name }).click() }
  }
  let asked = 0
  const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) }
  const says = (page, text) => page.waitForFunction(x => document.getElementById('message').textContent.includes(x), text)
  const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
  const live = page => page.locator('#live').getAttribute('data-state')

  await t.test('on the cooking phone: set up, read photos, cook, mute, stop, look back', async () => {
    const phone = new Phone(pkg, { now: T, analyse: async mode => answers[mode] })
    phone.add('photos', { photo: 'kept:a1', status: 'new', area: 'Fridge' })
    const { page, errors, tab } = await open({ phone })
    await page.waitForFunction(() => document.getElementById('where').textContent.includes('cooking phone'))
    assert.equal(await live(page), 'ready')
    await shot(page, 'cook-ready')

    await tab('Setup')
    await page.getByLabel('More protein').check()
    await page.locator('#other').fill('less salt')
    await page.getByRole('button', { name: 'Save goals' }).click()
    await says(page, 'Saved.')
    await page.getByLabel('Front').check()
    await page.waitForFunction(() => document.querySelector('#camera input[value=front]').checked && !document.querySelector('#camera input').disabled)
    assert.deepEqual([phone.settings().goals, phone.settings().camera], ['more protein; less salt', 'front'])
    assert.equal(await page.locator('#checklist li').count(), 6)
    await shot(page, 'setup')

    await tab('Kitchen')
    await page.getByRole('button', { name: 'Spices' }).click()
    await says(page, 'Opening the camera.')
    assert.deepEqual(phone.pressed, ['spices'])
    await page.getByRole('button', { name: 'Read 1 photo' }).click()
    await page.getByText('Smoked paprika').waitFor()
    await page.getByRole('button', { name: /Chickpeas/ }).click()
    await page.locator('#edit-label').fill('Butter beans')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByText('Butter beans').waitFor()
    await shot(page, 'kitchen')

    await tab('Cook')
    await page.getByRole('button', { name: 'Start watching' }).click()
    await says(page, 'Watching.')
    assert.equal(await live(page), 'starting')
    await phone.pass(10)
    await page.evaluate(t => { window.testNow = t }, phone.now)
    await page.waitForFunction(() => document.getElementById('live').dataset.state === 'cooking')
    assert.match(await page.locator('#state').innerText(), /Onions softening/)
    assert.match(await page.locator('#tip').innerText(), /smoked paprika/)
    assert.equal(await page.locator('#preview').isVisible(), true)
    assert.equal(await page.locator('.stages li.ok').count(), 5)
    assert.equal(await page.locator('.node').count(), 5, 'the whole topology is on the page')
    assert.match(await page.locator('.node.root').innerText(), /Camera: front\s+Working/)
    // Every button in the live panel is readable: its text differs clearly from its own background.
    const contrast = await page.locator('#live button:visible').evaluateAll(list => list.map(b => {
      const lum = c => c.match(/[\d.]+/g).slice(0, 3).map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0)
      const s = getComputedStyle(b), [a, z] = [lum(s.color), lum(s.backgroundColor)].sort((x, y) => y - x)
      return (a + 0.05) / (z + 0.05)
    }))
    assert.ok(contrast.every(c => c >= 4.5), 'button contrast ' + contrast)
    await page.locator('#flow-watch summary').click()
    assert.match(await page.locator('#flow-watch').innerText(), /If a check fails/)
    assert.ok(await fits(page))
    await shot(page, 'cook-live')
    const before = asked
    while (asked < before + 8) await page.waitForTimeout(100) // two refreshes
    assert.equal(await page.locator('#flow-watch').getAttribute('open'), '', 'a refresh keeps the opened flow open')

    await page.getByRole('button', { name: 'Mute tips' }).click()
    await page.getByRole('button', { name: 'Unmute tips' }).waitFor()
    // Stop and Mute at once: the session must end up stopped.
    await page.evaluate(() => { document.getElementById('mute').click(); document.getElementById('stop').click() })
    await page.getByRole('button', { name: 'Start watching' }).waitFor()
    assert.equal(phone.settings().watching, false)
    assert.equal(await page.locator('#preview').isVisible(), false)
    await tab('History')
    assert.match(await page.locator('#sessions').innerText(), /Session ended: stopped\. 1 check, cooking seen in 1/)
    await shot(page, 'history')
    assert.deepEqual(errors, [])
    await page.close()
  })

  await t.test('a paused applet can’t start, and the page says why', async () => {
    const phone = new Phone(pkg, { now: T })
    phone.paused = true
    const { page, errors } = await open({ phone, scheme: 'dark' })
    await page.waitForFunction(() => document.getElementById('live').dataset.state === 'blocked')
    assert.match(await page.locator('#state').innerText(), /The applet is paused/)
    assert.equal(await page.locator('#start').isDisabled(), true)
    await shot(page, 'cook-blocked-dark')
    assert.deepEqual(errors, [])
    await page.close()
  })

  await t.test('from another device: see the session, queue a stop, never start; a viewer changes nothing', async () => {
    const phone = new Phone(pkg, { now: T, analyse: async mode => answers[mode] }), queued = []
    const row = phone.add('activity', { kind: 'settings', goals: 'vegan', watching: false, muted: false, started_at: 0, camera: 'rear' })
    phone.update('activity', row.id, { watching: true, started_at: row.at })
    phone.add('photos', { photo: 'kept:a1', status: 'new', area: 'Fridge' })
    await phone.run('watch')
    let role = 'owner'
    const remote = (route, u) => {
      const p = u.pathname.replace('/api/watch/v1/watch/', '')
      if (p === 'applets') return route.fulfill({ json: { applets: [{ phone: 'p1', applet: 'pkg.chef-helper' }] } })
      if (p === 'applet') return route.fulfill({ json: { role, name: 'Kitchen phone', connected: true, last_connected_at: T, paused: false, batch: null, service_budget: { limits: [{ usd: 1, used_usd: 0.1 }] } } })
      if (p === 'applet/rows') return route.fulfill({ json: { rows: phone.tables[u.searchParams.get('table')] } })
      if (p === 'applet/rows/command') { queued.push(route.request().postDataJSON()); return route.fulfill({ json: { queued: true, id: queued.length } }) }
      return route.fulfill({ status: 404, json: {} })
    }
    const { page, errors, tab } = await open({ remote, width: 1024 })
    await page.waitForFunction(() => document.getElementById('live').dataset.state === 'cooking')
    assert.equal(await page.locator('#where').innerText(), 'Kitchen phone is connected.')
    assert.match(await page.locator('.map').innerText(), /You are here/)
    assert.match(await page.locator('.node.root').innerText(), /Camera: rear\s+Working/)
    await shot(page, 'cook-other-device')
    await page.getByRole('button', { name: 'Stop' }).click()
    await says(page, 'Stop sent.')
    assert.deepEqual(queued[0], { phone: 'p1', applet: 'pkg.chef-helper', type: 'update', table: 'activity', row: row.id, set: { watching: false } })
    await tab('Kitchen')
    assert.equal(await page.getByRole('button', { name: 'Fridge' }).isDisabled(), true)
    await page.getByRole('button', { name: 'Read 1 photo' }).click()
    await says(page, 'Asked the phone to read 1 photo.')
    assert.deepEqual(queued[1].set, { status: 'queued' })
    assert.ok(await fits(page))
    phone.update('activity', row.id, { watching: false })
    await page.reload()
    await page.waitForFunction(() => document.getElementById('live').dataset.state === 'ready')
    assert.equal(await page.locator('#start').isDisabled(), true)
    role = 'viewer'
    await page.reload()
    await page.waitForFunction(() => document.getElementById('where').textContent.includes('not change'))
    assert.equal(await page.locator('#mute').isDisabled(), true)
    await tab('Setup')
    assert.equal(await page.locator('#save-goals').isDisabled(), true)
    assert.deepEqual(errors, [])
    await page.close()
  })

  await t.test('signed out: one clear line, no empty controls', async () => {
    const { page } = await open({})
    await says(page, 'Sign in to see your kitchen.')
    assert.equal(await page.locator('main').isVisible(), false)
    await page.close()
  })
})
