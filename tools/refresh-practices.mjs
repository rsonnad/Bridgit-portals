// Refreshes the vendored copy of Bridgit's published applet practice evaluator and catalog.
//
//   node tools/refresh-practices.mjs           downloads both files and records their SHA-256 in SOURCE.json
//   node tools/refresh-practices.mjs --check   exit 1 if the published files differ from the vendored copy
//
// catalog.mjs runs the vendored copy, so the check works offline and changes only when someone refreshes it
// in a pull request. A refresh can turn a passing package into a failing one: run node catalog.mjs after it.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

export const FILES = {
  'applet-practices.mjs': 'https://bridgit.cc/learn/builder/applet-practices.mjs',
  'practices.json': 'https://bridgit.cc/learn/builder/practices.json'
}
const dir = new URL('./practices/', import.meta.url)
const sha = text => createHash('sha256').update(text).digest('hex')
const source = JSON.parse(readFileSync(new URL('SOURCE.json', dir), 'utf8'))

const fetched = {}
for (const [name, url] of Object.entries(FILES)) {
  const response = await fetch(url, { redirect: 'error' })
  if (!response.ok) throw Error(url + ' answered ' + response.status)
  fetched[name] = await response.text()
}
JSON.parse(fetched['practices.json'])
const changed = Object.keys(FILES).filter(name => sha(fetched[name]) !== source.files[name]?.sha256)
for (const name of Object.keys(FILES)) console.log(name + ': ' + (changed.includes(name) ? 'published copy differs (' + sha(fetched[name]) + ')' : 'unchanged'))
if (process.argv.includes('--check')) process.exitCode = changed.length ? 1 : 0
else if (changed.length) {
  // Both downloads succeeded before anything is written.
  for (const name of changed) writeFileSync(new URL(name, dir), fetched[name])
  source.files = Object.fromEntries(Object.entries(FILES).map(([name, url]) => [name, { url, sha256: sha(fetched[name]) }]))
  source.refreshed = new Date().toISOString().slice(0, 10)
  writeFileSync(new URL('SOURCE.json', dir), JSON.stringify(source, null, 2) + '\n')
  console.log('Updated tools/practices/. Now run: node catalog.mjs')
}
