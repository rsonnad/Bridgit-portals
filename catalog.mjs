// Checks every portal and the two generated indexes. Node.js built-ins only.
//   node catalog.mjs           check (what CI runs)
//   node catalog.mjs --write   regenerate catalog.json and PORTALS.md, then check
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'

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
const PRACTICE_DEBT = {
  'portals/dog-monitor/package/editions/1.5.0/applet.json': {
    sha256: 'f39d5d165a50a9f182ccccb3d4253024f74602e14b3e621a6ed73857f98119e0',
    reason: 'Edition 1.5.0, kept so installs of it can migrate; published before the practice record existed.'
  }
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

const catalog = []
const rows = []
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
    if (meta.definition === 'package/applet.json') {
      checkPackage(dir + '/package/applet.json', id, true)
      const editions = dir + '/package/editions'
      if (existsSync(editions)) for (const v of readdirSync(editions).sort()) checkPackage(editions + '/' + v + '/applet.json', id, false)
    } else {
      check(!existsSync(dir + '/package'), dir + ': a definition.json portal has no package folder')
    }
  } else {
    assert(!existsSync(dir + '/package') && !existsSync(dir + '/definition.json'))
  }
  catalog.push(meta)
  const path = dir + '/' + (meta.definition || 'portal.json')
  rows.push('| [' + meta.name + '](' + path + ') | ' + id + ' | [' + meta.version + '](' + dir + '/CHANGELOG.md) | ' + (meta.packageVersion ?? 'Unversioned') + ' |')
}
assert(catalog.length > 0)
const outputs = {
  'catalog.json': JSON.stringify(catalog, null, 2) + '\n',
  'PORTALS.md': ['# Bridgit portals', '', '| Portal | ID | Portal version | Package version |', '|---|---|---|---|', ...rows, ''].join('\n')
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
