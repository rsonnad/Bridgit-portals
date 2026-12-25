// The package's own flows, run on the reference phone, and the declarations checked against them.
// Run: node --test portals/chef-helper/package/flow.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { Phone, StepError, problems } from './reference/phone.mjs'

const require = createRequire(import.meta.url)
const Orchestration = require('./src/orchestration.js'), Topology = require('./src/topology.js'), Session = require('./src/session.js')
const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url)))
const calm = { cooking: false, action: 'A tidy worktop', tip: '' }
const chopping = tip => ({ cooking: true, action: 'Chopping onions', tip: tip ?? '' })
const start = (p, extra) => { const r = p.add('activity', { kind: 'settings', goals: 'more protein', watching: false, muted: false, started_at: 0, camera: 'rear', ...extra }); return p.update('activity', r.id, { watching: true, started_at: r.at }) }
const photo = (p, status = 'new') => p.add('photos', { photo: 'kept:p' + (p.seq + 1), status, area: 'Fridge' })
const now = p => Session.current(p.tables, p.now)

test('package: built from source, accepted by the phone’s checks, assets hashed', () => {
  assert.equal(spawnSync(process.execPath, [fileURLToPath(new URL('build.mjs', import.meta.url)), '--check']).status, 0, 'run build.mjs')
  assert.deepEqual(problems(pkg), [])
  assert.deepEqual(pkg.processing.flows, Orchestration.packageFlows())
  for (const [name, a] of Object.entries(pkg.assets)) {
    assert.equal(a.sha256, createHash('sha256').update(a.text, 'utf8').digest('hex'))
    assert.equal(a.text, readFileSync(new URL(name, import.meta.url), 'utf8'))
  }
  assert.deepEqual(JSON.parse(pkg.assets['orchestration.json'].text), Orchestration.declaration())
  assert.deepEqual(JSON.parse(pkg.assets['topology.json'].text), Topology.declaration())
})

test('the reference checks do catch a broken flow', () => {
  const broken = structuredClone(pkg)
  broken.processing.flows[1].steps[1].set.nope = 1
  broken.processing.flows[2].steps[1].only_if.all[0].step = 'later.cooking'
  broken.processing.flows[3].only_if.all[0].count.table = 'missing'
  assert.equal(problems(broken).length, 3)
})

test('declarations: every step says where it runs, and every place, link and transition exists', () => {
  const d = Orchestration.declaration(), states = d.session.states.map(s => s.id), nodes = Topology.NODES.map(n => n.id)
  for (const f of d.flows) for (const s of f.steps) for (const x of [s, ...(s.stages ?? [])]) assert.ok(Topology.has(x.runs_on), `${f.id}.${x.id} runs on ${x.runs_on}`)
  for (const f of d.flows) for (const s of f.steps) if (s.id !== 'halt') assert.ok(s.on_failure, `${f.id}.${s.id} says what a failure does`)
  for (const l of Topology.LINKS) assert.ok(nodes.includes(l.from) && nodes.includes(l.to) && l.if_down)
  for (const t of d.session.transitions) assert.ok(states.includes(t.to) && t.from.every(s => states.includes(s)))
  // A step with a condition in the engine says so in the declaration, and the other way round.
  for (const f of Orchestration.FLOWS) for (const s of f.steps) assert.equal(!!s.only_when, !!s.run.only_if, f.id + '.' + s.id)
})

test('nothing is captured or sent without a session', async () => {
  const p = new Phone(pkg, { analyse: async () => chopping('x') })
  p.add('activity', { kind: 'settings', goals: '', watching: false, muted: false, started_at: 0, camera: 'rear' })
  photo(p)
  await p.pass(120)
  assert.deepEqual([p.sent, p.runs], [[], []])
})

test('a session: starting, waiting, cooking, tips spaced and never repeated, muted tips written but not spoken', async () => {
  let answer = calm
  const p = new Phone(pkg, { analyse: async () => answer })
  p.add('ingredients', { label: 'Chickpeas', category: 'Cupboard', note: 'tinned' })
  start(p)
  assert.equal(now(p).state, 'starting')
  await p.pass(10)
  assert.equal(now(p).state, 'waiting')
  assert.deepEqual(p.sent[0], { mode: 'observe', lens: 'rear', goals: 'more protein', pantry: [{ label: 'Chickpeas', note: 'tinned' }], previous_tip: '' })
  answer = chopping('Add the chickpeas now.')
  await p.pass(10)
  assert.equal(now(p).state, 'cooking')
  await p.pass(60)
  assert.deepEqual(p.spoken, ['Add the chickpeas now.'], 'the same tip is not repeated')
  answer = chopping('Toast the spices first.')
  await p.pass(10)
  assert.equal(p.spoken.length, 2)
  answer = chopping('Too soon after the last.')
  await p.pass(30)
  assert.equal(p.spoken.length, 2, 'tips are at least 45 seconds apart')
  p.update('activity', now(p).settings_id, { muted: true })
  answer = chopping('Lower the heat a little.')
  await p.pass(30)
  assert.equal(p.spoken.length, 2)
  assert.equal(now(p).last_tip.text, 'Lower the heat a little.')
  const flow = Session.flows(p.tables, p.now).find(f => f.id === 'watch')
  assert.equal(flow.state, 'on')
})

test('stop holds: an answer that arrives after Stop or a lens change is thrown away', async () => {
  let during = () => {}
  const p = new Phone(pkg, { analyse: async () => { during(); return chopping('Late tip') } })
  const row = start(p)
  during = () => p.update('activity', row.id, { camera: 'front' })
  await p.pass(10)
  assert.equal(p.newest('activity', { column: 'kind', is: 'tip' }).length, 0)
  during = () => p.update('activity', row.id, { watching: false })
  await p.pass(10)
  assert.deepEqual(p.spoken, [])
  const sent = p.sent.length
  during = () => {}
  await p.pass(60)
  assert.equal(p.sent.length, sent, 'no frame after Stop')
})

test('one hour: capture ends on time, the close flow ends the session once, and the history says why', async () => {
  const p = new Phone(pkg, { analyse: async () => calm })
  start(p)
  await p.pass(3599)
  assert.equal(now(p).on, true)
  const sent = p.sent.length
  await p.pass(3)
  assert.equal(p.sent.length, sent)
  assert.ok(['expired', 'ready'].includes(now(p).state))
  await p.pass(180)
  assert.equal(now(p).state, 'ready')
  const ended = p.newest('activity', { column: 'kind', is: 'event' })
  assert.deepEqual(ended.map(r => r.values.action), [Orchestration.EXPIRED])
  const [h] = Session.history(p.tables, p.now)
  assert.equal(h.how, Orchestration.EXPIRED)
  assert.equal(h.ended_at - h.started_at, 3600000)
  assert.ok(h.checks > 300 && h.cooking_checks === 0)
  await p.pass(600)
  assert.equal(p.newest('activity', { column: 'kind', is: 'event' }).length, 1)
})

test('the page and the website’s earlier Start button are the same to the flows', async () => {
  const p = new Phone(pkg, { analyse: async () => calm })
  p.add('activity', { kind: 'settings', goals: '', watching: true, muted: false, started_at: p.now, camera: 'rear' }) // one row, already on
  await p.pass(10)
  assert.equal(now(p).state, 'waiting')
})

test('no camera: the check is skipped and noted, at most 12 notes an hour, and checks resume by themselves', async () => {
  let camera = false
  const p = new Phone(pkg, { analyse: async () => chopping(), camera: () => camera })
  start(p)
  await p.pass(60)
  const s = now(p)
  assert.equal(s.state, 'stalled')
  assert.match(s.last_problem.text, /did not finish/)
  assert.equal(p.runs.every(r => r.status === 'completed'), true)
  await p.pass(600)
  assert.equal(p.newest('activity', { column: 'kind', is: 'problem' }).length, 12)
  assert.equal(p.sent.length, 0, 'nothing is sent without a frame')
  const topology = Topology.resolve({ analysis: { ok: false, why: 'x' } })
  assert.equal(topology.ready, true, 'a missed check warns, it does not lock the session out')
  camera = true
  await p.pass(10)
  assert.equal(now(p).state, 'cooking')
  assert.equal(now(p).last_problem, null)
})

test('server error on a check: that run stops, nothing is repeated inside it, the next check runs', async () => {
  let fail = true
  const p = new Phone(pkg, { analyse: async () => { if (fail) throw new StepError('chef_malformed', 502); return chopping() } })
  start(p)
  await p.pass(50)
  assert.equal(now(p).state, 'stalled')
  assert.equal(p.sent.length, p.runs.length, 'one call per run')
  assert.ok(p.runs.every(r => r.status === 'unknown_outcome'))
  fail = false
  await p.pass(10)
  assert.equal(now(p).state, 'cooking')
})

test('reading photos: read, refused and unanswered each end in a state you can act on', async () => {
  let mode = 'ok'
  const p = new Phone(pkg, { analyse: async () => {
    if (mode === 'refused') throw new StepError('budget_out', 429)
    if (mode === 'lost') throw new StepError('timeout', 504)
    return { items: [{ label: 'Eggs', category: 'Fridge', note: '' }, { label: 'Yoghurt', category: 'Fridge', note: 'open' }] }
  } })
  const state = r => Session.photoState(p.tables.photos.find(x => x.id === r.id), p.now)
  const a = photo(p)
  await p.readAll()
  assert.equal(state(a), 'done')
  assert.equal(p.tables.photos[0].values.items, 2)
  assert.deepEqual(p.tables.ingredients.map(r => [r.values.label, r.values.photo]), [['Eggs', a.values.photo], ['Yoghurt', a.values.photo]])
  mode = 'refused'
  const b = photo(p)
  await p.readAll()
  assert.equal(state(b), 'failed')
  mode = 'lost'
  const c = photo(p)
  await p.run('read', { row: c.id, photo: c.values.photo, area: 'Fridge' })
  assert.equal(state(c), 'reading')
  p.now += 121000
  assert.equal(state(c), 'interrupted')
  assert.equal(p.tables.ingredients.length, 2)
  assert.equal(Session.kitchen(p.tables, p.now).unread, 2)
  mode = 'ok'
  await p.readAll()
  assert.deepEqual(p.tables.photos.map(r => r.values.status), ['done', 'done', 'done'])
})

test('queued photos: one per turn, and an unanswered one is not sent again by itself', async () => {
  let lost = true
  const p = new Phone(pkg, { analyse: async () => { if (lost) throw new StepError('timeout', 504); return { items: [] } } })
  photo(p, 'queued')
  await p.pass(300)
  assert.equal(p.sent.length, 1)
  assert.equal(Session.photoState(p.tables.photos[0], p.now), 'interrupted')
  lost = false
  photo(p, 'queued'); photo(p, 'queued')
  await p.pass(30)
  assert.equal(p.sent.length, 2)
  await p.pass(30)
  assert.equal(p.sent.length, 3)
  assert.deepEqual(p.tables.photos.map(r => r.values.status), ['reading', 'done', 'done'])
})

test('a paused applet runs no flow', async () => {
  const p = new Phone(pkg, { analyse: async () => calm })
  start(p); photo(p, 'queued'); p.paused = true
  await p.pass(120)
  assert.deepEqual(p.runs, [])
})

test('topology: unknown never blocks, a missing required part does, a missing speaker does not', () => {
  assert.equal(Topology.resolve({}).ready, true)
  const seen = Topology.resolve({ phone: { installed: true, camera: 'absent', speaker: 'absent' }, here: 'agent', portal: { on: true } })
  assert.deepEqual(seen.blockers.map(b => b.id), ['cooking_phone.camera'])
  assert.equal(seen.links.find(l => l.id === 'control').status, 'down')
  assert.equal(Topology.resolve({ budget: 'out' }).blockers[0].id, 'kitchen_analysis')
  assert.equal(Topology.resolve({ phone: { installed: true, paused: true } }).blockers[0].id, 'cooking_phone.engine')
  const good = Topology.resolve({ phone: { installed: true, camera: 'present', speaker: 'present' }, analysis: { ok: true }, here: 'cooking_phone' })
  assert.equal(good.links.find(l => l.id === 'analysis').status, 'ok')
})
