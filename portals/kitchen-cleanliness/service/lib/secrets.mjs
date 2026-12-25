// Passwords and tokens, in one 0600 file beside the database. Write-only through the API: reads say only whether
// each is set. The camera's user name and password are set together, by adding the camera.
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Invalid } from './config.mjs';

export const NAMES = { vision_token: 'Token for the vision service', webhook_url: 'Address notifications are sent to', webhook_secret: 'Signing key for JSON notifications (whsec_…)' };
const CAMERA = ['camera_username', 'camera_password'];

export function openSecrets(path) {
  const load = () => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  let all = load();
  const save = next => {
    writeFileSync(path + '.new', JSON.stringify(next), { mode: 0o600 });
    chmodSync(path + '.new', 0o600); renameSync(path + '.new', path); all = next;
  };
  const known = n => { if (!Object.hasOwn(NAMES, n)) throw new Invalid(`There is no secret named ${String(n).slice(0, 40)}`, 'name', 'not_found'); };
  return {
    get: n => all[n] ?? null,
    set(n, value) {
      known(n);
      if (typeof value !== 'string' || !value.trim() || value.length > 2048 || /[\r\n]/.test(value)) throw new Invalid('value must be one line of 1 to 2048 characters', 'value');
      const v = value.trim();
      if (n === 'webhook_url') { let u; try { u = new URL(v); } catch { /* below */ } if (!u || !['http:', 'https:'].includes(u.protocol)) throw new Invalid('The notification address must start with http:// or https://', 'value'); }
      if (n === 'webhook_secret' && !/^whsec_[A-Za-z0-9+/]{32,}={0,2}$/.test(v)) throw new Invalid('The signing key must look like whsec_…', 'value');
      save({ ...all, [n]: v });
    },
    clear(n) { known(n); const { [n]: _, ...rest } = all; save(rest); },
    setCamera(username, password) { save({ ...all, camera_username: username, camera_password: password }); },
    clearCamera() { const { camera_username: _u, camera_password: _p, ...rest } = all; save(rest); },
    /** Picks up a secret set from the command line while the service runs. */
    reload: () => { all = load(); },
    status: () => ({ camera_account: { configured: CAMERA.every(n => Object.hasOwn(all, n)) }, ...Object.fromEntries(Object.keys(NAMES).map(n => [n, { configured: Object.hasOwn(all, n) }])) })
  };
}
/** The camera account as typed, checked. */
export function account(username, password) {
  for (const [k, v, max] of [['username', username, 64], ['password', password, 128]])
    if (typeof v !== 'string' || !v || v.length > max || /[\r\n\0]/.test(v)) throw new Invalid(`${k} must be 1 to ${max} characters: the Camera Account made in the Tapo app`, k);
  return { username, password };
}
