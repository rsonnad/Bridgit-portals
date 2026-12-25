// Runs the declared steps. A step starts when every step it needs has ended; steps that need the same thing run
// side by side. The declaration decides what a failure does, so what the screen shows is what happens.
var Engine = (function () {
  'use strict';
  function policy(step, config) { var f = step.on_failure; return f && f.setting ? config[f.setting] : f; }
  // ctx: config, handlers, out, skip(step) -> reason, alive() throws once the run is stopped, mark(id, state, note)
  function run(steps, ctx) {
    var jobs = {};
    steps.forEach(function (s) {
      jobs[s.id] = (async function () {
        await Promise.all((s.needs || []).map(function (n) { return jobs[n]; }));
        ctx.alive();
        var why = ctx.skip(s);
        if (why) { ctx.mark(s.id, 'skipped', why); return; }
        ctx.mark(s.id, 'running');
        try {
          var v = await ctx.handlers[s.id](s);
          ctx.alive();
          ctx.out[s.id] = v;
          ctx.mark(s.id, 'done', v && v.note);
        } catch (e) {
          ctx.alive();
          ctx.mark(s.id, 'failed', e.message);
          if (policy(s, ctx.config) !== 'continue') throw e;
        }
      })();
      jobs[s.id].catch(function () {});
    });
    return Promise.all(steps.map(function (s) { return jobs[s.id]; }));
  }
  return { run: run, policy: policy };
})();
if (typeof module !== 'undefined') module.exports = Engine;
