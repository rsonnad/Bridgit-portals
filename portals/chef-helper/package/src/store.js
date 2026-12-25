// Chef's Helper actions, the same for the page and for an agent. The host adapter supplies the transport:
//   kind, can {start, photograph, scan}, list(table) → rows {id, at, values}, facts() → what topology.resolve takes,
//   add(table, values) → row, update(table, id, set) → {queued?: true}, remove(table, id), press(button)
// A change counts as done only after the rows are read back. From another device it is queued for the phone instead,
// and the result says so.
var Chef = (function () {
  'use strict';
  var O = typeof Orchestration !== 'undefined' ? Orchestration : require('./orchestration.js');
  var T = typeof Topology !== 'undefined' ? Topology : require('./topology.js');
  var S = typeof Session !== 'undefined' ? Session : require('./session.js');
  var TABLES = ['photos', 'ingredients', 'activity'], AREAS = ['Fridge', 'Cupboard', 'Spices'], MAX_GOALS = 1000, MAX_QUEUE = 20;
  var GOALS = ['Exotic tastes', 'more protein', 'lots of fiber', 'no gluten', 'vegan', 'vegan alternatives'];

  function goalText(v) {
    var list = (Array.isArray(v) ? v : S.goals(v)).map(function (g) {
      if (typeof g !== 'string') throw new Error('Each goal must be text.');
      return g.replace(/;/g, ',').trim();
    }).filter(Boolean);
    var text = list.filter(function (g, i) { return list.indexOf(g) === i; }).join('; ');
    if (text.length > MAX_GOALS) throw new Error('Goals are at most ' + MAX_GOALS + ' characters together.');
    return text;
  }
  function cleanSettings(o) {
    var out = {};
    Object.keys(o || {}).forEach(function (k) {
      if (k === 'goals') out.goals = goalText(o.goals);
      else if (k === 'camera') { if (['rear', 'front'].indexOf(o.camera) < 0) throw new Error('camera must be rear or front.'); out.camera = o.camera; }
      else if (k === 'muted') { if (typeof o.muted !== 'boolean') throw new Error('muted must be true or false.'); out.muted = o.muted; }
      else throw new Error('There is no setting ' + k + '. Settings: goals, camera, muted.');
    });
    return out;
  }
  function count(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

  function create(host, clock) {
    var now = clock || Date.now, rows = { photos: [], ingredients: [], activity: [] }, facts = {}, loaded = false, chain = Promise.resolve();

    function topology() {
      // What the rows themselves prove: a fresh check needed the camera and the hosted analysis, so both work.
      var s = S.current(rows, now()), f = Object.assign({ camera: s.camera }, facts);
      if (s.state === 'cooking' || s.state === 'waiting') {
        f.analysis = f.analysis || { ok: true, at: s.last_check.at };
        f.phone = Object.assign({}, f.phone, { camera: 'present' });
      }
      if (!f.analysis && s.state === 'stalled') f.analysis = { ok: false, why: s.last_problem ? s.last_problem.text : 'No check has come back lately.' };
      return T.resolve(f);
    }
    function snapshot() {
      var t = topology(), at = now();
      return { at: at, session: S.current(rows, at, t), kitchen: S.kitchen(rows, at), flows: S.flows(rows, at, t), topology: t };
    }
    async function load() {
      var got = await Promise.all(TABLES.map(function (t) { return host.list(t); }).concat([host.facts().catch(function () { return {}; })]));
      TABLES.forEach(function (t, i) { rows[t] = got[i]; });
      facts = got[3] || {}; loaded = true;
      return snapshot();
    }
    // One change at a time, so a mute can never undo a stop.
    function change(fn) {
      var p = chain.catch(function () {}).then(async function () { if (!loaded) await load(); return fn(); });
      chain = p;
      return p;
    }
    function done(message) { return { queued: false, message: message, state: snapshot() }; }
    function sent(message) { return { queued: true, message: message, state: snapshot() }; }
    function local(what) { if (!host.can.start) throw new Error(what + ' has to happen on the cooking phone. Open Chef’s Helper there.'); }
    async function update(table, id, set) { return !!((await host.update(table, id, set)) || {}).queued; }
    function openSessions() {
      return rows.activity.filter(function (r) { return r.values.kind === 'settings' && r.values.watching === true; }).sort(function (a, b) { return b.at - a.at; });
    }

    async function configure(o) {
      var set = cleanSettings(o);
      if (!Object.keys(set).length) throw new Error('Nothing to change. Settings: goals, camera, muted.');
      var row = S.settings(rows);
      if (row) { if (await update('activity', row.id, set)) return sent('Sent. The phone applies it at its next check-in.'); }
      else {
        local('The first setup');
        await host.add('activity', Object.assign({ kind: 'settings', goals: '', watching: false, muted: false, started_at: 0, camera: 'rear' }, set));
      }
      await load();
      var v = (S.settings(rows) || { values: {} }).values;
      Object.keys(set).forEach(function (k) { if ((v[k] == null ? '' : v[k]) !== set[k]) throw new Error('Not saved: the phone still has the old ' + k + '.'); });
      return done('Saved.');
    }

    async function start(o) {
      local('Starting a session');
      var set = cleanSettings(o);
      await load();
      var t = topology();
      if (!t.ready) throw new Error('Can’t start. ' + t.blockers.map(function (b) { return b.label + ': ' + b.why; }).join(' '));
      if (S.active(S.settings(rows), now())) return Object.keys(set).length ? configure(set) : done('Already watching.');
      var old = (S.settings(rows) || { values: {} }).values;
      // Open the row first, then date the session by the phone's own clock: an agent's clock may be off, and a start
      // in the future would capture nothing.
      var row = await host.add('activity', Object.assign({ kind: 'settings', goals: old.goals || '', camera: old.camera || 'rear', muted: old.muted === true, watching: false, started_at: 0 }, set));
      if (!(row && row.id && row.at > 0)) throw new Error('The phone didn’t confirm the new session. Nothing was started.');
      await update('activity', row.id, { watching: true, started_at: row.at });
      await host.add('activity', { kind: 'event', action: 'Session started' }).catch(function () {}); // history only; the session is on
      await load();
      var s = S.settings(rows);
      if (!s || s.id !== row.id || s.values.watching !== true) throw new Error('Not started: the phone didn’t keep the new session.');
      return done('Watching. The session ends by itself after one hour.');
    }

    async function stop() {
      await load();
      var open = openSessions(), queued = false;
      if (!open.length) return done('No session is running.');
      for (var i = 0; i < open.length; i++) queued = await update('activity', open[i].id, { watching: false }) || queued;
      if (queued) return sent('Stop sent. The phone stops at its next check-in, usually within a minute.');
      if (host.can.start) await host.add('activity', { kind: 'event', action: 'Session ended: stopped' }).catch(function () {});
      await load();
      if (openSessions().length) throw new Error('Not stopped: the phone still shows a session. Try again.');
      return done('Stopped. Nothing more is captured.');
    }

    async function read(ids) {
      await load();
      var at = now(), open = rows.photos.filter(function (r) { return ['new', 'failed', 'interrupted'].indexOf(S.photoState(r, at)) >= 0; });
      if (ids) {
        ids.forEach(function (id) { if (!open.some(function (r) { return r.id === id; })) throw new Error('Photo ' + id + ' isn’t waiting to be read.'); });
        open = open.filter(function (r) { return ids.indexOf(r.id) >= 0; });
      }
      if (!open.length) return done('Every photo is read or on its way.');
      if (host.can.scan && !ids) { var r = await host.press('scan'); await load(); return done(r && r.message || 'Reading your kitchen photos.'); }
      var batch = open.slice(0, MAX_QUEUE), queued = false;
      for (var i = 0; i < batch.length; i++) queued = await update('photos', batch[i].id, { status: 'queued' }) || queued;
      if (!queued) await load();
      var words = count(batch.length, 'photo') + (open.length > batch.length ? ' of ' + open.length : '');
      return queued ? sent('Asked the phone to read ' + words + '.') : done('Queued ' + words + '. The phone reads about two a minute.');
    }

    async function photograph(area) {
      if (AREAS.indexOf(area) < 0) throw new Error('area must be ' + AREAS.join(', ') + '.');
      if (!host.can.photograph) throw new Error('Take kitchen photos on the cooking phone.');
      await host.press({ Fridge: 'fridge', Cupboard: 'cupboards', Spices: 'spices' }[area]);
      return done('Opening the camera.');
    }

    function ingredient(id) { if (!rows.ingredients.some(function (r) { return r.id === id; })) throw new Error('That ingredient is gone.'); }
    async function correct(id, o) {
      ingredient(id);
      var set = {};
      if (o.label != null) { set.label = String(o.label).trim().slice(0, 80); if (!set.label) throw new Error('Give this ingredient a name.'); }
      if (o.category != null) { if (AREAS.indexOf(o.category) < 0) throw new Error('category must be ' + AREAS.join(', ') + '.'); set.category = o.category; }
      if (o.note != null) set.note = String(o.note).trim().slice(0, 160);
      if (!Object.keys(set).length) throw new Error('Nothing to change.');
      if (await update('ingredients', id, set)) return sent('Sent to the phone.');
      await load();
      return done('Saved.');
    }
    async function forget(id) {
      ingredient(id);
      if (((await host.remove('ingredients', id)) || {}).queued) return sent('Sent to the phone.');
      await load();
      return done('Removed.');
    }

    return {
      host: host, load: load, snapshot: snapshot, topology: topology,
      get rows() { return rows; },
      history: function () { return S.history(rows, now()); },
      photos: function () {
        return rows.photos.slice().sort(function (a, b) { return b.at - a.at; }).map(function (r) {
          return { id: r.id, at: r.at, area: r.values.area || '', items: r.values.items, photo: r.values.photo || null, state: S.photoState(r, now()) };
        });
      },
      configure: function (o) { return change(function () { return configure(o); }); },
      start: function (o) { return change(function () { return start(o); }); },
      stop: function () { return change(stop); },
      mute: function (on) { return change(function () { return configure({ muted: on !== false }); }); },
      read: function (ids) { return change(function () { return read(ids); }); },
      photograph: function (area) { return change(function () { return photograph(area); }); },
      correct: function (id, o) { return change(function () { return correct(id, o); }); },
      forget: function (id) { return change(function () { return forget(id); }); }
    };
  }
  return { create: create, GOALS: GOALS, AREAS: AREAS, TABLES: TABLES };
})();
if (typeof module !== 'undefined') module.exports = Chef;
