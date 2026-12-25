// Writes applet.json and page.json from src/. `--check` only compares. Run from anywhere.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { definition } from './src/definition.mjs';
import { defaults } from './src/settings.mjs';
import { page } from './src/page.mjs';

export const VERSION = '2.1.0', FROM = '2.0.3';
const at = name => new URL(name, import.meta.url);
const base = JSON.parse(readFileSync(at(`editions/${FROM}/applet.json`), 'utf8'));
for (const [name, value] of Object.entries({ 'applet.json': definition(base, VERSION), 'page.json': page(defaults()) })) {
  const text = JSON.stringify(value, null, 2) + '\n';
  if (process.argv.includes('--check')) assert.equal(readFileSync(at(name), 'utf8'), text, `${name} is out of date: run node portals/dog-monitor/package/build.mjs`);
  else writeFileSync(at(name), text);
}
