// The applet: one API for the page and the managing agent (agent/registry.mjs).
// `host` does the network. The owner's approval covers exactly what was shown, never "whatever is stored".
var Applet = (function () {
  'use strict';
  var SETTINGS = {
    refresh_seconds: { type: 'integer', enum: [0, 30, 60, 300, 900], default: 60, label: 'Refresh every', help: 'Seconds, while the page is visible. 0 turns it off.' },
    activity_rows: { type: 'integer', minimum: 10, maximum: 100, default: 50, label: 'Activity rows', help: '10 to 100.' },
    quiet_after_hours: { type: 'integer', minimum: 1, maximum: 168, default: 72, label: 'Call a type quiet after', help: 'Hours without an event, up to 7 days.' },
    record_checks: { type: 'boolean', default: true, label: 'Keep a history of checks', help: 'One row each time something changes.' },
    default_view: { type: 'string', enum: ['overview', 'registry', 'activity', 'devices', 'setup'], default: 'overview', label: 'Open on', help: '' }
  };
  var OPEN = ['waiting', 'applying', 'unconfirmed'];

  function uuid() { return crypto.randomUUID(); }
  function fail(code, message) { var e = new Error(message); e.code = code; return e; }
  function defaults() { var o = {}; Object.keys(SETTINGS).forEach(function (k) { o[k] = SETTINGS[k].default; }); return o; }
  function settingUid(name) { return '00000000-0000-4000-8000-00000000000' + (Object.keys(SETTINGS).indexOf(name) + 1); }
  function settingError(name, v) {
    var s = Object.prototype.hasOwnProperty.call(SETTINGS, name) && SETTINGS[name];
    if (!s) return 'There is no setting ' + name + '.';
    if (s.type === 'integer' ? !Number.isSafeInteger(v) : typeof v !== s.type) return s.label + ' must be ' + (s.type === 'integer' ? 'a whole number' : s.type === 'boolean' ? 'on or off' : 'text') + '.';
    if (s.enum && s.enum.indexOf(v) < 0) return s.label + ' must be one of ' + s.enum.join(', ') + '.';
    if ((s.minimum !== undefined && v < s.minimum) || (s.maximum !== undefined && v > s.maximum)) return s.label + ' must be ' + s.minimum + ' to ' + s.maximum + '.';
    return null;
  }

  function create(host, o) {
    var now = (o && o.now) || Date.now, busy = {}, checking = null;
    var state = blank();
    function blank() {
      return { registry: null, history: null, devices: null, problems: [], settings: defaults(), changes: [], checks: [],
        shared: { ok: null, error: null }, read_at: null, old: false, signed_out: false, error: null, traces: {} };
    }
    function shared(fn) {
      return Promise.resolve().then(fn).then(function (v) { state.shared = { ok: true, error: null }; return v; },
        function (e) { state.shared = { ok: false, error: e.message }; throw e; });
    }
    function put(change) { state.changes = [change].concat(state.changes.filter(function (c) { return c.uid !== change.uid; })).sort(function (a, b) { return String(b.proposed_at).localeCompare(String(a.proposed_at)); }); }
    function find(uid) { var c = state.changes.filter(function (x) { return x.uid === uid; })[0]; if (!c) throw fail('not_found', 'That change is not here any more.'); return c; }
    // Save fields of a change. `strict` refuses if someone else edited it since it was shown.
    async function save(c, set, strict) {
      if (c.local) { put(Object.assign({}, c, set)); return; }
      var row = await shared(function () { return host.update('registry_changes', c.uid, set, strict ? c.revision : undefined); });
      put(fromRow(row));
    }
    function fromRow(r) {
      return { uid: r.uid, op: r.op, kind: r.kind, id: r.item, value: r.value == null ? undefined : r.value, reason: r.reason || '', state: r.state, outcome: r.outcome || '',
        base_revision: r.base_revision, result_revision: r.result_revision, proposed_at: r.proposed_at || '', decided_at: r.decided_at || null, by: r.created_by || '', revision: r.revision };
    }
    async function readRegistry() {
      try { state.registry = Registry.clean(await host.readRegistry()); state.read_at = now(); state.old = false; state.signed_out = false; }
      catch (e) {
        if (e.status === 401 || e.status === 403) { var t = state.traces; state = blank(); state.traces = t; state.signed_out = true; }
        throw e;
      }
      return state.registry;
    }
    function plan(c) { return Registry.plan(c, state.registry); }
    function summary() {
      var r = state.registry, n = {};
      Registry.KINDS.forEach(function (k) { n[k] = Registry.live(r[k]).length; });
      var bad = state.problems.filter(function (p) { return p.level === 'problem'; }).length;
      return { state: bad ? 'attention' : n.subscriptions ? 'ok' : 'empty', counts: n, problems: bad };
    }

    var checkSteps = {
      records: async function () {
        var got = await shared(function () { return Promise.all(['registry_settings', 'registry_changes', 'registry_checks'].map(host.rows)); });
        var s = defaults();
        got[0].forEach(function (r) { var v; try { v = JSON.parse(r.value); } catch (e) { return; } if (!settingError(r.name, v)) s[r.name] = v; });
        state.settings = s;
        var local = state.changes.filter(function (c) { return c.local; });
        state.changes = []; got[1].map(fromRow).concat(local).forEach(put);
        state.checks = got[2].sort(function (a, b) { return String(b.checked_at).localeCompare(String(a.checked_at)); });
        return got[1].length + ' changes, ' + got[2].length + ' checks';
      },
      registry: async function () { return 'Revision ' + (await readRegistry()).revision; },
      activity: async function () { try { state.history = await host.readHistory(); } catch (e) { state.history = null; throw e; } return state.history.length + ' entries'; },
      devices: async function () { try { state.devices = await host.readDevices(); } catch (e) { state.devices = null; throw e; } return state.devices.length + ' devices'; },
      assess: function () {
        state.problems = Registry.problems(state.registry, { devices: state.devices, seen: state.history && Registry.seen(state.history, state.settings.quiet_after_hours, now()) });
        return state.problems.length ? state.problems.length + ' found' : 'Nothing found';
      },
      settle: async function () {
        var n = 0, list = state.changes.filter(function (c) { return OPEN.indexOf(c.state) >= 0 && !busy[c.uid]; });
        for (var i = 0; i < list.length; i++) {
          var c = list[i], done = Registry.matches(c, state.registry);
          if (done) await save(c, { state: 'applied', outcome: 'In place at revision ' + state.registry.revision + '.', result_revision: state.registry.revision, decided_at: new Date(now()).toISOString() });
          else if (c.state !== 'waiting' && now() - Date.parse(c.decided_at || c.proposed_at) > 120000) await save(c, { state: 'waiting', outcome: 'The earlier attempt did not reach the registry.' });
          else continue;
          n++;
        }
        return n ? n + ' settled' : 'None';
      },
      record: async function () {
        if (!state.settings.record_checks) return 'Turned off';
        var s = summary(), list = state.problems.filter(function (p) { return p.code !== 'quiet'; }).map(function (p) { return p.code + ':' + p.id; });
        var mark = Registry.canonical([state.registry.revision, list]).slice(0, 2000);
        if (state.checks[0] && state.checks[0].mark === mark) return 'No change since the last check';
        var row = { uid: uuid(), checked_at: new Date(now()).toISOString(), revision_seen: state.registry.revision, state: s.state, problems: s.problems,
          types: s.counts.types, groups: s.counts.groups, endpoints: s.counts.endpoints, subscriptions: s.counts.subscriptions, mark: mark };
        state.checks.unshift(await shared(function () { return host.insert('registry_checks', row); }));
        return 'Saved';
      }
    };

    var changeSteps = {
      validate: function (x) {
        if (!state.registry) throw fail('no_registry', 'Read the registry first.');
        x.plan = plan(x.change);
        if (!x.plan.ok) { var e = fail('invalid', x.plan.errors[0].message); e.errors = x.plan.errors; throw e; }
        if (x.plan.noop) throw fail('noop', x.change.op === 'delete' ? 'There is no ' + Registry.LABEL[x.change.kind] + ' ' + x.change.id + '.' : 'The registry already has this.');
        return x.plan.effects.join(' ') || 'No side effects';
      },
      propose: async function (x) {
        var c = x.change, row = { uid: uuid(), op: c.op, kind: c.kind, item: c.id, reason: c.reason || '', state: 'waiting', base_revision: state.registry.revision, proposed_at: new Date(now()).toISOString() };
        if (c.op === 'put') row.value = c.value;
        try { x.saved = fromRow(await shared(function () { return host.insert('registry_changes', row); })); }
        catch (e) { x.saved = Object.assign(fromRow(row), { local: true, by: 'this page' }); put(x.saved); throw e; }
        put(x.saved); return 'Saved';
      },
      approve: async function (x) {
        if (x.change.state !== 'waiting') throw fail('not_waiting', 'This change is not waiting for a decision.');
        if (Registry.seenText(x.change, plan(x.change)) !== x.seen) throw fail('look_again', 'The change or its effect is different now. Look at it again.');
        // Strict: if the stored change was edited after it was shown, stop.
        try { await save(x.change, { state: 'applying', decided_at: new Date(now()).toISOString() }, true); }
        catch (e) { if (e.code === 'revision_conflict' || e.code === 'row_retired') throw fail('look_again', 'Someone else changed this proposal. Refresh and look again.'); }
        x.marked = true;
        return 'Approved';
      },
      recheck: async function (x) {
        await readRegistry();
        var p = plan(x.change);
        x.already = p.noop;
        if (!p.noop && (!p.ok || Registry.seenText(x.change, p) !== x.seen)) throw fail('look_again', p.ok ? 'The registry changed and so did the effect. Look at it again.' : p.errors[0].message);
        return 'Revision ' + state.registry.revision;
      },
      apply: async function (x) {
        if (x.already) return 'Already in place';
        try { await host.write(x.change.op, x.change.kind, x.change.id, state.registry.revision, x.change.value); return 'Sent'; }
        catch (e) {
          if (e.code === 'stale_revision') throw fail('look_again', 'The registry changed at the same moment. Look at it again.');
          if (e.status >= 400 && e.status < 500) throw e;
          x.unsure = e.message; return 'No clear answer; reading back';
        }
      },
      readback: async function (x) {
        try { await readRegistry(); } catch (e) { x.unread = true; throw fail('unconfirmed', 'Sent, but it could not be read back. The next check settles it.'); }
        if (!Registry.matches(x.change, state.registry)) throw fail('not_applied', 'The registry does not show this change' + (x.unsure ? ': ' + x.unsure : '') + '.');
        return 'Revision ' + state.registry.revision;
      },
      result: async function (x) {
        await save(find(x.change.uid), { state: 'applied', result_revision: state.registry.revision, outcome: 'Read back at revision ' + state.registry.revision + '.' });
        return 'Saved';
      }
    };

    async function check(trigger) {
      if (checking) return checking;
      checking = (async function () {
        var t = await Flow.run('check', checkSteps, {}, { trigger: trigger || 'Refresh' });
        state.traces.check = t;
        state.error = t.error ? t.error.message : null;
        state.old = !!t.error && !!state.registry;
        return state;
      })();
      try { return await checking; } finally { checking = null; }
    }
    async function propose(change, trigger) {
      var c = { op: change.op, kind: change.kind, id: change.id, value: change.op === 'put' ? change.value : undefined, reason: String(change.reason || '').slice(0, 500) };
      var x = { change: c }, t = await Flow.run('change', changeSteps, x, { until: 'propose', trigger: trigger || 'Proposed' });
      state.traces.change = t;
      if (!x.saved) throw t.error;
      return { change: x.saved, plan: x.plan, seen: Registry.seenText(x.saved, x.plan) };
    }
    async function approve(uid, seen) {
      if (busy[uid]) throw fail('busy', 'This change is already being sent.');
      busy[uid] = true;
      try {
        var prior = state.traces.change, x = { change: find(uid), seen: seen };
        if (!state.registry) await readRegistry();
        var t = await Flow.run('change', changeSteps, x, { from: 'approve', trace: prior && prior.uid === uid ? prior : null, trigger: 'Approved' });
        t.uid = uid; state.traces.change = t;
        if (t.error && x.marked) {
          var refused = t.error.status >= 400 && t.error.status < 500 && !state.signed_out && t.error.code !== 'read_only_site';
          var set = { state: x.unread ? 'unconfirmed' : refused ? 'failed' : 'waiting', outcome: t.error.message };
          await save(state.signed_out ? x.change : find(uid), set).catch(function () { });
        }
        if (t.error) throw t.error;
        return find(uid);
      } finally { delete busy[uid]; }
    }
    async function close(uid, to, why) {
      var c = find(uid);
      if (['waiting', 'failed'].indexOf(c.state) < 0 || busy[uid]) throw fail('not_waiting', 'This change is not waiting for a decision.');
      await save(c, { state: to, outcome: String(why || '').slice(0, 500), decided_at: new Date(now()).toISOString() }, true);
      return find(uid);
    }
    return {
      get state() { return state; },
      check: check, summary: summary, plan: plan, propose: propose, approve: approve,
      decline: function (uid, why) { return close(uid, 'declined', why); },
      withdraw: function (uid, why) { return close(uid, 'withdrawn', why); },
      seen: function (uid) { var c = find(uid); return Registry.seenText(c, plan(c)); },
      set: async function (name, v) {
        var bad = settingError(name, v), uid = settingUid(name);
        if (bad) throw fail('invalid_setting', bad);
        await shared(async function () {
          var set = { name: name, value: JSON.stringify(v) }, row = await host.insert('registry_settings', Object.assign({ uid: uid }, set));
          if (row.value !== set.value) await host.update('registry_settings', uid, set);
        });
        state.settings = Object.assign({}, state.settings); state.settings[name] = v;
        return state.settings;
      },
      describe: function () { return { applet: 'event-registry', settings: SETTINGS, values: state.settings, flows: Flow.DEFS, topology: Flow.TOPOLOGY, limits: Registry.LIMITS }; }
    };
  }
  return { SETTINGS: SETTINGS, OPEN: OPEN, defaults: defaults, settingError: settingError, create: create };
})();
if (typeof module !== 'undefined') module.exports = Applet;
