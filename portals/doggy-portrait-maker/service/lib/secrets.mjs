// Keys live in one owner-only file beside the database. They can be set and cleared, never read back.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Invalid } from './config.mjs';
export const NAMES = { phone_key: "Agent key for the camera phone's Bridgit", painter_key: 'Key for your own image service' };
export class Secrets {
  constructor(dir) { this.file = join(dir, 'secrets.json'); this.v = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {}; }
  get(n) { return this.v[n] ?? null; }
  status() { return Object.entries(NAMES).map(([name, about]) => ({ name, about, configured: !!this.v[name] })); }
  set(n, value) {
    if (!Object.hasOwn(NAMES, n)) throw new Invalid(`There is no key called ${n}`, 'name', 'not_found');
    if (value !== null && !/^[\x21-\x7e]{1,2048}$/.test(value)) throw new Invalid('The key must be one word without spaces', 'value');
    const v = { ...this.v }; if (value === null) delete v[n]; else v[n] = value;
    writeFileSync(this.file + '.tmp', JSON.stringify(v), { mode: 0o600 }); renameSync(this.file + '.tmp', this.file); this.v = v;
  }
}
