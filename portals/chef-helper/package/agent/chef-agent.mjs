// Chef's Helper for agents: configure the applet, read its state and topology, and run or steer it.
// It talks to the cooking phone's own Bridgit API with the agent's key, and shares every rule with the page
// (../src/store.js), so both refuse and report the same things. Node.js built-ins only.
//
//   import { connect } from './chef-agent.mjs'
//   const chef = await connect({ base: 'http://PHONE:PORT', key })
//   await chef.configure({ goals: ['more protein', 'less salt'], camera: 'rear' })
//   await chef.start(); (await chef.state()).session.state; await chef.stop()
//
//   BRIDGIT_URL=… BRIDGIT_KEY=… node chef-agent.mjs state
//
// The key needs applet_install (to find the applet and read and write its rows). The key is read from the
// environment, never from the command line, and is never printed.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const Chef = require('../src/store.js')
const Orchestration = require('../src/orchestration.js')
const Topology = require('../src/topology.js')
const PACKAGE = 'chef-helper'

/** What an agent can do: name → what it does and its arguments. `commands` in the CLI, and safe to hand to a model. */
export const COMMANDS = {
  state: { does: 'The session, kitchen, flows and topology now', args: {} },
  topology: { does: 'The devices and parts, how they connect, and what is missing', args: {} },
  orchestration: { does: 'The flows: triggers, gates, steps, where each runs and what happens when it fails', args: {} },
  history: { does: 'Past sessions with their tips', args: {} },
  ingredients: { does: 'The ingredient list', args: {} },
  photos: { does: 'Kitchen photos and whether each is read', args: {} },
  configure: { does: 'Change settings', args: { goals: 'list of texts, or one text split by ;', camera: 'rear | front', muted: 'true | false' } },
  start: { does: 'Start a one-hour session, with optional settings. Refused while a required part is missing', args: { goals: 'as configure', camera: 'as configure', muted: 'as configure' } },
  stop: { does: 'Stop the session', args: {} },
  mute: { does: 'Mute spoken tips; tips are still written', args: {} },
  unmute: { does: 'Speak tips again', args: {} },
  read: { does: 'Queue unread kitchen photos for reading (a hosted, paid call per photo)', args: { ids: 'photo ids; omit for all, 20 at most' } },
  correct: { does: 'Correct one ingredient', args: { id: 'ingredient id', label: 'text', category: 'Fridge | Cupboard | Spices', note: 'text' } },
  forget: { does: 'Remove one ingredient', args: { id: 'ingredient id' } },
  pause: { does: 'Pause the applet: no flow runs', args: {} },
  resume: { does: 'Resume the applet', args: {} }
}

export async function connect({ base, key, instance, fetch: fetchImpl = fetch, clock } = {}) {
  if (!base || !key) throw new Error('Give the phone’s Bridgit address (base) and your agent key.')
  const root = String(base).replace(/\/+$/, '').replace(/\/v1$/, '')
  async function api(method, path, body) {
    const r = await fetchImpl(root + '/v1' + path, { method, headers: { authorization: 'Bearer ' + key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error(j.message || j.error || 'HTTP ' + r.status), { code: j.error, status: r.status })
    return j
  }
  const quiet = promise => promise.catch(() => null)
  if (!instance) {
    const found = ((await api('GET', '/applets/installed')).installed || []).filter(a => a.package_id === PACKAGE)
    if (!found.length) throw new Error('Chef’s Helper isn’t installed on this phone.')
    instance = found[0].id
  }
  const at = '/applets/installed/' + encodeURIComponent(instance)
  // The API's rows are flat {id, at, by, …columns}; the shared code wants {id, at, values}.
  const wire = ({ id, at: t, by, ...values }) => ({ id, at: t, values: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null)) })
  const host = {
    kind: 'agent', owner: true, can: { start: true, photograph: false, scan: false },
    async list(table) {
      const out = []
      let since
      do {
        const page = await api('GET', `${at}/tables/${table}/rows?limit=200${since ? '&since=' + encodeURIComponent(since) : ''}`)
        out.push(...(page.items || []).map(wire))
        since = page.next
      } while (since)
      return out
    },
    async facts() {
      const [applet, profile, budget] = await Promise.all([quiet(api('GET', at)), quiet(api('GET', '/device/profile')), quiet(api('GET', `/applets/${encodeURIComponent(instance)}/budget`))])
      const hardware = profile?.device?.hardware || {}
      return {
        here: 'agent', budget: ['ok', 'warning', 'out'].includes(budget?.state) ? budget.state : undefined,
        phone: { name: profile?.device?.name || null, installed: applet ? true : undefined, paused: applet ? applet.status === 'paused' : undefined, online: true, camera: hardware.camera, speaker: hardware.speaker }
      }
    },
    async add(table, values) { return wire(await api('POST', `${at}/tables/${table}/rows`, { row: values })) },
    async update(table, id, set) { await api('PATCH', `${at}/tables/${table}/rows/${encodeURIComponent(id)}`, { set }); return {} },
    async remove(table, id) { await api('DELETE', `${at}/tables/${table}/rows/${encodeURIComponent(id)}`); return {} },
    press() { return Promise.reject(new Error('Buttons are pressed on the phone.')) }
  }
  const chef = Chef.create(host, clock)
  const pause = async paused => {
    const r = await api('POST', at + '/pause', { paused })
    return { queued: false, message: `The applet is ${r.lifecycle?.state || r.status || (paused ? 'paused' : 'running')}.`, state: await chef.load() }
  }
  return {
    instance,
    state: () => chef.load(),
    topology: async () => (await chef.load()).topology,
    orchestration: async () => ({ ...Orchestration.declaration(), now: (await chef.load()).flows }),
    history: async () => { await chef.load(); return chef.history() },
    ingredients: async () => { await chef.load(); return chef.rows.ingredients.map(r => ({ id: r.id, ...r.values })) },
    photos: async () => { await chef.load(); return chef.photos() },
    configure: o => chef.configure(o),
    start: o => chef.start(o),
    stop: () => chef.stop(),
    mute: () => chef.mute(true),
    unmute: () => chef.mute(false),
    read: ({ ids } = {}) => chef.read(ids),
    correct: ({ id, ...o }) => chef.correct(id, o),
    forget: ({ id }) => chef.forget(id),
    pause: () => pause(true),
    resume: () => pause(false)
  }
}
/** The declarations alone, without a phone. */
export const declarations = () => ({ orchestration: Orchestration.declaration(), topology: Topology.declaration() })

const USAGE = 'node chef-agent.mjs <command> [JSON arguments]\n  BRIDGIT_URL  the phone’s Bridgit address\n  BRIDGIT_KEY  your agent key\n\n' +
  Object.entries(COMMANDS).map(([k, c]) => '  ' + k.padEnd(14) + c.does + (Object.keys(c.args).length ? '  ' + JSON.stringify(c.args) : '')).join('\n')

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, args] = process.argv.slice(2)
  if (!Object.hasOwn(COMMANDS, command ?? '')) { console.log(USAGE); process.exitCode = command ? 2 : 0 }
  else try {
    const chef = await connect({ base: process.env.BRIDGIT_URL, key: process.env.BRIDGIT_KEY })
    console.log(JSON.stringify(await chef[command](args ? JSON.parse(args) : undefined), null, 2))
  } catch (e) { console.error(e.message); process.exitCode = 1 }
}
