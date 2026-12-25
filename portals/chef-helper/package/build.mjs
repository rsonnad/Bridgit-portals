// Builds Chef's Helper from src/:
//   package/orchestration.json, package/topology.json — the two declarations, readable, also package assets
//   package/applet.json — the bridgit-template/1 package: src/package.base.json plus the flows, tables, card and assets
//   web/index.html      — the portal page, for the Bridgit app on the cooking phone and for any signed-in browser
// Run: node portals/chef-helper/package/build.mjs [--check]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Orchestration = require('./src/orchestration.js')
const Topology = require('./src/topology.js')
const here = new URL('.', import.meta.url)
const src = name => readFileSync(new URL('src/' + name, here), 'utf8')
const text = v => JSON.stringify(v, null, 1) + '\n'
const out = new Map()

// ---- the declarations -------------------------------------------------------------------------------------------
const assets = {}
for (const [name, value] of [['orchestration.json', Orchestration.declaration()], ['topology.json', Topology.declaration()]]) {
  const body = text(value)
  out.set(name, body)
  assets[name] = { media_type: 'application/json', text: body, sha256: createHash('sha256').update(body, 'utf8').digest('hex') }
}

// ---- the package ------------------------------------------------------------------------------------------------
const pkg = JSON.parse(src('package.base.json'))
const table = id => pkg.processing.tables.find(t => t.id === id)
// queued and reading make a photo's progress a stored state, so a run that stops half-way is visible and repeatable.
table('photos').columns.status.options = ['new', 'queued', 'reading', 'done', 'failed']
table('photos').columns.read_at = { type: 'time', label: 'Reading started' }
// event and problem lines are the session's history besides the checks themselves.
table('activity').columns.kind.options = ['settings', 'observation', 'tip', 'event', 'problem']
pkg.processing.flows = Orchestration.packageFlows()
pkg.assets = assets

// The card drawn by the phone. It shows the same topology and flows in words, and the session's latest lines.
const phone = Topology.NODES[0]
const devices = Topology.NODES.map(n => n.label + (n.required ? '' : ' (optional)') + ': ' + n.role)
const card = pkg.ui.card
const scanTable = card.pieces.findIndex(p => p.type === 'table')
card.pieces.splice(scanTable + 1, 0,
  { type: 'header', text: 'Latest from the kitchen' },
  { type: 'table', rows: { $source: 'activity' }, limit: 8, empty: 'Checks, tips and sessions appear here.',
    columns: [
      { key: 'at', label: 'When', format: 'ago' },
      { key: 'kind', label: 'What', format: 'words', words: { settings: 'Settings', observation: 'Check', tip: 'Tip', event: 'Session', problem: 'Problem' } },
      { key: 'action', label: 'Seen' },
      { key: 'tip', label: 'Tip' }
    ] },
  { type: 'header', text: 'Devices' },
  ...devices.map(line => ({ type: 'text', text: line })),
  { type: 'note', text: 'On the ' + phone.label.toLowerCase() + ': ' + phone.parts.map(p => p.label.toLowerCase() + (p.required ? '' : ' (optional)')).join(', ') + '.' },
  { type: 'header', text: 'What runs' },
  ...Orchestration.FLOWS.map(f => ({ type: 'text', text: f.name + ': ' + f.trigger.says })))
const applet = text(pkg)
out.set('applet.json', applet)

// ---- the page ---------------------------------------------------------------------------------------------------
const js = ['orchestration.js', 'topology.js', 'session.js', 'store.js', 'host-bridgit.js', 'host-web.js', 'app.js'].map(src).join('\n').replace(/^if \(typeof module !== 'undefined'\).*$/gm, '')
if (/<\/script/i.test(js)) throw new Error('The page script may not contain a closing script tag.')
out.set('../web/index.html', src('template.html').replace('/*CSS*/', () => src('chef.css')).replace('/*JS*/', () => js))

// ---- the limits the phone and the registry enforce -------------------------------------------------------------
const size = v => Buffer.byteLength(typeof v === 'string' ? v : JSON.stringify(v))
const limits = [
  [size(applet) <= 131072, 'The package is over 128 KB.'],
  [size(card) <= 16384, 'The card is over 16 KB: ' + size(card)],
  [card.pieces.length <= 24, 'The card has more than 24 pieces: ' + card.pieces.length],
  [pkg.processing.flows.length <= 4, 'A package has at most 4 flows.'],
  [pkg.processing.tables.length <= 3 && pkg.processing.tables.every(t => Object.keys(t.columns).length <= 16 && t.max_rows <= 1000), 'A portal package has at most 3 tables of 16 columns and 1,000 rows.'],
  [Object.values(assets).every(a => size(a.text) <= 49152), 'An asset is over 48 KB.']
]
for (const [ok, message] of limits) if (!ok) throw new Error(message)

const stale = []
mkdirSync(new URL('../web/', here), { recursive: true })
for (const [name, body] of out) {
  const url = new URL(name, here)
  if (process.argv.includes('--check')) { if (!existsSync(url) || readFileSync(url, 'utf8') !== body) stale.push(name) }
  else writeFileSync(url, body)
}
if (stale.length) { console.error('Out of date, run build.mjs: ' + stale.join(', ')); process.exitCode = 1 }
else console.log([...out].map(([n, b]) => n + ' ' + size(b) + ' bytes').join('; ') + '; card ' + size(card) + ' bytes, ' + card.pieces.length + ' pieces')
