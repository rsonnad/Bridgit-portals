// The agent client against the reference phone: configure, start, steer, read, correct and stop, with the real flows running.
// Run: node --test portals/chef-helper/package/agent.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { COMMANDS, connect, declarations } from './agent/chef-agent.mjs'
import { Phone } from './reference/phone.mjs'

const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url)))
const client = (phone, skew = 0) => connect({ base: 'http://phone.test:8765/', key: 'test-key', fetch: phone.fetch, clock: () => phone.now + skew })

test('configure, start, steer and stop a session', async () => {
  const phone = new Phone(pkg, { analyse: async () => ({ cooking: true, action: 'Stirring a pan', tip: 'Stir in the yoghurt off the heat.' }) })
  const chef = await client(phone)
  await chef.configure({ goals: ['more protein', 'less salt', 'more protein'], camera: 'front' })
  assert.deepEqual((await chef.state()).session.goals, ['more protein', 'less salt'])
  await assert.rejects(chef.configure({ camera: 'side' }), /rear or front/)
  await assert.rejects(chef.configure({ volume: 3 }), /no setting volume/)
  assert.match((await chef.start()).message, /Watching/)
  await phone.pass(10)
  const s = await chef.state()
  assert.equal(s.session.state, 'cooking')
  assert.equal(s.session.camera, 'front')
  assert.equal(phone.sent[0].goals, 'more protein; less salt')
  assert.equal(s.topology.nodes.find(n => n.id === 'cooking_phone').label, 'Kitchen tablet')
  assert.equal(s.topology.nodes.find(n => n.id === 'kitchen_analysis').status, 'ok')
  assert.equal((await chef.start()).message, 'Already watching.')
  await chef.mute()
  assert.equal((await chef.state()).session.muted, true)
  await chef.unmute()
  assert.match((await chef.stop()).message, /Stopped/)
  const sent = phone.sent.length
  await phone.pass(60)
  assert.equal(phone.sent.length, sent)
  const [h] = await chef.history()
  assert.equal(h.how, 'Session ended: stopped')
  assert.deepEqual(h.tips.map(t => t.text), ['Stir in the yoghurt off the heat.'])
  assert.equal((await chef.stop()).message, 'No session is running.')
})

test('an agent whose clock is wrong still starts a session the phone honours', async () => {
  const phone = new Phone(pkg, { analyse: async () => ({ cooking: false, action: '', tip: '' }) })
  const chef = await client(phone, 5 * 60000)
  await chef.start()
  await phone.pass(10)
  assert.equal(phone.sent.length, 1)
})

test('start is refused while a required part is missing, and nothing is written', async () => {
  const phone = new Phone(pkg, { hardware: { camera: 'absent', speaker: 'present' } })
  const chef = await client(phone)
  await assert.rejects(chef.start(), /Can’t start\. Camera: This device has no camera\./)
  assert.equal(phone.tables.activity.length, 0)
  phone.hardware = { camera: 'present', speaker: 'absent' }
  phone.budget = 'out'
  await assert.rejects(chef.start(), /budget/)
  phone.budget = 'ok'
  await chef.pause()
  await assert.rejects(chef.start(), /paused/)
  await chef.resume()
  await chef.start()
})

test('queue photos, read the ingredients, correct and remove one', async () => {
  const phone = new Phone(pkg, { analyse: async () => ({ items: [{ label: 'Chick peas', category: 'Cupboard', note: '' }, { label: 'Salt', category: 'Spices', note: '' }] }) })
  phone.add('photos', { photo: 'kept:a1', status: 'new', area: 'Cupboard' })
  const chef = await client(phone)
  assert.match((await chef.read()).message, /Queued 1 photo\./)
  await phone.pass(30)
  assert.equal((await chef.photos())[0].state, 'done')
  const [peas, salt] = await chef.ingredients()
  await chef.correct({ id: peas.id, label: 'Chickpeas', note: 'tinned' })
  await chef.forget({ id: salt.id })
  assert.deepEqual((await chef.ingredients()).map(i => [i.label, i.note, i.category]), [['Chickpeas', 'tinned', 'Cupboard']])
  await assert.rejects(chef.read({ ids: ['nope'] }), /isn’t waiting/)
  assert.equal((await chef.read()).message, 'Every photo is read or on its way.')
})

test('long tables are read page by page', async () => {
  const phone = new Phone(pkg, {})
  for (let i = 0; i < 450; i++) phone.add('activity', { kind: 'observation', cooking: false, action: 'check ' + i, tip: '' })
  phone.add('activity', { kind: 'settings', goals: 'vegan', watching: false, muted: false, started_at: 0, camera: 'rear' })
  assert.deepEqual((await (await client(phone)).state()).session.goals, ['vegan'])
})

test('every command exists on the client, the CLI lists them, and a wrong key is reported without the key', async () => {
  const chef = await client(new Phone(pkg, {}))
  for (const name of Object.keys(COMMANDS)) assert.equal(typeof chef[name], 'function', name)
  assert.equal((await chef.orchestration()).flows.length, 4)
  assert.equal(declarations().topology.nodes.length, 5)
  const file = fileURLToPath(new URL('agent/chef-agent.mjs', import.meta.url))
  assert.match(spawnSync(process.execPath, [file]).stdout.toString(), /start/)
  const phone = new Phone(pkg, {})
  await assert.rejects(connect({ base: 'http://phone.test', key: 'secret-wrong', fetch: phone.fetch }), e => /Unknown key/.test(e.message) && !/secret/.test(e.message))
})
