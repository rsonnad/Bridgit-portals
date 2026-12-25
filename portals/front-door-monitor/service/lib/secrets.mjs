// Credentials, in one 0600 file beside the database. Write-only through the API: reads say only whether one is set.
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Invalid } from './config.mjs';

export const NAMES = {
  protect_password: 'Password of the UniFi Protect user',
  vision_token: 'API token for the vision service',
  webhook_url: 'Address notifications are sent to',
  webhook_secret: 'Signing key for JSON notifications (whsec_…)'
};
const RTSP = /^rtsp:[a-z0-9][a-z0-9-]{0,31}$/;

export function openSecrets(path) {
  const load = () => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  let all = load();
  const save = next => {
    writeFileSync(path + '.new', JSON.stringify(next), { mode: 0o600 });
    chmodSync(path + '.new', 0o600);
    renameSync(path + '.new', path);
    all = next;
  };
  const known = n => { if (!Object.hasOwn(NAMES, n) && !RTSP.test(n)) throw new Invalid(`There is no secret named ${String(n).slice(0, 40)}`, 'name', 'not_found'); };
  return {
    get: n => all[n] ?? null,
    set(n, value) {
      known(n);
      if (typeof value !== 'string' || !value.trim() || value.length > 2048 || /[\r\n]/.test(value)) throw new Invalid('value must be one line of 1 to 2048 characters', 'value');
      const v = value.trim(), url = p => { try { return p.includes(new URL(v).protocol); } catch { return false; } };
      if (RTSP.test(n) && !url(['rtsp:', 'rtsps:'])) throw new Invalid('The camera address must start with rtsp:// or rtsps://', 'value');
      if (n === 'webhook_url' && !url(['http:', 'https:'])) throw new Invalid('The notification address must start with http:// or https://', 'value');
      if (n === 'webhook_secret' && !/^whsec_[A-Za-z0-9+/]{32,}={0,2}$/.test(v)) throw new Invalid('The signing key must look like whsec_…', 'value');
      save({ ...all, [n]: v });
    },
    clear(n) { known(n); const { [n]: _, ...rest } = all; save(rest); },
    /** Picks up a secret set from the command line while the service runs. */
    reload: () => { all = load(); },
    status: () => Object.fromEntries([...Object.keys(NAMES), ...Object.keys(all).filter(n => RTSP.test(n))].map(n => [n, { configured: Object.hasOwn(all, n) }]))
  };
}
