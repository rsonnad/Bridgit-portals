// Runs the board's orchestration. flows.json is the definition: what starts each flow, its steps in order, what a step
// needs, what a failure does and what is kept. The Setup tab draws it and the agent API returns it; it is also in the
// package as ui.orchestration. A step without a handler, or a handler without a step, is an error.
//   on_failure  stop      the flow ends, nothing later runs, the reason is shown
//               wait      the change stays in "waiting" and is sent again with the same id
//               continue  the failure is recorded and the flow goes on
// runs: "app" marks what the Bridgit app does by itself; it is described here and not run by the board.
var Flows = (function (LIST) {
  'use strict';
  function get(id) { return LIST.filter(function (f) { return f.id === id; })[0] || null; }

  // Runs a declared flow. handlers: {step id: async (ctx) => detail | {skip: reason}}. Returns the run record;
  // run.error is the error that stopped it, or that left the change waiting.
  function runner(o) {
    var now = (o && o.now) || Date.now, max = (o && o.keep) || 30, runs = [], n = 0;
    async function run(id, trigger, handlers, ctx) {
      var flow = get(id);
      if (!flow || flow.runs !== 'board') throw new Error('No flow ' + id + ' to run here.');
      var ids = flow.steps.map(function (s) { return s.id; });
      ids.forEach(function (s) { if (typeof handlers[s] !== 'function') throw new Error(id + '.' + s + ' has no handler.'); });
      Object.keys(handlers).forEach(function (s) { if (ids.indexOf(s) < 0) throw new Error(id + ' declares no step ' + s + '.'); });
      var rec = { n: ++n, flow: id, trigger: trigger, started_at: now(), state: 'running', steps: ids.map(function (s) { return { id: s, state: 'pending' }; }) }, error = null;
      runs.unshift(rec); runs.length = Math.min(runs.length, max);
      for (var i = 0; i < flow.steps.length; i++) {
        var step = flow.steps[i], out = rec.steps[i], t = now();
        out.state = 'running';
        try {
          var r = await handlers[step.id](ctx || {});
          if (r && r.skip) { out.state = 'skipped'; out.why = r.skip; } else out.state = 'done';
        } catch (e) {
          out.state = 'failed'; out.code = e.code || null; out.why = e.message;
          if (step.on_failure !== 'continue') {
            error = e;
            rec.state = step.on_failure === 'wait' && !e.refused ? 'waiting' : 'stopped';
          } else rec.partial = e.message;
        }
        out.ms = now() - t;
        if (error) break;
      }
      if (!error) rec.state = 'done';
      rec.steps.forEach(function (s) { if (s.state === 'pending') s.state = 'not_run'; });
      rec.ended_at = now();
      Object.defineProperty(rec, 'error', { value: error, enumerable: false, configurable: true });
      return rec;
    }
    return { run: run, runs: function () { return runs.slice(); } };
  }
  return { LIST: LIST, get: get, runner: runner };
})(typeof PAGE !== 'undefined' ? PAGE.orchestration || [] : require('./flows.json'));
if (typeof module !== 'undefined') module.exports = Flows;
