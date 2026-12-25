#!/usr/bin/env node
// The managing agent's command line: the same rules, flows and records as the page. Prints JSON.
// Needs a session the owner authorized: BRIDGIT_SESSION_FILE (a file holding it) or BRIDGIT_SESSION.
// It is sent only to BRIDGIT_API and never printed.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url), src = n => require('../package/src/' + n);
const Registry = globalThis.Registry = src('registry.js'), Flow = globalThis.Flow = src('flow.js');
const Applet = src('applet.js'), WebHost = src('host-web.js');
const HELP = `node registry.mjs <command>
  status                         counts, problems, waiting changes, last run of each step
  get [kind [id]]                the registry, one kind (types, groups, endpoints, subscriptions) or one item
  activity | devices | routes | checks | changes
  plan put <kind> <id> <json>    what a change would do; saves nothing    (also: plan delete <kind> <id>)
  propose put <kind> <id> <json> [--reason text]                          (also: propose delete <kind> <id>)
  show <uid>                     a waiting change, its effect and its approval code
  approve <uid> --code <code>    after the owner has seen "show" and said yes; applies and reads back
  decline <uid> | withdraw <uid> [--reason text]
  settings | set <name> <json>
  describe                       flows, topology, settings and limits`;

const code = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
export async function run(argv, { session, api: base = 'https://bridgit-feedback.bridgit-app.workers.dev', fetch: f = fetch }) {
  const { positionals: [cmd, ...a], values: o } = parseArgs({ args: argv, allowPositionals: true, options: { reason: { type: 'string' }, code: { type: 'string' } } });
  if (!cmd || cmd === 'help') return HELP;
  const applet = Applet.create(WebHost.create({ registry: base, shared: base, session: () => session, fetch: (u, i) => f(u, i) }));
  if (cmd === 'describe') return applet.describe();
  const change = () => {
    const [op, kind, id, value] = a;
    if (!['put', 'delete'].includes(op) || !kind || !id || (op === 'put') !== (value !== undefined)) throw new Error('Use: put <kind> <id> <json>, or delete <kind> <id>.');
    let v; try { v = value && JSON.parse(value); } catch { throw new Error('The value is not valid JSON.'); }
    return { op, kind, id, value: v, reason: o.reason };
  };
  await applet.check('An agent called ' + cmd);
  const s = applet.state;
  if (!s.registry) throw Object.assign(new Error(s.error), { trace: s.traces.check });
  const saved = s.shared.ok ? { saved: true } : { saved: false, saved_error: s.shared.error };
  const one = uid => { const c = s.changes.find(x => x.uid === uid); if (!c) throw new Error('No change ' + uid + '.'); return c; };
  switch (cmd) {
    case 'status': return { revision: s.registry.revision, ...applet.summary(), needs_attention: s.problems, waiting: s.changes.filter(c => Applet.OPEN.includes(c.state)), ...saved, check: s.traces.check };
    case 'get': { const m = a[0] ? s.registry[a[0]] : s.registry; const v = a[1] ? m?.[a[1]] : m; if (v == null) throw new Error('Nothing there.'); return { revision: s.registry.revision, value: v }; }
    case 'activity': if (!s.history) throw new Error('Activity could not be read.'); return Registry.activity(s.history, s.registry, Date.now());
    case 'devices': if (!s.devices) throw new Error('Devices could not be read.'); return s.devices;
    case 'routes': return Registry.routes(s.registry);
    case 'checks': case 'changes': case 'settings': return { [cmd]: s[cmd], ...saved };
    case 'plan': return applet.plan(change());
    case 'propose': {
      const c = change();
      // A change kept only in this process would be lost when it ends.
      if (!s.shared.ok) throw new Error('Proposals cannot be saved: ' + s.shared.error);
      const r = await applet.propose(c, 'An agent proposed it');
      if (r.change.local) throw new Error('The proposal was not saved: ' + applet.state.shared.error);
      return { change: r.change, plan: r.plan, code: code(r.seen) };
    }
    case 'show': { const c = one(a[0]); return { change: c, plan: applet.plan(c), code: code(applet.seen(c.uid)) }; }
    case 'approve': {
      const c = one(a[0]), seen = applet.seen(c.uid);
      if (!o.code || o.code !== code(seen)) throw new Error('The code does not match this change and its effect. Run show, ask the owner, then approve with that code.');
      return { change: await applet.approve(c.uid, seen), revision: applet.state.registry.revision, trace: applet.state.traces.change };
    }
    case 'decline': case 'withdraw': return { change: await applet[cmd](one(a[0]).uid, o.reason) };
    case 'set': { let v; try { v = JSON.parse(a[1]); } catch { throw new Error('Give the value as JSON, for example 60, true or "activity".'); } return { settings: await applet.set(a[0], v) }; }
    default: throw new Error('Unknown command ' + cmd + '. Run help.');
  }
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  try {
    const file = process.env.BRIDGIT_SESSION_FILE;
    const session = (file ? readFileSync(file, 'utf8') : process.env.BRIDGIT_SESSION || '').trim();
    const out = await run(process.argv.slice(2), { session, ...(process.env.BRIDGIT_API ? { api: process.env.BRIDGIT_API } : {}) });
    console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 1));
  } catch (e) {
    console.error(JSON.stringify({ error: e.code || 'failed', message: e.message, ...(e.errors ? { errors: e.errors } : {}) }, null, 1));
    process.exitCode = 1;
  }
}
