#!/usr/bin/env node
// Kitchen Cleaning Monitor: the house service. `kitchen-monitor help` lists the commands.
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
const dir = process.env.STATE_DIRECTORY || process.env.KITCHEN_STATE || '/var/lib/kitchen-cleaning-monitor';
const HELP = `Kitchen Cleaning Monitor ${VERSION}
  serve                                 run the monitor (KITCHEN_LISTEN=host:port[,host:port], default 127.0.0.1:8788)
  access add <name> [--configure]       make an access key, shown once
  access list | access remove <id>
  camera find                           look for cameras on the home network
  camera add <host> <user> [name]       add the Tapo camera; its password is read from standard input
  camera remove
  set <field> <json>                    change one setting, for example: set schedule.every_min 15
  secret set <name> | secret list       store a credential, read from standard input (vision_token, webhook_url, webhook_secret)
  check                                 try every part once and say what works
State is kept in ${dir}`;
const log = (level, msg, data = {}) => console.log(JSON.stringify({ level, msg, ...data }));
const fail = msg => { console.error(msg); process.exit(1); };
if (cmd === 'help' || cmd === '--help') { console.log(HELP); process.exit(0); }

process.umask(0o077);
mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700);
const db = openDb(join(dir, 'monitor.db')), secrets = openSecrets(join(dir, 'secrets.json'));
const m = new Monitor({ db, secrets, dir, log: cmd === 'serve' ? log : () => {} });
const run = (name, a = {}) => OPS[name].run(m, checkArgs(OPS[name], a), { id: 'cli', name: 'command line', role: 'configure' });
const stdin = () => readFileSync(0, 'utf8').replace(/\r?\n$/, '');

if (cmd === 'serve') {
  const page = [new URL('../web/index.html', import.meta.url), new URL('./web/index.html', import.meta.url)].map(fileURLToPath).find(existsSync) ?? fail('web/index.html is missing: run package/build.mjs');
  const places = (process.env.KITCHEN_LISTEN || '127.0.0.1:8788').split(',').map(a => /^\[?(.+?)\]?:(\d{1,5})$/.exec(a.trim()) ?? fail(`Not an address: ${a}`));
  const own = places.find(([, h]) => !/^(127\.|localhost|::1|0\.0\.0\.0|::$)/.test(h));
  m.pageUrl = own ? `http://${own[1]}:${own[2]}/` : null;
  const servers = places.map(([, host, port]) => { const s = createServer(m, { page, log }); listen(s, host, Number(port), log); return s; });
  m.start(); log('info', 'started', { version: VERSION, camera: m.cfg.camera ? 'added' : 'not added yet' });
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; servers.forEach(s => { s.close(); s.closeAllConnections(); }); await m.stop(); db.close(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
} else {
  try {
    if (cmd === 'access' && args[0] === 'add' && args[1]) {
      const k = db.addAccess(args[1].slice(0, 60), args.includes('--configure') ? 'configure' : 'view', Date.now());
      db.logChange(Date.now(), 'command line', 'access_add', { name: k.name, role: k.role });
      console.log(`${k.token}\nThis ${k.role} key for ${k.name} is shown once. Keep it in your password manager.`);
    } else if (cmd === 'access' && args[0] === 'list') console.table(db.listAccess().map(a => ({ id: a.id, name: a.name, access: a.role, 'last used': a.last_used_at ? new Date(a.last_used_at).toISOString() : 'never' })));
    else if (cmd === 'access' && args[0] === 'remove') { if (!db.removeAccess(args[1] ?? '')) fail('No such key'); db.logChange(Date.now(), 'command line', 'access_remove', { id: args[1] }); console.log('Removed'); }
    else if (cmd === 'camera' && args[0] === 'find') { const { cameras } = await run('camera_find'); if (cameras.length) console.table(cameras); else console.log('No camera answered.'); }
    else if (cmd === 'camera' && args[0] === 'add' && args[2]) { const r = await run('camera_set', { host: args[1], username: args[2], password: stdin(), ...(args[3] ? { name: args[3] } : {}) }); for (const s of r.steps) console.log(`${s.ok ? 'OK  ' : 'NOTE'}  ${s.text}`); console.log('Added. Checks start by themselves.'); }
    else if (cmd === 'camera' && args[0] === 'remove') { await run('camera_remove'); console.log('Removed'); }
    else if (cmd === 'set' && args.length === 2) { let v; try { v = JSON.parse(args[1]); } catch { v = args[1]; } await run('config_set', { set: args[0].split('.').reduceRight((v, k) => ({ [k]: v }), v) }); console.log('Saved'); }
    else if (cmd === 'secret' && args[0] === 'set' && args[1]) { await run('secret_set', { name: args[1], value: stdin().trim() }); console.log('Saved'); }
    else if (cmd === 'secret' && args[0] === 'list') console.table(secrets.status());
    else if (cmd === 'check') process.exitCode = await check();
    else fail(HELP);
  } catch (e) { fail(e.message); }
  db.close();
}

async function check() {
  let bad = 0; const line = (ok, what, more = '') => { if (ok === false) bad++; console.log(`${ok === null ? 'SKIP' : ok ? 'OK  ' : 'FAIL'}  ${what}${more ? ': ' + more : ''}`); };
  const { testCard } = await import('./lib/jpeg.mjs');
  await testCard().then(() => line(true, 'ffmpeg'), e => line(false, 'ffmpeg', e.message));
  if (m.cfg.camera) await m.frame().then(f => line(true, 'camera', `${Math.round(f.jpeg.length / 1024)} KB picture`), e => line(false, 'camera', e.message)); else line(null, 'camera', 'not added yet');
  if (!m.cfg.camera) await run('camera_find').then(r => line(true, 'network search', r.cameras.length ? r.cameras.map(c => `${c.model ?? 'camera'} at ${c.host}`).join(', ') : 'no camera answered'), e => line(false, 'network search', e.message));
  if (m.visionReady) await run('vision_test').then(() => line(true, 'vision service'), e => line(false, 'vision service', e.message)); else line(null, 'vision service', 'not set up');
  for (const t of status(m).todo) console.log('TODO  ' + t.text);
  return bad ? 1 : 0;
}
