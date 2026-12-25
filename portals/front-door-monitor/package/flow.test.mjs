// The package: it is up to date with its sources, its parts refer to each other, and Setup shows every setting.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { outputs } from './build.mjs';
import { FIELDS } from '../service/lib/config.mjs';
import { NAMES } from '../service/lib/secrets.mjs';
import { VERSION } from '../service/lib/ops.mjs';

const read = n => readFileSync(new URL(n, import.meta.url), 'utf8'), pkg = JSON.parse(read('applet.json'));

test('built files match their sources; versions and the card hash agree; the card fits', () => {
  for (const [name, text] of Object.entries(outputs)) assert.ok(read(name) === text, `${name}: run build.mjs`);
  assert.equal(pkg.version, VERSION); assert.equal(JSON.parse(read('../portal.json')).packageVersion, VERSION);
  const { text, sha256 } = pkg.assets['card.html']; assert.equal(sha256, createHash('sha256').update(text).digest('hex'));
  assert.ok(Buffer.byteLength(text) <= 49152); assert.ok(!/<(iframe|object|embed|base)|fetch\(|localStorage/.test(text)); assert.ok(text.includes('/*RECIPE*/{}/*END RECIPE*/'));
});

test('the check for news asks once, then shows one notice only when there is news', () => {
  const [flow] = pkg.processing.flows, [ask, notice] = flow.steps;
  assert.deepEqual([ask.type, ask.data, ask.wait_reply, ask.to], ['send', { op: 'news' }, true, { $input: 'connection' }]);
  assert.deepEqual(notice.only_if, { step: 'ask.reply.result.has_news', is: true });
  assert.ok(3600 / pkg.config_schema.properties.check_every_s.minimum <= 20, 'leaves the card 40 of the 60 requests an hour');
  assert.deepEqual(pkg.permissions.required, ['connections', 'connections.send', 'interactions', 'workflows']);
});

test('Setup shows every setting and every credential the service has', () => {
  const app = read('src/app.js'), paths = (f, at = '') => Object.entries(f).flatMap(([k, v]) => typeof v.check === 'function' ? [at + k] : paths(v, at + k + '.'));
  assert.deepEqual([...app.matchAll(/\['([a-z_0-9.]+)', '[^']+', (?:'(?:bool|int|text|time)'|\[)/g)].map(m => m[1]).sort(), paths(FIELDS).sort());
  for (const n of Object.keys(NAMES)) assert.ok(app.includes(`${n}:`), n);
});
