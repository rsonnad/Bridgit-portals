// Runs a package flow the way the two hosts do, for tests. Where they differ (client repo, main, Dec 2026):
//   android  WorkflowEngine/FlowSteps: a missing $step or $trigger reads as null; the trigger always has type and at.
//   apple    FlowRuntime.swift: a missing $step or $trigger ends the run; a button flow starts with an empty trigger.
import { fill } from './src/definition.mjs';

const lookup = (o, path) => path.split('.').reduce((v, k) => v?.[k], o) ?? undefined;

export function run(pkg, flowId, { host = 'android', config = {}, trigger = {}, camera = true, answers = {}, storageFull = false } = {}) {
  const c = { ...pkg.defaults, ...config }, flow = fill(pkg.processing.flows.find(f => f.id === flowId), c);
  const trig = host === 'android' ? { type: flow.trigger.type, at: '2026-12-24T18:00:00Z', ...trigger } : {};
  const results = {}, tables = Object.fromEntries((pkg.processing.tables ?? []).map(t => [t.id, []])), notices = [], asked = [], shots = [];
  const holds = x => {
    if (x.all) return x.all.every(holds);
    const v = 'step' in x ? lookup(results, x.step) : lookup(trig, x.trigger);
    if ('exists' in x) return (v !== undefined) === x.exists;
    if (v === undefined) return false;
    if ('is' in x) return v === x.is;
    if ('at_least' in x) return v >= x.at_least;
    throw new Error('Unknown test ' + JSON.stringify(x));
  };
  const read = v => {
    if (Array.isArray(v)) return v.map(read);
    if (!v || typeof v !== 'object') return v;
    const [k] = Object.keys(v);
    if (k !== '$step' && k !== '$trigger') return Object.fromEntries(Object.entries(v).map(([a, b]) => [a, read(b)]));
    const got = lookup(k === '$step' ? results : trig, v[k]);
    if (got === undefined && host === 'apple') throw new Error('Missing applet reference: ' + v[k]);
    return got ?? null;
  };
  const out = { tables, notices, asked, shots, results, ran: false };
  if (flow.only_if && !holds(flow.only_if)) return out;
  out.ran = true;
  const perform = {
    photo: s => { shots.push(s); if (!camera) throw new Error('camera'); return { photo: 'ref:1', taken_at: 1, camera: s.camera }; },
    ask_model: s => { asked.push(s); if (!answers) throw new Error('model'); return { answers: { ...answers }, confidence: { activity: 0.9 } }; },
    record: s => {
      const t = pkg.processing.tables.find(x => x.id === s.table), row = checked(t, s.row);
      if (storageFull && s.table === 'photos') throw new Error('storage_full');
      tables[s.table].push({ id: `r${tables[s.table].length + 1}`, ...row });
      return { row_id: tables[s.table].at(-1).id };
    },
    update: s => { Object.assign(tables[s.table].find(r => r.id === s.row), checked(pkg.processing.tables.find(x => x.id === s.table), s.set)); return { row_id: s.row }; },
    notice: s => { notices.push(s.title); return {}; },
  };
  const checked = (t, row) => {
    for (const [k, v] of Object.entries(row)) {
      const col = t.columns[k];
      if (!col) throw new Error(`No column ${k} in ${t.id}`);
      if (v !== null && col.type === 'choice' && !col.options.includes(v)) throw new Error(`${k}: ${v} isn't an option`);
      if (v !== null && col.type === 'number' && typeof v !== 'number') throw new Error(`${k} isn't a number`);
    }
    return row;
  };
  for (const s of flow.steps) {
    if (s.only_if && !holds(s.only_if)) continue;
    const { only_if, on_error, ...rest } = s;
    const args = read(rest); // reference problems end the run on both hosts' rules, whatever on_error says
    try { const r = perform[s.type](args); if (s.id) results[s.id] = r; } catch (e) { if (on_error !== 'skip') throw e; }
  }
  return out;
}
