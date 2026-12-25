// The command line, run as the installer and the owner run it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../main.mjs', import.meta.url));

test('the command line: import a site file, keys, a second import, a clear error', t => {
  const dir = mkdtempSync(join(tmpdir(), 'fdm-cli-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = (args, input) => spawnSync(process.execPath, [MAIN, ...args], { env: { ...process.env, FRONT_DOOR_STATE: dir, STATE_DIRECTORY: '' }, input, encoding: 'utf8' });
  const site = fileURLToPath(new URL('../deploy/site.example.json', import.meta.url));
  assert.match(cli(['import', site]).stdout, /Added Front porch[\s\S]*Imported/); assert.match(cli(['import', site]).stdout, /Updated Front porch/);
  assert.match(cli(['access', 'add', 'Phone', '--configure']).stdout, /^fdm_\S{32}\n/);
  assert.equal(cli(['secret', 'set', 'vision_token'], 'abc\n').stdout.trim(), 'Saved'); assert.ok(!cli(['secret', 'list']).stdout.includes('abc'));
  writeFileSync(join(dir, 'bad.json'), '{"settings":{"nope":1}}'); const bad = cli(['import', join(dir, 'bad.json')]); assert.deepEqual([bad.status, bad.stderr.trim()], [1, "nope isn't a setting"]);
  assert.ok(!readFileSync(join(dir, 'monitor.db')).includes('fdm_'), 'keys are stored as hashes');
});
