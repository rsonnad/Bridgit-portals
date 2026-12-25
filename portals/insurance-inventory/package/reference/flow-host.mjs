// A small executable reference of what the phone does with this package's flows, for the tests: fills {"$input"},
// runs the steps in order (lookup, service appraise, record with for_each, update), applies only_if, and runs a card
// button's batch. It follows the published step contract (bridgit.cc/applets/authoring/workflow-steps.md):
//   a failed paid call ends the run, so no later step can record it; paid_cap and the budget codes stop the batch.
// It is not the phone's engine. The offline validator checks the package itself; see ../../README.md.
const STOPPING = ['budget_reached', 'applet_budget', 'paid_cap'];
const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? null : v[k] ?? null), o);
const same = (a, b) => (a == null || b == null ? a == null && b == null : typeof a === 'number' && typeof b === 'number' ? a === b : String(a).trim().toLowerCase() === String(b).trim().toLowerCase());
export const fail = (code, message = code) => Object.assign(new Error(message), { code });

export function fill(v, config) {
  if (Array.isArray(v)) return v.map(x => fill(x, config));
  if (v === null || typeof v !== 'object') return v;
  if ('$input' in v) return config[v.$input];
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, config)]));
}

export function holds(c, scope) {
  if (c.all) return c.all.every(x => holds(x, scope));
  if (c.any) return c.any.some(x => holds(x, scope));
  const v = c.step ? get(scope.steps, c.step) : c.trigger ? get(scope.trigger, c.trigger) : get(scope.item, c.item);
  if ('exists' in c) return (v !== null) === c.exists;
  if ('is' in c) return same(v, c.is);
  if ('is_not' in c) return v !== null && !same(v, c.is_not);
  if ('below' in c) return typeof v === 'number' && v < c.below;
  throw fail('invalid_workflow', 'test not used by this package');
}

/** One device: its tables (rows oldest first), the applet's settings and the appraisal service it calls. */
export function device(pkg, { config = {}, appraise, now = () => '2026-12-24T18:00:00Z' } = {}) {
  const settings = { ...pkg.defaults, ...config };
  const rows = Object.fromEntries(pkg.processing.tables.map(t => [t.id, []]));
  const columns = Object.fromEntries(pkg.processing.tables.map(t => [t.id, t.columns]));
  let next = 0, paid = 0;
  const check = (table, set) => { for (const k of Object.keys(set)) if (!columns[table]?.[k]) throw fail('invalid_row', `${table} has no column ${k}`); };
  const add = (table, row) => { check(table, row); const r = { id: 'r' + ++next, ...row }; rows[table].push(r); return r; };

  async function run(id, args = {}) {
    const flow = fill(pkg.processing.flows.find(f => f.id === id), settings);
    const takes = Object.keys(flow.trigger.with ?? {});
    for (const k of Object.keys(args)) if (!takes.includes(k)) throw fail('bad_with', k);
    const scope = { steps: {}, trigger: { at: now(), with: Object.fromEntries(takes.map(k => [k, args[k] ?? null])) } };
    const value = (v, item) => (v === null || typeof v !== 'object' ? v : '$item' in v ? get(item, v.$item) : '$step' in v ? get(scope.steps, v.$step) : get(scope.trigger, v.$trigger));
    const cells = (o, item) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, value(v, item)]));
    const log = [];
    for (const s of flow.steps) {
      if (s.only_if && !holds(s.only_if, scope)) { log.push([s.id, 'skipped']); continue; }
      try {
        let out = {};
        if (s.type === 'lookup') { const found = rows[s.table].slice(-(s.limit ?? 1)).reverse(); out = { rows: found, row: found[0] ?? null, count: rows[s.table].length }; }
        else if (s.type === 'record') { const list = s.for_each ? value(s.for_each) : [null]; out = { count: list.map(item => add(s.table, cells(s.row, item))).length }; }
        else if (s.type === 'update') {
          const r = rows[s.table].find(x => x.id === value(s.row)); if (!r) throw fail('row_not_found');
          const set = cells(s.set); check(s.table, set); Object.assign(r, set);
        } else if (s.type === 'service') {
          if (paid >= flow.max_paid_per_day) throw fail('paid_cap');
          paid++; const a = await appraise({ photo: value(s.photo), max_items: s.max_items }); out = { ...a, count: a.items.length };
        } else throw fail('invalid_workflow', s.type);
        scope.steps[s.id] = out; log.push([s.id, 'ok']);
      } catch (e) { if (!e.code) throw e; log.push([s.id, 'failed']); return { status: 'failed', error: e.code, log }; }
    }
    return { status: 'completed', log };
  }

  const buttons = pkg.ui.card.pieces.filter(p => p.type === 'buttons').flatMap(p => p.items);
  return {
    rows, settings, run,
    /** The camera screen after a photo button: one row a shot. */
    shoot(button, photo) {
      const c = fill(buttons.find(b => b.id === button).do.camera, settings);
      return add(c.table, { ...c.row, [c.photo]: photo, taken_at: now() });
    },
    async press(button) {
      const d = buttons.find(b => b.id === button).do;
      if (!d.for_each) return run(d.flow.$flow);
      const list = rows[pkg.ui.card.sources[d.for_each.$source].table].filter(item => holds(d.only_if, { item })).slice(0, d.max);
      const out = { total: list.length, done: 0, failed: 0, stop_reason: null };
      for (const item of list) {
        const r = await run(d.flow.$flow, Object.fromEntries(Object.entries(d.with).map(([k, v]) => [k, get(item, v.$item)])));
        if (r.status === 'completed') out.done++; else out.failed++;
        if (STOPPING.includes(r.error)) { out.stop_reason = r.error; break; }
      }
      return out;
    },
  };
}
