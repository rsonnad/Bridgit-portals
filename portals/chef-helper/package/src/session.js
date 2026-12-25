// Reads the applet's rows and says where the work stands. Pure: rows and the clock in, state out. The page, the web
// host and the agent client all use this, so they always agree.
// A row is {id, at (ms), values}. Tables: photos, ingredients, activity (kinds settings, observation, tip, event, problem).
var Session = (function () {
  'use strict';
  var O = typeof Orchestration !== 'undefined' ? Orchestration : require('./orchestration.js');
  var LABELS = {}; O.SESSION.states.forEach(function (s) { LABELS[s.id] = s; });
  // Newest first. Row ids rise with time on the phone, so they settle rows written in the same millisecond.
  function byAge(a, b) { return b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0); }
  function newest(rows) { return rows.slice().sort(byAge); }
  function kind(rows, k) { return rows.filter(function (r) { return r.values.kind === k; }); }
  function settings(rows) { return newest(kind(rows.activity || [], 'settings'))[0] || null; }
  function active(row, now) {
    var v = row && row.values; if (!v || v.watching !== true || !(v.started_at > 0)) return false;
    var age = now - v.started_at; return age >= 0 && age < O.SESSION_MS;
  }
  function goals(text) { return String(text || '').split(';').map(function (g) { return g.trim(); }).filter(Boolean); }
  function isCheck(r) { return r.values.kind === 'observation' || r.values.kind === 'tip'; }

  /** A photo's reading state: new, queued, reading, interrupted, failed or done. */
  function photoState(r, now) {
    var s = r.values.status || 'new';
    if (s !== 'reading') return s;
    var t = Date.parse(r.values.read_at);
    return !(t > 0) || now - t > O.READ_LIMIT_MS ? 'interrupted' : 'reading';
  }

  function current(rows, now, topology) {
    var activity = rows.activity || [], row = settings(rows), v = row ? row.values : {}, on = active(row, now), since = v.started_at || 0;
    var mine = newest(activity.filter(function (r) { return r.values.kind !== 'settings' && r.at >= since; }));
    var checks = mine.filter(isCheck), last = on ? checks[0] || null : null, problem = on ? kind(mine, 'problem')[0] || null : null;
    var fresh = !!last && now - last.at <= O.STALE_MS;
    var state = on ? (fresh ? (last.values.cooking ? 'cooking' : 'waiting') : now - Math.max(since, last ? last.at : 0) <= O.STALE_MS ? 'starting' : 'stalled')
      : v.watching === true ? 'expired' : topology && !topology.ready ? 'blocked' : 'ready';
    var tip = newest(kind(activity, 'tip'))[0] || null;
    return {
      state: state, label: LABELS[state].label, means: LABELS[state].means, on: on,
      settings_id: row ? row.id : null, goals: goals(v.goals), camera: v.camera === 'front' ? 'front' : 'rear', muted: v.muted === true,
      started_at: on ? since : null, ends_at: on ? since + O.SESSION_MS : null,
      last_check: last ? { at: last.at, cooking: last.values.cooking === true, action: last.values.action || '', tip: last.values.tip || '' } : null,
      last_problem: problem && (!last || problem.at > last.at) ? { at: problem.at, text: problem.values.action || '' } : null,
      last_tip: tip ? { at: tip.at, text: tip.values.tip || '' } : null,
      blockers: topology ? topology.blockers : []
    };
  }

  function kitchen(rows, now) {
    var n = { photos: 0, new: 0, queued: 0, reading: 0, interrupted: 0, failed: 0, done: 0 };
    (rows.photos || []).forEach(function (r) { n.photos++; var s = photoState(r, now); n[s] = (n[s] || 0) + 1; });
    n.unread = n.new + n.interrupted + n.failed; n.ingredients = (rows.ingredients || []).length;
    return n;
  }

  /** Where each flow stands: idle, on, busy or trouble, with a line that says why, and a mark per step of the current check. */
  function flows(rows, now, topology) {
    var s = current(rows, now, topology), k = kitchen(rows, now), marks = {};
    var stages = ['gate', 'capture', 'analyse', 'record', 'speak'];
    stages.forEach(function (id) { marks[id] = 'idle'; });
    if (s.on) {
      marks.gate = 'ok';
      if (s.state === 'cooking' || s.state === 'waiting') {
        marks.capture = marks.analyse = marks.record = 'ok';
        marks.speak = s.last_check.tip ? (s.muted ? 'muted' : 'ok') : 'none';
      } else if (s.state === 'stalled') { marks.capture = 'trouble'; marks.analyse = 'trouble'; }
      else marks.capture = 'busy';
    }
    var trouble = k.failed + k.interrupted;
    var status = {
      watch: !s.on ? ['idle', 'Starts with a session.'] : s.state === 'stalled' ? ['trouble', s.last_problem ? s.last_problem.text : 'No check has come back lately. It keeps trying.'] : ['on', 'Checking every ' + O.CHECK_MS / 1000 + ' seconds.'],
      read: k.reading ? ['busy', 'Reading ' + k.reading + (k.reading === 1 ? ' photo.' : ' photos.')] : trouble ? ['trouble', trouble + (trouble === 1 ? ' photo was not read. Read it again.' : ' photos were not read. Read them again.')]
        : k.new ? ['idle', k.new + (k.new === 1 ? ' photo is' : ' photos are') + ' waiting for you to start it.'] : ['idle', k.photos ? 'Every photo is read.' : 'No photos yet.'],
      queue: k.queued ? ['on', k.queued + (k.queued === 1 ? ' photo' : ' photos') + ' in the queue.'] : ['idle', 'Nothing queued.'],
      close: s.state === 'expired' ? ['busy', 'Closing the session.'] : ['idle', s.on ? 'Ends the session after one hour.' : 'No open session.']
    };
    return O.FLOWS.map(function (f) {
      return { id: f.id, name: f.name, trigger: f.trigger.says, state: status[f.id][0], why: status[f.id][1],
        stages: f.id === 'watch' ? f.steps[0].stages.map(function (x) { return { id: x.id, label: x.label, runs_on: x.runs_on, mark: marks[x.id] }; }) : null };
    });
  }

  /** Past and current sessions, newest first, from the rows still kept (7 days or 1,000 rows, whichever is less). */
  function history(rows, now) {
    var activity = newest(rows.activity || []).reverse();
    var starts = kind(activity, 'settings').filter(function (r) { return r.values.started_at > 0; });
    var latest = settings(rows);
    return starts.map(function (r, i) {
      var from = r.values.started_at, until = i + 1 < starts.length ? starts[i + 1].values.started_at : Infinity;
      var on = latest === r && active(r, now);
      var mine = activity.filter(function (x) { return x.values.kind !== 'settings' && x.at >= from && x.at < until && x.at < from + O.SESSION_MS + 600000; });
      var checks = mine.filter(isCheck), tips = kind(mine, 'tip').filter(function (x) { return x.values.tip; });
      var end = kind(mine, 'event').filter(function (x) { return /^Session ended/.test(x.values.action || ''); })[0];
      var last = mine.length ? mine[mine.length - 1].at : from;
      return { id: r.id, on: on, started_at: from, ended_at: on ? null : Math.min(end ? end.at : last, from + O.SESSION_MS), goals: goals(r.values.goals),
        how: on ? 'Still going' : end ? end.values.action : r.values.watching ? O.EXPIRED : 'Session ended',
        checks: checks.length, cooking_checks: checks.filter(function (x) { return x.values.cooking === true; }).length, problems: kind(mine, 'problem').length,
        tips: tips.map(function (x) { return { at: x.at, text: x.values.tip, action: x.values.action || '' }; }).reverse() };
    }).reverse();
  }
  return { settings: settings, active: active, goals: goals, photoState: photoState, current: current, kitchen: kitchen, flows: flows, history: history };
})();
if (typeof module !== 'undefined') module.exports = Session;
