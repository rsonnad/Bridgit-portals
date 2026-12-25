#!/usr/bin/env node
// Front Door Monitor: the house service. `front-door-monitor help` lists the commands.
process.removeAllListeners('warning'); process.on('warning', w => { if (w.name !== 'ExperimentalWarning') console.error(w.message); });
const { chmodSync, existsSync, mkdirSync, readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const { fileURLToPath } = await import('node:url');
const { openDb } = await import('./lib/db.mjs');
const { openSecrets } = await import('./lib/secrets.mjs');
const { Monitor } = await import('./lib/monitor.mjs');
const { OPS, VERSION, checkArgs, status } = await import('./lib/ops.mjs');
const { createServer, listen } = await import('./lib/server.mjs');

const [cmd = 'help', ...args] = process.argv.slice(2);
const dir = process.env.STATE_DIRECTORY || process.env.FRONT_DOOR_STATE || '/var/lib/front-door-monitor';
const HELP = `Front Door Monitor ${VERSION}
  serve                               run the monitor (FRONT_DOOR_LISTEN=host:port[,host:port], default 127.0.0.1:8787)
  access add <name> [--configure]     make an access key, shown once
  access list | access remove <id>
  import <file.json>                  add cameras and settings from a site file {settings, cameras}
  secret set <name>                   read a credential from standard input
  secret list
  protect-fingerprint <host>          the certificate fingerprint of a UniFi console, to compare and pin
  check                               try every camera, detector and program once, and say what works
State is kept in ${dir}`;
const log = (level, msg, data = {}) => console.log(JSON.stringify({ level, msg, ...data }));
const fail = msg => { console.error(msg); process.exit(1); };

if (cmd === 'help' || cmd === '--help') { console.log(HELP); process.exit(0); }
if (cmd === 'protect-fingerprint') { const { fingerprint } = await import('./lib/protect.mjs'); console.log(await fingerprint(args[0] ?? fail('Which host?')).catch(e => fail(e.message))); process.exit(0); }

process.umask(0o077);
mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700);
const db = openDb(join(dir, 'monitor.db')), secrets = openSecrets(join(dir, 'secrets.json'));
const m = new Monitor({ db, secrets, dir, log: cmd === 'serve' ? log : () => {} });
const me = { id: 'cli', name: 'command line', role: 'configure' };
const run = (name, a) => OPS[name].run(m, checkArgs(OPS[name], a), me);

if (cmd === 'serve') {
  const page = [new URL('../web/index.html', import.meta.url), new URL('./web/index.html', import.meta.url)].map(fileURLToPath).find(existsSync) ?? fail('web/index.html is missing: run package/build.mjs');
  const servers = (process.env.FRONT_DOOR_LISTEN || '127.0.0.1:8787').split(',').map(a => {
    const [, host, port] = /^\[?(.+?)\]?:(\d{1,5})$/.exec(a.trim()) ?? fail(`Not an address: ${a}`);
    const s = createServer(m, { page, log }); listen(s, host, Number(port), log); return s;
  });
  m.start(); log('info', 'started', { version: VERSION, cameras: m.cfg.cameras.length });
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; servers.forEach(s => { s.close(); s.closeAllConnections(); }); await m.stop(); db.close(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
} else {
  try {
    if (cmd === 'access' && args[0] === 'add' && args[1]) {
      const k = db.addAccess(args[1].slice(0, 60), args.includes('--configure') ? 'configure' : 'view', Date.now());
      db.logChange(Date.now(), me.name, 'access_add', { name: k.name, role: k.role });
      console.log(`${k.token}\nThis ${k.role} key for ${k.name} is shown once. Store it in your password manager.`);
    } else if (cmd === 'access' && args[0] === 'list') console.table(db.listAccess().map(a => ({ id: a.id, name: a.name, access: a.role, 'last used': a.last_used_at ? new Date(a.last_used_at).toISOString() : 'never' })));
    else if (cmd === 'access' && args[0] === 'remove') { if (!db.removeAccess(args[1] ?? '')) fail('No such key'); db.logChange(Date.now(), me.name, 'access_remove', { id: args[1] }); console.log('Removed'); }
    else if (cmd === 'import' && args[0]) {
      const site = JSON.parse(readFileSync(args[0] === '-' ? 0 : args[0], 'utf8'));
      await run('config_set', { set: site.settings ?? {} });
      for (const c of site.cameras ?? []) { const known = m.camera(c.id); await run(known ? 'camera_update' : 'camera_add', known ? { id: c.id, camera: c } : { camera: c }); console.log(`${known ? 'Updated' : 'Added'} ${c.name}`); }
      console.log('Imported');
    } else if (cmd === 'secret' && args[0] === 'set' && args[1]) { await run('secret_set', { name: args[1], value: readFileSync(0, 'utf8').trim() }); console.log('Saved'); }
    else if (cmd === 'secret' && args[0] === 'list') console.table(secrets.status());
    else if (cmd === 'check') process.exitCode = await check();
    else fail(HELP);
  } catch (e) { fail(e.message); }
  db.close();
}

async function check() {
  const jpeg = await import('./lib/jpeg.mjs'), { look } = await import('./lib/vision.mjs'), s = m.cfg.settings;
  let bad = 0; const line = (ok, what, more = '') => { if (ok === false) bad++; console.log(`${ok === null ? 'SKIP' : ok ? 'OK  ' : 'FAIL'}  ${what}${more ? ': ' + more : ''}`); };
  await jpeg.ffmpeg(['-f', 'lavfi', '-i', 'color=gray:s=64x36', '-frames:v', '1', '-f', 'mjpeg', 'pipe:1']).then(() => line(true, 'ffmpeg'), e => line(false, 'ffmpeg', e.message));
  if (s.go2rtc_url) await m.io.streams(s).then(n => line(true, 'go2rtc', `${n.length} streams`), e => line(false, 'go2rtc', e.message)); else line(null, 'go2rtc', 'no address set');
  let last;
  for (const c of m.cfg.cameras.filter(c => c.enabled)) {
    const t = Date.now();
    await m.frame(c.id).then(f => { last = f.jpeg; line(true, `camera ${c.id} (${c.role ?? 'no role'})`, `${Math.round(f.jpeg.length / 1024)} KB in ${Date.now() - t} ms`); }, e => line(false, `camera ${c.id}`, e.message));
  }
  if (m.protectReady) { const p = s.protect; await m.io.protect({ host: p.host, username: p.username, password: secrets.get('protect_password'), fingerprint256: p.fingerprint256 }).events(Date.now() - 24 * 3600_000, Date.now())
    .then(l => { line(true, 'UniFi Protect', `${l.length} detections in 24 hours`); for (const c of m.cfg.cameras.filter(c => c.protect_id)) { const n = {}; l.filter(e => e.camera === c.protect_id).forEach(e => e.types.forEach(x => n[x] = (n[x] ?? 0) + 1)); console.log(`        ${c.id}: ${Object.entries(n).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`); } }, e => line(false, 'UniFi Protect', e.message)); } else line(null, 'UniFi Protect', 'not set up');
  if (m.visionReady && last) await look(last, ['person', 'package', 'vehicle'], { url: s.vision.url, token: secrets.get('vision_token') }).then(r => line(true, 'vision', JSON.stringify(r)), e => line(false, 'vision', e.message)); else line(null, 'vision', m.visionReady ? 'no picture to look at' : 'not set up');
  line(null, 'speaker and notifications', 'use the Test buttons in setup');
  for (const t of status(m).todo) console.log('TODO  ' + t.text);
  return bad ? 1 : 0;
}
