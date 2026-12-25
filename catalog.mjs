// Checks every portal and the generated indexes. Node.js built-ins only.
//   node catalog.mjs           check (what CI runs)
//   node catalog.mjs --write   regenerate catalog.json, PORTALS.md and CONFIGURATION.md, then check
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { configurationOf } from './configuration.mjs'

const read = path => readFileSync(path, 'utf8')
const json = path => JSON.parse(read(path))
const sha = text => createHash('sha256').update(text).digest('hex')
const failures = []
const notes = []
const check = (ok, message) => { if (!ok) failures.push(message) }

// The vendored practice evaluator must be exactly what tools/refresh-practices.mjs downloaded, and is imported
// only after its hash is checked.
const source = json('tools/practices/SOURCE.json')
const VENDORED = { 'applet-practices.mjs': 'https://bridgit.cc/learn/builder/applet-practices.mjs', 'practices.json': 'https://bridgit.cc/learn/builder/practices.json' }
assert.deepEqual(Object.keys(source.files).sort(), Object.keys(VENDORED).sort(), 'tools/practices/SOURCE.json must list exactly ' + Object.keys(VENDORED).join(' and '))
for (const [name, url] of Object.entries(VENDORED)) {
  assert.equal(source.files[name].url, url, 'tools/practices/SOURCE.json: ' + name + ' must come from ' + url)
  assert.equal(sha(read('tools/practices/' + name)), source.files[name].sha256, 'tools/practices/' + name + ' differs from SOURCE.json: refresh it with node tools/refresh-practices.mjs')
}
const { assessPractices } = await import('./tools/practices/applet-practices.mjs')
const practices = json('tools/practices/practices.json')
const permissionNames = json('tools/permissions.json').names
const KINDS = ['device permission', 'workflow scope', 'watch scope']
for (const [name, entry] of Object.entries(permissionNames)) {
  check(KINDS.includes(entry.kind) && /^https:\/\/bridgit\.cc\/learn\//.test(entry.doc ?? ''),
    'tools/permissions.json: ' + name + ' needs a kind (' + KINDS.join(', ') + ') and a doc page under https://bridgit.cc/learn/')
}

// Older editions kept beside a package for migration. They predate the practice record, so their practice
// result is printed, not enforced, as long as the file is unchanged (SHA-256). Current packages are always enforced.
// None today: dog-monitor 1.5.0 is no longer exported.
const PRACTICE_DEBT = {}

// Hosted model use, read from the parts: a watch that names a model other than "none" or asks questions without
// model "none", and the flow steps that call a hosted model or service. A package that uses one must say
// data_policy.device_only.remote_models: true (false or missing does not say so) and describe the transfer in
// permissions.remote, as https://bridgit.cc/applets/authoring/workflow-steps.md asks for hosted service steps.
const HOSTED_STEPS = ['ask_model', 'service', 'appraise', 'kitchen']
function hostedModelUses(pkg) {
  const uses = []
  for (const [i, watch] of (Array.isArray(pkg.processing?.watches) ? pkg.processing.watches : []).entries()) {
    const request = watch?.request ?? {}
    const model = request.model
    const asks = ['question', 'questions', 'situation'].some(k => Object.hasOwn(request, k))
    if ((typeof model === 'string' && model !== 'none') || (asks && model !== 'none')) uses.push('watch ' + (watch?.id ?? i) + (typeof model === 'string' ? ' (model ' + model + ')' : ''))
  }
  for (const [i, flow] of (Array.isArray(pkg.processing?.flows) ? pkg.processing.flows : []).entries()) {
    for (const step of Array.isArray(flow?.steps) ? flow.steps : []) {
      if (HOSTED_STEPS.includes(step?.type)) uses.push('flow ' + (flow?.id ?? i) + ' step ' + step.type + (typeof step.model === 'string' ? ' (model ' + step.model + ')' : ''))
    }
  }
  return uses
}

function checkPackage(path, id, current) {
  const pkg = json(path)
  const debt = PRACTICE_DEBT[path]?.sha256 === sha(read(path)) ? PRACTICE_DEBT[path].reason : null
  check(pkg.format === 'bridgit-template/1', path + ': format must be bridgit-template/1')
  check(pkg.kind === 'applet', path + ': kind must be applet')
  if (current) {
    check(pkg.runtime?.applet_key === id, path + ': runtime.applet_key must be ' + id)
    check(pkg.id === id, path + ': id must be ' + id)
  }
  const p = pkg.permissions
  check(p && Array.isArray(p.required) && Array.isArray(p.optional) && Array.isArray(p.remote) && p.automatic_grants === false,
    path + ': permissions needs required, optional and remote lists and automatic_grants false')
  check((p?.remote ?? []).every(r => typeof r === 'string' && r.trim()), path + ': permissions.remote must be sentences')
  for (const name of [...(p?.required ?? []), ...(p?.optional ?? [])]) {
    check(Object.hasOwn(permissionNames, name), path + ': permission ' + JSON.stringify(name) + ' is not defined in tools/permissions.json')
  }
  for (const [asset, entry] of Object.entries(pkg.assets ?? {})) {
    check(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(asset), path + ': asset name ' + JSON.stringify(asset) + ' must be a plain file name')
    check(typeof entry.text === 'string' && entry.sha256 === sha(entry.text), path + ': assets.' + asset + ' sha256 does not match its text')
    const file = path.replace(/applet\.json$/, asset)
    if (existsSync(file)) check(read(file) === entry.text, path + ': assets.' + asset + ' differs from ' + file)
  }
  const hosted = hostedModelUses(pkg)
  if (hosted.length && pkg.data_policy?.device_only?.remote_models !== true) {
    const message = path + ': data_policy.device_only.remote_models must be true: the package uses a hosted model (' + hosted.join(', ') + ')'
    if (debt) notes.push(message + ' (not enforced: ' + debt + ')')
    else check(false, message)
  }
  check(!hosted.length || (p?.remote ?? []).length > 0, path + ': permissions.remote must describe the transfer: the package uses a hosted model (' + hosted.join(', ') + ')')
  let report
  try { report = assessPractices(pkg, practices) } catch (error) { check(false, path + ': practice record: ' + error.message); return pkg }
  const failed = report.results.filter(r => r.status === 'fail').map(r => r.practice)
  const excepted = report.results.filter(r => r.status === 'proposed-exception').map(r => r.practice)
  if (failed.length && debt) notes.push(path + ': practices ' + failed.join(', ') + ' not met (not enforced: ' + debt + ')')
  else check(report.valid, path + ': practices not met: ' + failed.join(', ') + '. Read ' + report.guide)
  for (const e of pkg.ui?.practices?.exceptions ?? []) notes.push(path + ': exception ' + e.practice + ' (' + e.id + '): ' + e.reason)
  if (excepted.length) check(excepted.every(id => (pkg.ui?.practices?.exceptions ?? []).some(e => e.practice === id)), path + ': unexplained exception')
  return pkg
}

const CLIENTS = ['android', 'iphone', 'ipad', 'mac', 'windows', 'linux', 'service', 'web']
const CLOUD_OFF = ['yes', 'partly', 'no', 'unknown']
const text = x => typeof x === 'string' && x.trim().length > 0
const money = usd => '$' + (Number.isInteger(usd) ? usd : usd.toFixed(2))
// The budget a package declares, in words. Two shapes are in use: {day_usd, month_usd} and {limits: [...]}.
function budgetText(budget) {
  if (!budget) return 'none declared'
  const limits = Array.isArray(budget.limits) ? budget.limits : [{ per: 'day', usd: budget.day_usd }, { per: 'month', usd: budget.month_usd }]
  return limits.filter(l => typeof l?.usd === 'number' && typeof l?.per === 'string').map(l => money(l.usd) + ' a ' + l.per).join(', ') || 'none declared'
}

// Fields of the portals repo's own portal.json. A package portal says which clients run it, the hosted services
// it declares, what it does with the cloud off and its budget. A layout entry says what it is.
function checkPortalFields(dir, meta, pkg) {
  const where = dir + '/portal.json: '
  check(['package', 'layout'].includes(meta.type), where + 'type must be package or layout')
  check((meta.type === 'package') === (meta.definition === 'package/applet.json'), where + 'type package goes with definition package/applet.json')
  check((meta.type === 'layout') === (meta.definition === 'definition.json'), where + 'type layout goes with definition definition.json')
  if (meta.type === 'layout') { check(text(meta.note), where + 'a layout entry needs a note'); return }
  const runsOn = meta.runsOn
  check(runsOn && Array.isArray(runsOn.clients) && runsOn.clients.every(c => CLIENTS.includes(c)) && new Set(runsOn.clients).size === runsOn.clients.length && text(runsOn.note),
    where + 'runsOn needs clients (each of ' + CLIENTS.join(', ') + ' at most once; empty for none yet) and a note')
  check(Array.isArray(meta.hostedServices) && meta.hostedServices.every(text), where + 'hostedServices must be a list of texts')
  const remote = pkg?.permissions?.remote ?? []
  check((meta.hostedServices?.length > 0) === (remote.length > 0), where + 'hostedServices must be empty exactly when the package declares no remote use')
  check(meta.cloudOff && CLOUD_OFF.includes(meta.cloudOff.works) && text(meta.cloudOff.note), where + 'cloudOff needs works (' + CLOUD_OFF.join(', ') + ') and a note')
  if (pkg) check(meta.budget === budgetText(pkg.budget), where + 'budget must be ' + JSON.stringify(budgetText(pkg?.budget)) + ', as the package declares')
}

const catalog = []
const rows = []
const layoutRows = []
const configurations = []
for (const id of readdirSync('portals').sort()) {
  const dir = 'portals/' + id
  const meta = json(dir + '/portal.json')
  assert.equal(meta.id, id)
  assert.match(id, /^[a-z][a-z0-9-]{1,63}$/)
  assert.match(meta.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
  assert(read(dir + '/CHANGELOG.md').split('\n').includes('## ' + meta.version), id + ' needs release notes')
  if (meta.definition) {
    assert(['package/applet.json', 'definition.json'].includes(meta.definition))
    const entry = json(dir + '/' + meta.definition)
    assert.equal(entry.id, id)
    assert.equal(entry.name, meta.name)
    assert.equal(entry.version ?? null, meta.packageVersion)
    try { configurations.push(configurationOf(entry)) } catch (error) { check(false, dir + '/' + meta.definition + ': ' + error.message) }
    if (meta.definition === 'package/applet.json') {
      checkPortalFields(dir, meta, checkPackage(dir + '/package/applet.json', id, true))
      const editions = dir + '/package/editions'
      if (existsSync(editions)) for (const v of readdirSync(editions).sort()) checkPackage(editions + '/' + v + '/applet.json', id, false)
    } else {
      check(!existsSync(dir + '/package'), dir + ': a definition.json portal has no package folder')
      checkPortalFields(dir, meta, null)
    }
  } else {
    assert(!existsSync(dir + '/package') && !existsSync(dir + '/definition.json'))
  }
  catalog.push({ ...meta, installable: meta.type === 'package' })
  const path = dir + '/' + (meta.definition || 'portal.json')
  const cell = s => String(s).replace(/\|/g, '\\|')
  const head = '| [' + meta.name + '](' + path + ') | ' + id + ' | [' + meta.version + '](' + dir + '/CHANGELOG.md) | ' + (meta.packageVersion ?? 'Unversioned') + ' |'
  if (meta.type === 'layout') layoutRows.push(head + ' ' + cell(meta.note ?? '') + ' |')
  else rows.push(head + ' ' + cell(meta.runsOn?.clients?.length ? meta.runsOn.clients.join(', ') : 'None yet') + ' | ' +
    cell((meta.hostedServices ?? []).join('; ') || 'None') + ' | ' + cell((meta.cloudOff?.works ?? '').replace(/^./, c => c.toUpperCase())) + '. ' + cell(meta.cloudOff?.note ?? '') + ' | ' + cell(meta.budget ?? '') + ' |')
}
assert(catalog.length > 0)
const outputs = {
  'catalog.json': JSON.stringify(catalog, null, 2) + '\n',
  'CONFIGURATION.md': ['# Portal configuration', '', 'Generated from the portal definitions by `node catalog.mjs --write`.', '', ...configurations, ''].join('\n'),
  'PORTALS.md': ['# Bridgit portals', '',
    'Installable packages. "Runs on" lists the Bridgit 4.x clients that run the package today; the note in its `portal.json` says why when none does.',
    '"Hosted services" are the calls the package declares. "Cloud off" is what its main function does without them.', '',
    '| Portal | ID | Portal version | Package version | Runs on | Hosted services | Cloud off | Budget |',
    '|---|---|---|---|---|---|---|---|', ...rows, '',
    '## Layout entries', '', 'These are website layout entries, not installable packages.', '',
    '| Entry | ID | Portal version | Version | What it is |', '|---|---|---|---|---|', ...layoutRows, ''].join('\n')
}
for (const [path, content] of Object.entries(outputs)) {
  if (process.argv.includes('--write')) writeFileSync(path, content)
  else check(read(path) === content, 'Refresh ' + path + ' with node catalog.mjs --write')
}
for (const note of notes) console.log('note: ' + note)
if (failures.length) {
  for (const failure of failures) console.error('FAIL: ' + failure)
  process.exitCode = 1
} else console.log(catalog.length + ' portals checked')
