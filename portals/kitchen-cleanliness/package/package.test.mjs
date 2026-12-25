// The built files match their source, the package holds what it should, and nothing private slipped in. Node only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { outputs } from './build.mjs';
import { OPS, VERSION } from '../service/lib/ops.mjs';

const read = p => readFileSync(new URL(p, import.meta.url), 'utf8'), pkg = JSON.parse(read('applet.json'));
test('built files are up to date', () => { for (const [name, text] of Object.entries(outputs)) assert.ok(read(name) === text, `${name}: run node package/build.mjs`); });
test('one version everywhere, and the card fits its limits', () => {
  const portal = JSON.parse(read('../portal.json')); assert.equal(pkg.version, VERSION); assert.equal(portal.packageVersion, VERSION); assert.equal(portal.name, pkg.name); assert.ok(read('../CHANGELOG.md').includes(`## ${portal.version}\n`));
  const card = pkg.assets['card.html']; assert.equal(card.sha256, createHash('sha256').update(card.text).digest('hex')); assert.ok(Buffer.byteLength(card.text) < 48 * 1024); assert.ok(Buffer.byteLength(read('applet.json')) < 128 * 1024); assert.ok(card.text.includes('/*RECIPE*/{}/*END RECIPE*/'));
});
test('the portal only calls operations that exist, and the card none that take a password', () => {
  const app = read('src/app.js'), used = [...app.matchAll(/Host\.(?:call|picture)\('(\w+)'/g)].map(m => m[1]); assert.ok(used.length > 15);
  for (const op of used) assert.ok(OPS[op], op);
  for (const [name, o] of Object.entries(OPS)) if (o.args && Object.values(o.args).some(a => a.secret)) assert.ok(o.direct, `${name} takes a secret, so it must not go through the phone`);
  for (const m of app.matchAll(/data-do="([\w-]+)"/g)) assert.ok(new RegExp(`['\\s{,]${m[1]}'?: (async )?(\\(|b)`).test(app), `the button ${m[1]} does something`);
});
test('the phone-camera edition is unchanged', () => assert.equal(createHash('sha256').update(read('editions/1.3.5/applet.json')).digest('hex'), '565208172975cf05ed20fea35fa63fe84eab1dc9a30700e504b3f4fb05f21f8a'));
test('no private addresses or keys in the published files', () => {
  const files = ['../README.md', '../CHANGELOG.md', '../portal.json', 'applet.json', 'src/app.js', ...readdirSync(new URL('../service/lib/', import.meta.url)).map(f => '../service/lib/' + f), '../service/main.mjs', '../service/deploy/install.sh', '../service/deploy/kitchen-cleaning-monitor.service'];
  for (const f of files) { const t = read(f).replaceAll('192.168.1.85', '').replaceAll('127.0.0.1', ''); assert.doesNotMatch(t, /\b(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|100\.\d+\.\d+\.\d+)\b|kcm_[\w-]{20}|whsec_[A-Za-z0-9+/]{32}/, f); }
});
