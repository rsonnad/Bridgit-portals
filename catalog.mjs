import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'

const read = path => readFileSync(path, 'utf8')
const catalog = []
const rows = []
for (const id of readdirSync('portals').sort()) {
  const dir = 'portals/' + id
  const meta = JSON.parse(read(dir + '/portal.json'))
  assert.equal(meta.id, id)
  assert.match(id, /^[a-z][a-z0-9-]{1,63}$/)
  assert.match(meta.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
  assert(read(dir + '/CHANGELOG.md').split('\n').includes('## ' + meta.version), id + ' needs release notes')
  if (meta.definition) {
    assert(['package/applet.json', 'definition.json'].includes(meta.definition))
    const entry = JSON.parse(read(dir + '/' + meta.definition))
    assert.equal(entry.id, id)
    assert.equal(entry.name, meta.name)
    assert.equal(entry.version ?? null, meta.packageVersion)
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
  else assert(read(path) === content, 'Refresh ' + path + ' with node catalog.mjs --write')
}
console.log(catalog.length + ' portals checked')
