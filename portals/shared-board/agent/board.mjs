#!/usr/bin/env node
// The managing agent's API for Shared Board, as a Node module and a command line. It runs the same data layer and the
// same declared flows as the board page, so an agent can do and read everything the page can, with the same checks.
//   import { openBoard } from './board.mjs'; const board = await openBoard({ token }); board.describe();
// Environment: BOARD_SESSION   account session token. Use an account the owner invited as an editor, not the owner's.
//              BOARD_API       where /v1/records is served (default https://bridgit.cc)
//              BRIDGIT_DEVICE  a device's control API address, BRIDGIT_KEY its control key (device commands)
//              BRIDGIT_AGENT_KEY  the agent key (page commands)
// Secrets are read from the environment only, and never printed or stored.
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const Board = require('../package/src/store.js'), RecordsHost = require('../package/src/host-records.js'), tables = require('../package/src/tables.json');

// Changes that are still waiting survive between runs in one private file.
function fileStore(path) {
  const all = () => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };
  return { get: k => all()[k] ?? null, set: (k, v) => { mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); const next = path + '.' + process.pid; writeFileSync(next, JSON.stringify({ ...all(), [k]: v }), { mode: 0o600 }); renameSync(next, path); } };
}

/** Opens the board. The result has the page's own actions plus `host` (files, members). Run one at a time per state file. */
export async function openBoard({ token, base = 'https://bridgit.cc', instance = 'default', scope = null, state = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'bridgit-shared-board', instance + '.json'), store = fileStore(state), fetch: f = fetch, open = true } = {}) {
  if (!token) throw new Error('Set BOARD_SESSION to an account session token.');
  const host = RecordsHost.create({ base, instance, scope, tables, node: 'agent', store, fetch: (u, i) => f(u, i), headers: { authorization: 'Bearer ' + token } }, Board.uuid);
  const board = Board.create(host);
  if (open) await board.open('agent API');
  return board;
}

const TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.3gp': 'video/3gpp', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/opus', '.wav': 'audio/wav', '.flac': 'audio/flac' };

const HELP = `Shared Board, for agents. Every command prints JSON.
  Add --scope SCOPE to open a board you were invited to when you also own one (describe lists them).
  describe                               status, settings with their source, flows and their last runs, devices
  notes | history                        what is on the board | everything that happened, newest first
  add --title T --body B [--color C]
  edit UID [--title T] [--body B] [--color C] [--base CHANGE]   --base: the note's "last" you read; refuses a clash
  move UID up|down   remove UID   restore UID
  attach UID FILE    detach MEDIA_UID    download MEDIA_UID FILE
  settings           set KEY=VALUE ...   unset KEY ...          the whole board's settings
  start                                  start the board (the owner's session only)
  people             invite EMAIL editor|viewer   uninvite EMAIL   (the owner's session only)
  waiting            discard-held        changes not sent yet, or refused
  delete-board --confirm delete          deletes every note, change and file (the owner's session only)
  device status|on|off                   Cloud copy for this applet on one Android device
  page get|put                           the activity page the Android app shows; the owner approves it there`;

function parse(argv) {
  const flags = {}, words = [];
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i] ?? ''; else words.push(argv[i]);
  return { flags, words };
}
async function http(url, key, method = 'GET', body) {
  const r = await fetch(url, { method, headers: { authorization: 'Bearer ' + key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.message || j.error || 'HTTP ' + r.status), { code: j.error });
  return j;
}
function need(name) { const v = process.env[name]; if (!v) throw new Error('Set ' + name + '.'); return v; }

async function device(what) {
  const url = need('BRIDGIT_DEVICE').replace(/\/$/, '') + '/v1/owner/configuration/record-cloud', key = need('BRIDGIT_KEY'), now = await http(url, key);
  if (what === 'status') return now;
  if (what !== 'on' && what !== 'off') throw new Error('device status, on or off.');
  return http(url, key, 'PUT', { expected_revision: now.revision, applet: 'shared-board', enabled: what === 'on' });
}
async function page(what) {
  const url = (process.env.BOARD_API || 'https://bridgit.cc').replace(/\/$/, '') + '/v1/applets/installed/shared-board/pages/shared-board', key = need('BRIDGIT_AGENT_KEY');
  const now = await http(url, key).catch(e => { if (what === 'put' && e.code === 'not_found') return { revision: 0 }; throw e; });
  if (what === 'get') return now;
  if (what !== 'put') throw new Error('page get or put.');
  return http(url, key, 'PUT', { definition: JSON.parse(readFileSync(new URL('page.json', import.meta.url), 'utf8')), expected_revision: now.revision ?? now.page?.revision ?? 0 });
}

export async function run(argv, options = {}) {
  const { flags, words: [cmd, ...w] } = parse(argv);
  if (!cmd || cmd === 'help') return HELP;
  if (cmd === 'device') return device(w[0]);
  if (cmd === 'page') return page(w[0]);
  const board = await openBoard({ token: process.env.BOARD_SESSION, base: process.env.BOARD_API || undefined, instance: flags.instance, scope: flags.scope, ...options });
  const need1 = (v, what) => { if (!v) throw new Error('Which ' + what + '? See help.'); return v; };
  if (cmd === 'describe') return board.describe();
  if (cmd === 'waiting') return { waiting: board.host.waiting(), held: board.host.held() };
  if (cmd === 'discard-held') { board.host.discardHeld(); return { held: [] }; }
  if (cmd === 'start') return board.turnOn();
  if (board.loadError) throw board.loadError;
  const pick = keys => Object.fromEntries(keys.filter(k => k in flags).map(k => [k, flags[k]])), by = 'agent API';
  switch (cmd) {
    case 'notes': return board.state.notes;
    case 'history': return board.state.history;
    case 'add': return board.addNote(pick(['title', 'body', 'color']), by);
    case 'edit': return board.editNote(need1(w[0], 'note'), pick(['title', 'body', 'color']), { base: flags.base }, by);
    case 'move': return board.moveNote(need1(w[0], 'note'), { up: -1, down: 1 }[w[1]], by);
    case 'remove': return board.removeNote(need1(w[0], 'note'), by);
    case 'restore': return board.restoreNote(need1(w[0], 'note'), by);
    case 'attach': {
      const bytes = readFileSync(need1(w[1], 'file'));
      return board.attach(need1(w[0], 'note'), { name: basename(w[1]), media_type: flags.type || TYPES[extname(w[1]).toLowerCase()] || '', size: bytes.length, bytes }, null, by);
    }
    case 'detach': return board.detach(need1(w[0], 'file'), by);
    case 'download': { const m = board.state.media[need1(w[0], 'file')]; if (!m) throw new Error('No such file on the board.'); const f = await board.host.readFile(m.file); writeFileSync(need1(w[1], 'destination'), f.bytes, { flag: 'wx' }); return { saved: w[1], bytes: f.bytes.length, media_type: f.media_type }; }
    case 'settings': return board.settings;
    case 'set': return board.configure(Object.fromEntries(w.map(x => { const i = x.indexOf('='), k = x.slice(0, i), v = x.slice(i + 1), s = board.settings.find(y => y.key === k); return [i < 0 ? x : k, s?.type === 'integer' ? Number(v) : s?.type === 'boolean' ? (v === 'true' ? true : v === 'false' ? false : v) : v]; })), by);
    case 'unset': return board.configure(Object.fromEntries(w.map(k => [k, null])), by);
    case 'people': return board.host.members();
    case 'invite': return board.host.setMember(need1(w[0], 'email'), w[1]);
    case 'uninvite': return board.host.removeMember(need1(w[0], 'email'));
    case 'delete-board': if (flags.confirm !== 'delete') throw new Error('This deletes every note, change and file. Add --confirm delete.'); return board.host.deleteBoard();
    default: throw new Error('No command ' + cmd + '. See help.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2)).then(r => {
    if (r && r.state && r.run) r = { state: r.state, uid: r.uid, code: r.code, message: r.message, ...(r.error?.theirs ? { theirs: r.error.theirs, latest: r.error.latest } : {}), run: r.run };
    console.log(typeof r === 'string' ? r : JSON.stringify(r, null, 1));
    if (r && r.state === 'stopped') process.exitCode = 1;
    if (r && r.state === 'waiting') process.exitCode = 2;
  }, e => { console.error(JSON.stringify({ error: e.code || 'failed', message: e.message })); process.exitCode = 1; });
}
