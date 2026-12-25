#!/usr/bin/env node
// Doggy Portrait Maker studio. Node 24 or newer, no packages to install; ffmpeg for crops, small copies and photo effects.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Studio } from './lib/studio.mjs';
import { createServer } from './lib/server.mjs';

const HELP = `Usage: node service/main.mjs <command>
  serve [--host 127.0.0.1] [--port 8790]   Run the studio
  access add <name> [--manage]             Make an access key (shown once)
  access list | access remove <id>
Data folder: DOGGY_PORTRAITS_DIR, or ~/.local/share/doggy-portrait-maker`;
const args = process.argv.slice(2), flag = (n, d) => { const i = args.indexOf('--' + n); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const dir = process.env.DOGGY_PORTRAITS_DIR ?? join(homedir(), '.local/share/doggy-portrait-maker');
const say = t => console.log(`${new Date().toISOString()} ${t}`);

if (args[0] === 'serve') {
  const host = flag('host', '127.0.0.1'), port = Number(flag('port', 8790));
  const m = new Studio({ dir, log: say }), server = createServer(m, { log: say });
  server.on('error', e => { console.error(e.message); process.exit(1); });
  server.listen(port, host, () => { say(`Studio at http://${host}:${server.address().port}`); if (!m.db.access().length) say('No access keys yet. Make one with: node service/main.mjs access add <name> --manage'); m.start(); });
  let closing = false;
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { if (closing) process.exit(1); closing = true; server.close(); server.closeAllConnections(); const t = setTimeout(() => process.exit(0), 8000); await m.close(); clearTimeout(t); process.exit(0); });
} else if (args[0] === 'access') {
  const { Db } = await import('./lib/db.mjs'), { mkdirSync } = await import('node:fs');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new Db(join(dir, 'studio.sqlite')), manage = args.includes('--manage'), rest = args.filter(a => a !== '--manage');
  if (rest[1] === 'add' && rest[2]) { const r = db.addAccess(rest.slice(2).join(' ').slice(0, 60), manage ? 'manage' : 'view', Date.now()); db.log('Studio computer', 'access_add', { name: r.name, role: r.role }, Date.now()); console.log(`${r.name} (${r.role})\n${r.key}\nIt is not shown again.`); }
  else if (rest[1] === 'list') for (const a of db.access()) console.log(`${a.id}  ${a.role.padEnd(6)}  ${a.name}`);
  else if (rest[1] === 'remove' && rest[2]) console.log(db.removeAccess(rest[2]) ? 'Removed' : 'No such key');
  else { console.log(HELP); process.exitCode = 1; }
  db.close();
} else { console.log(HELP); process.exitCode = args.length && args[0] !== 'help' ? 1 : 0; }
