// Runs catalog.mjs on a temporary copy of this repo with one thing broken at a time.
//   node --test tools/catalog.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
function run(change) {
  const dir = mkdtempSync(join(tmpdir(), 'portals-catalog-'))
  for (const entry of ['catalog.mjs', 'configuration.mjs', 'catalog.json', 'PORTALS.md', 'CONFIGURATION.md', 'portals', 'tools']) cpSync(join(repo, entry), join(dir, entry), { recursive: true })
  change?.(dir)
  const result = spawnSync(process.execPath, ['catalog.mjs'], { cwd: dir, encoding: 'utf8' })
  return { status: result.status, out: result.stdout + result.stderr }
}
const edit = (dir, path, fn) => {
  const file = join(dir, path)
  writeFileSync(file, JSON.stringify(fn(JSON.parse(readFileSync(file, 'utf8'))), null, 1) + '\n')
}
const PKG = 'portals/chef-helper/package/applet.json'
// The kept phone-camera edition of the Kitchen package: the one with a watch that uses no model.
const cameraEdition = p => ({ ...JSON.parse(readFileSync(join(repo, 'portals/kitchen-cleanliness/package/editions/1.3.5/applet.json'), 'utf8')), name: p.name, version: p.version })

test('the repo as it is passes', () => {
  const { status, out } = run()
  assert.equal(status, 0, out)
  assert.match(out, /portals checked/)
})

test('an undefined permission name fails', () => {
  const { status, out } = run(dir => edit(dir, PKG, p => { p.permissions.required.push('made_up'); return p }))
  assert.equal(status, 1)
  assert.match(out, /permission "made_up" is not defined/)
})

test('a package without its practice record fails', () => {
  const { status, out } = run(dir => edit(dir, PKG, p => { delete p.ui.practices; return p }))
  assert.equal(status, 1)
  assert.match(out, /practices not met: GOV-001/)
})

test('a wrong applet key or format fails', () => {
  const { status, out } = run(dir => edit(dir, PKG, p => { p.runtime.applet_key = 'other'; p.format = 'x'; return p }))
  assert.equal(status, 1)
  assert.match(out, /runtime\.applet_key must be chef-helper/)
  assert.match(out, /format must be bridgit-template\/1/)
})

test('a card asset that does not match its hash or its file fails', () => {
  const { status, out } = run(dir => writeFileSync(join(dir, 'portals/exercise-check/package/card.html'), '<p>edited</p>\n'))
  assert.equal(status, 1)
  assert.match(out, /assets\.card\.html differs from/)
})

test('a hand-edited copy of the practice evaluator fails', () => {
  const { status, out } = run(dir => writeFileSync(join(dir, 'tools/practices/practices.json'), '{"format":"x","practices":[]}\n'))
  assert.equal(status, 1)
  assert.match(out, /practices\.json differs from SOURCE\.json/)
})

test('a permission defined without a public Bridgit page fails', () => {
  const { status, out } = run(dir => edit(dir, 'tools/permissions.json', p => { p.names.camera.doc = 'https://example.com/'; return p }))
  assert.equal(status, 1)
  assert.match(out, /camera needs a kind/)
})

test('SOURCE.json must pin exactly the two published files', () => {
  const { status, out } = run(dir => edit(dir, 'tools/practices/SOURCE.json', s => { delete s.files['applet-practices.mjs']; return s }))
  assert.notEqual(status, 0)
  assert.match(out, /must list exactly/)
})

test('a package that uses a hosted model but says remote_models false fails', () => {
  const { status, out } = run(dir => edit(dir, 'portals/night-watchman-for-plants/package/applet.json', p => { p.data_policy.device_only.remote_models = false; return p }))
  assert.equal(status, 1)
  assert.match(out, /night-watchman-for-plants\/package\/applet\.json: data_policy\.device_only\.remote_models must be true: the package uses a hosted model \(watch .*\(model clef\)/)
})

test('a package whose only hosted call is a service step still needs remote_models true', () => {
  const { status, out } = run(dir => edit(dir, PKG, p => { delete p.data_policy.device_only.remote_models; return p }))
  assert.equal(status, 1)
  assert.match(out, /chef-helper\/package\/applet\.json: data_policy\.device_only\.remote_models must be true: the package uses a hosted model \(flow .* step service/)
})

test('a package whose only hosted call is an ask_model step needs remote_models true and a disclosure', () => {
  const { status, out } = run(dir => edit(dir, 'portals/doggy-portrait-maker/package/applet.json', p => {
    p.data_policy.device_only.remote_models = false
    p.permissions.remote = []
    return p
  }))
  assert.equal(status, 1)
  assert.match(out, /doggy-portrait-maker\/package\/applet\.json: data_policy\.device_only\.remote_models must be true: the package uses a hosted model \(flow .* step ask_model \(model clef\)\)/)
  assert.match(out, /doggy-portrait-maker\/package\/applet\.json: permissions\.remote must describe the transfer/)
})

test('a watch that asks questions with model none is not a hosted model', () => {
  const { status, out } = run(dir => { edit(dir, 'portals/kitchen-cleanliness/package/applet.json', p => {
    p = cameraEdition(p)
    p.processing.watches = p.processing.watches.filter(w => w.request?.model === 'none')
    assert.equal(p.processing.watches.length, 1)
    p.processing.watches[0].request.questions = { seen: { type: 'noul', instructions: 'Is a counter visible?' } }
    p.processing.watches[0].request.max_paid_per_hour = { $input: 'max_paid_per_hour' } // the removed watch was its only user
    // The page file and the declared budget go with this edition.
    writeFileSync(join(dir, 'portals/kitchen-cleanliness/package/card.html'), p.assets['card.html'].text ?? p.assets['card.html'])
    edit(dir, 'portals/kitchen-cleanliness/portal.json', d => ({ ...d, budget: '$1 a day, $10 a month' }))
    assert.ok(!(p.processing.flows ?? []).some(f => (f.steps ?? []).some(s => ['ask_model', 'service', 'appraise', 'kitchen'].includes(s.type))))
    p.data_policy.device_only.remote_models = false
    return p
  })
    // Removing a watch changes the generated configuration list too.
    spawnSync(process.execPath, ['catalog.mjs', '--write'], { cwd: dir })
  })
  assert.doesNotMatch(out, /remote_models must be true|permissions\.remote must describe/)
  assert.equal(status, 0, out)
})

test('a watch that asks questions with no model named is a hosted model', () => {
  const { status, out } = run(dir => edit(dir, 'portals/kitchen-cleanliness/package/applet.json', p => {
    p = cameraEdition(p)
    p.processing.watches = p.processing.watches.filter(w => w.request?.model === 'none')
    delete p.processing.watches[0].request.model
    p.processing.watches[0].request.questions = { seen: { type: 'noul', instructions: 'Is a counter visible?' } }
    p.data_policy.device_only.remote_models = false
    return p
  }))
  assert.equal(status, 1)
  assert.match(out, /kitchen-cleanliness\/package\/applet\.json: data_policy\.device_only\.remote_models must be true: the package uses a hosted model \(watch [^)]*\)/)
})

const META = 'portals/chef-helper/portal.json'
test('a budget that differs from the package fails', () => {
  const { status, out } = run(dir => edit(dir, META, m => { m.budget = '$5 a day'; return m }))
  assert.equal(status, 1)
  assert.match(out, /budget must be "\$1 a day, \$10 a month"/)
})

test('missing runsOn, hostedServices or cloudOff fails', () => {
  const { status, out } = run(dir => edit(dir, META, m => { delete m.runsOn; m.hostedServices = []; m.cloudOff = { works: 'maybe' }; return m }))
  assert.equal(status, 1)
  assert.match(out, /runsOn needs clients/)
  assert.match(out, /hostedServices must be empty exactly when/)
  assert.match(out, /cloudOff needs works/)
})

test('a layout entry marked as a package fails', () => {
  const { status, out } = run(dir => edit(dir, 'portals/dog/portal.json', m => { m.type = 'package'; return m }))
  assert.equal(status, 1)
  assert.match(out, /type package goes with definition package\/applet\.json/)
})

test('a client that is not a known id, or listed twice, fails', () => {
  const { status, out } = run(dir => edit(dir, META, m => { m.runsOn.clients = ['android', 'android', 'toaster']; return m }))
  assert.equal(status, 1)
  assert.match(out, /runsOn needs clients/)
})

test('the layout entries are listed apart and not installable', () => {
  const portals = readFileSync(join(repo, 'PORTALS.md'), 'utf8')
  const catalog = JSON.parse(readFileSync(join(repo, 'catalog.json'), 'utf8'))
  const [packages, layouts] = portals.split('## Layout entries')
  for (const id of ['dog']) {
    assert(!packages.includes('| ' + id + ' |') && layouts.includes('| ' + id + ' |'), id)
    assert.equal(catalog.find(p => p.id === id).installable, false)
  }
  // exactly the portals that ship a package, however many there are
  assert.deepEqual(catalog.filter(p => p.installable).map(p => p.id), catalog.filter(p => existsSync(join(repo, 'portals', p.id, 'package'))).map(p => p.id))
})

test('a setting without a label, or one nothing uses, fails', () => {
  const dog = 'portals/dog-monitor/package/applet.json'
  const unlabelled = run(dir => edit(dir, dog, p => { delete p.ui.inputs.interval_s.label; return p }))
  assert.equal(unlabelled.status, 1)
  assert.match(unlabelled.out, /setting interval_s needs a label/)
  const unused = run(dir => edit(dir, dog, p => { p.config_schema.properties.extra = { type: 'boolean' }; p.defaults.extra = true; p.ui.inputs.extra = { label: 'Extra' }; return p }))
  assert.equal(unused.status, 1)
  assert.match(unused.out, /nothing uses the setting extra/)
  const noTable = run(dir => edit(dir, 'portals/event-registry/package/applet.json', p => { p.processing.tables = p.processing.tables.filter(t => t.id !== 'registry_settings'); return p }))
  assert.equal(noTable.status, 1)
  assert.match(noTable.out, /event-registry: nothing uses the setting refresh_seconds/)
})
