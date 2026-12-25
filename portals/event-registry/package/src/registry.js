// Event Registry rules: no network and no page. It mirrors the account service's own rules
// (bridgit-orchestration/1), so a mistake shows before a request is sent. The service still decides.
var Registry = (function () {
  'use strict';
  var KINDS = ['types', 'groups', 'endpoints', 'subscriptions'];
  var LIMITS = { endpoints: 16, subscriptions: 48, bytes: 26000, payload: 4096, fields: 24, list: 32 };
  var LABEL = { types: 'event type', groups: 'group', endpoints: 'endpoint', subscriptions: 'subscription' };
  var VERSION = /^[a-z][a-z0-9_.-]{0,62}@[1-9][0-9]{0,5}$/, ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/;
  var PRIVATE = /secret|password|token|credential|authorization|api_?key/i;
  var SECRET = /Bearer\s|-----BEGIN|\b(?:bws|bes|bgk|sk)_[\w-]{8,}/i;

  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function obj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function live(map) { return Object.keys(map || {}).filter(function (k) { return map[k]; }).sort(); }
  function has(list, x) { return (list || []).indexOf(x) >= 0; }
  function uniq(list) { return list.filter(function (x, i) { return list.indexOf(x) === i; }); }
  function sorted(v) {
    if (Array.isArray(v)) return v.map(sorted);
    if (!obj(v)) return v;
    var o = {};
    Object.keys(v).sort().forEach(function (k) { o[k] = sorted(v[k]); });
    return o;
  }
  function canonical(v) { return JSON.stringify(sorted(v)); }
  function bytes(v) { return new TextEncoder().encode(JSON.stringify(v)).length; }
  function copy(v) { return JSON.parse(JSON.stringify(v)); }
  function versioned(kind) { return kind === 'types' || kind === 'groups'; }

  // The part of a stored item its author wrote. The service adds the rest.
  function authored(kind, v) {
    var o = {};
    Object.keys(v || {}).forEach(function (k) {
      if (['binding', 'epoch', 'generation', 'resolved'].indexOf(k) < 0) o[k] = v[k];
    });
    return o;
  }
  function clean(config) {
    var c = { revision: (config && config.revision) || 0 };
    KINDS.forEach(function (k) { c[k] = (config && config[k]) || {}; });
    return c;
  }

  // ---- Checking one item --------------------------------------------------------------------
  function scalar(v, type) {
    return typeof v === type && (type !== 'number' || Number.isSafeInteger(v)) &&
      (type !== 'string' || (v.length <= 512 && !SECRET.test(v)));
  }
  function check(kind, id, v, config) {
    var c = clean(config), errors = [];
    function no(field, message) { errors.push({ field: field, message: message }); }
    function extra(keys) { Object.keys(v).forEach(function (k) { if (keys.indexOf(k) < 0) no(k, 'Unknown field ' + k + '.'); }); }
    function list(field, valid, what) {
      var x = v[field];
      if (!Array.isArray(x)) return no(field, field + ' must be a list.');
      if (x.length > LIMITS.list) no(field, 'At most ' + LIMITS.list + ' entries.');
      if (uniq(x).length !== x.length) no(field, 'Each entry once only.');
      x.forEach(function (k) { if (!valid(k)) no(field, k + ' is not a registered ' + what + '.'); });
    }
    if (KINDS.indexOf(kind) < 0) return [{ field: 'kind', message: 'Choose types, groups, endpoints or subscriptions.' }];
    if (!(versioned(kind) ? VERSION : ID).test(id || '') || own(Object.prototype, id))
      no('id', versioned(kind) ? 'Use a lowercase name and a version, like door.opened@1.' : 'Use letters, digits, - and _, starting with a letter.');
    if (!obj(v)) { no('value', 'The value must be an object.'); return errors; }
    var isType = function (k) { return own(c.types, k) && !!c.types[k]; };
    if (kind === 'types') {
      extra(['fields', 'example']);
      if (!obj(v.fields)) { no('fields', 'List the fields and their types.'); return errors; }
      var names = Object.keys(v.fields);
      if (names.length > LIMITS.fields) no('fields', 'At most ' + LIMITS.fields + ' fields.');
      names.forEach(function (k) {
        if (!ID.test(k) || own(Object.prototype, k)) no('fields', k + ' is not a valid field name.');
        if (PRIVATE.test(k)) no('fields', k + ' looks like a secret. Events never carry secrets.');
        if (['string', 'boolean', 'number'].indexOf(v.fields[k]) < 0) no('fields', k + ' must be string, boolean or number.');
      });
      if (!obj(v.example)) no('example', 'Give an example value for every field.');
      else {
        names.forEach(function (k) { if (!scalar(v.example[k], v.fields[k])) no('example', 'The example needs a valid ' + v.fields[k] + ' for ' + k + '.'); });
        Object.keys(v.example).forEach(function (k) { if (!own(v.fields, k)) no('example', k + ' is not one of the fields.'); });
        if (bytes(v.example) > LIMITS.payload) no('example', 'An event is at most ' + LIMITS.payload + ' bytes.');
      }
    } else if (kind === 'groups') {
      extra(['types']);
      list('types', isType, 'event type');
      if (!(v.types || []).length) no('types', 'Choose at least one event type.');
    } else if (kind === 'endpoints') {
      extra(['device', 'softwareKey', 'applet', 'publish', 'receive', 'flow']);
      if (typeof v.device !== 'string' || !v.device) no('device', 'Choose the device.');
      if (v.applet !== undefined && (typeof v.applet !== 'string' || !/^[\w.-]{1,100}$/.test(v.applet))) no('applet', 'Not a valid applet id.');
      if (v.softwareKey !== undefined && v.softwareKey !== true) no('softwareKey', 'softwareKey is true or left out.');
      if (v.softwareKey && v.applet) no('applet', 'A Linux or Windows service cannot name an applet.');
      list('publish', isType, 'event type'); list('receive', isType, 'event type');
      if (!(v.publish || []).length && !(v.receive || []).length) no('publish', 'Choose at least one event type to send or receive.');
      if (v.flow !== undefined) {
        var f = v.flow;
        if (!obj(f) || !/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(f.id || '') || !/^[a-f0-9]{64}$/.test(f.sha256 || '') || !Array.isArray(f.starts) || !f.starts.length ||
          Object.keys(f).some(function (k) { return ['id', 'sha256', 'starts', 'intervalMs', 'firstAt'].indexOf(k) < 0; }) ||
          !Number.isSafeInteger(f.firstAt) || f.firstAt < 0 || !Number.isSafeInteger(f.intervalMs) || f.intervalMs < 900000 || f.intervalMs > 86400000)
          no('flow', 'A flow needs id, sha256, starts, firstAt and an intervalMs of 15 minutes to 24 hours.');
        else f.starts.forEach(function (k) { if (!has(v.receive, k)) no('flow', k + ' starts the flow but is not received here.'); });
      }
    } else {
      extra(['receiver', 'types', 'groups', 'mode', 'publisher', 'device', 'where']);
      var to = own(c.endpoints, v.receiver) && c.endpoints[v.receiver];
      if (!to) no('receiver', 'Choose the endpoint that receives.');
      list('types', isType, 'event type');
      list('groups', function (k) { return own(c.groups, k) && !!c.groups[k]; }, 'group');
      if (errors.length) return errors;
      var all = resolve(v, c);
      if (!all.length) no('types', 'Choose at least one event type or group.');
      all.forEach(function (k) { if (!has(to.receive, k)) no('types', v.receiver + ' does not accept ' + k + '. Add it to that endpoint first.'); });
      if (v.mode !== 'immediate' && v.mode !== 'scheduled') no('mode', 'Choose immediate or scheduled.');
      if (v.publisher !== undefined && !(own(c.endpoints, v.publisher) && c.endpoints[v.publisher])) no('publisher', v.publisher + ' is not an endpoint.');
      if (v.device !== undefined && !live(c.endpoints).some(function (k) { return c.endpoints[k].device === v.device; })) no('device', 'No endpoint uses that device.');
      if (v.where !== undefined) {
        if (!obj(v.where)) no('where', 'Conditions are field = value.');
        else all.forEach(function (t) {
          Object.keys(v.where).forEach(function (k) {
            var type = c.types[t].fields[k];
            if (!type) no('where', t + ' has no field ' + k + '.');
            else if (!scalar(v.where[k], type)) no('where', k + ' must be a ' + type + ' for ' + t + '.');
          });
        });
      }
    }
    return errors;
  }
  function resolve(s, c) {
    var all = (s.types || []).slice();
    (s.groups || []).forEach(function (g) { all = all.concat((c.groups[g] || {}).types || []); });
    return uniq(all).sort();
  }

  // ---- Who hears what -----------------------------------------------------------------------
  // The service's match rules: an optional publisher and device must match, a software service must be
  // named, and an endpoint never receives its own events.
  function routes(config) {
    var c = clean(config), out = [];
    live(c.subscriptions).forEach(function (id) {
      var s = c.subscriptions[id], to = c.endpoints[s.receiver];
      if (!to) return;
      (s.resolved || resolve(s, c)).forEach(function (type) {
        if (!has(to.receive, type)) return;
        live(c.endpoints).forEach(function (name) {
          var from = c.endpoints[name];
          if (name === s.receiver || !has(from.publish, type)) return;
          if (s.publisher ? s.publisher !== name : from.softwareKey) return;
          if (s.device && s.device !== from.device) return;
          out.push({ from: name, to: s.receiver, type: type, subscription: id, mode: s.mode, where: s.where || null,
            path: from.device === to.device ? 'device' : 'cloud' });
        });
      });
    });
    return out;
  }

  // ---- What needs attention -----------------------------------------------------------------
  // `devices` is null when the list could not be read; then nothing is said about devices.
  function problems(config, o) {
    var c = clean(config), rs = routes(c), out = [], seen = (o && o.seen) || null, devices = o && o.devices;
    function add(level, kind, id, code, text, fix) { out.push({ level: level, kind: kind, id: id, code: code, text: text, fix: fix || null }); }
    live(c.subscriptions).forEach(function (id) {
      var s = c.subscriptions[id];
      (s.resolved || resolve(s, c)).forEach(function (type) {
        if (rs.some(function (r) { return r.subscription === id && r.type === type; })) return;
        var service = live(c.endpoints).filter(function (n) { return n !== s.receiver && c.endpoints[n].softwareKey && has(c.endpoints[n].publish, type); })[0];
        if (!s.publisher && service) {
          var next = authored('subscriptions', s); next.publisher = service;
          add('problem', 'subscriptions', id, 'service_not_named', id + ' never hears ' + type + ' from ' + service + '. A Linux or Windows service must be named as the publisher.',
            live(c.endpoints).some(function (n) { return n !== service && has(c.endpoints[n].publish, type); }) ? null : { op: 'put', kind: 'subscriptions', id: id, value: next });
        } else add('problem', 'subscriptions', id, 'no_publisher', id + ' waits for ' + type + ', but no matching endpoint sends it.');
      });
    });
    live(c.endpoints).forEach(function (id) {
      var e = c.endpoints[id];
      if (devices && !devices.some(function (d) { return d.id === e.device; }))
        add('problem', 'endpoints', id, 'device_unlinked', id + ' uses a device that is no longer linked to this account.', { op: 'delete', kind: 'endpoints', id: id });
      e.publish.forEach(function (t) {
        if (!rs.some(function (r) { return r.from === id && r.type === t; })) add('note', 'endpoints', id, 'unheard', id + ' sends ' + t + ', but nothing receives it.');
      });
      e.receive.forEach(function (t) {
        var covered = live(c.subscriptions).some(function (k) { var s = c.subscriptions[k]; return s.receiver === id && has(s.resolved || resolve(s, c), t); });
        if (covered) return;
        var starts = e.flow && has(e.flow.starts, t);
        add(starts ? 'problem' : 'note', 'endpoints', id, starts ? 'flow_never_starts' : 'no_subscription',
          id + (starts ? ' starts its flow on ' : ' accepts ') + t + ', but has no subscription for it.',
          { op: 'put', kind: 'subscriptions', id: freeId(c, id + '-' + t.replace(/@.*/, '').replace(/[^a-zA-Z0-9]+/g, '-')), value: { receiver: id, types: [t], groups: [], mode: 'immediate' } });
      });
    });
    if (seen && seen.complete) uniq(rs.map(function (r) { return r.type; })).forEach(function (t) {
      if (!seen.types[t]) add('note', 'types', t, 'quiet', 'No ' + t + ' event in the last ' + seen.hours + ' hours.');
    });
    [['endpoints', LIMITS.endpoints], ['subscriptions', LIMITS.subscriptions]].forEach(function (l) {
      var n = live(c[l[0]]).length;
      if (n >= l[1] * 0.9) add('note', l[0], '', 'near_limit', n + ' of ' + l[1] + ' ' + l[0] + ' used.');
    });
    return out.sort(function (a, b) { return a.level === b.level ? 0 : a.level === 'problem' ? -1 : 1; });
  }
  function freeId(c, base) {
    var id = base.slice(0, 44), n = 2;
    while (own(c.subscriptions, id)) id = base.slice(0, 44) + '-' + n++;
    return id;
  }

  // ---- What a change would do ---------------------------------------------------------------
  function usedBy(kind, id, c) {
    var out = [];
    ['groups', 'endpoints', 'subscriptions'].forEach(function (k) {
      live(c[k]).forEach(function (n) {
        var x = c[k][n];
        if ([x.publish, x.receive, x.types, x.groups].some(function (l) { return has(l, id); })) out.push(k + '/' + n);
      });
    });
    return out;
  }
  function nextVersion(id, map) {
    var m = /^(.*)@(\d+)$/.exec(id), n = m ? Number(m[2]) : 1;
    while (own(map, m[1] + '@' + n)) n++;
    return m[1] + '@' + n;
  }
  // -> { ok, noop, errors, effects, removes, routes_added, routes_removed, revision }
  function plan(change, config) {
    var c = clean(config), kind = change.kind, id = change.id, op = change.op, errors = [], effects = [], removes = [];
    var before = own(c, kind) && own(c[kind], id) ? c[kind][id] : undefined, after = copy(c);
    function no(field, message) { errors.push({ field: field, message: message }); }
    if (op !== 'put' && op !== 'delete') no('op', 'A change is put or delete.');
    if (KINDS.indexOf(kind) < 0) no('kind', 'Choose types, groups, endpoints or subscriptions.');
    if (errors.length) return done(false);
    if (op === 'delete') {
      if (!before) return done(true); // already gone, as the service sees it
      if (versioned(kind)) {
        var users = usedBy(kind, id, c);
        if (users.length) no('id', id + ' is still used by ' + users.join(', ') + '.');
        else { effects.push('Retires ' + id + '. This version can never be registered again.'); after[kind][id] = null; }
      } else delete after[kind][id];
    } else {
      if (before && canonical(authored(kind, before)) === canonical(change.value)) return done(true);
      errors = check(kind, id, change.value, c);
      if (versioned(kind) && before !== undefined && !errors.length)
        no('id', id + ' cannot be changed. Register ' + nextVersion(id, c[kind]) + ' instead.');
      if (errors.length) return done(false);
      after[kind][id] = copy(change.value);
      if (kind === 'subscriptions') after[kind][id].resolved = resolve(change.value, c);
    }
    if (kind === 'endpoints' && before) live(c.subscriptions).forEach(function (k) {
      var s = c.subscriptions[k];
      if (s.receiver !== id && s.publisher !== id) return;
      if (op === 'delete' || (s.receiver === id && (s.resolved || resolve(s, c)).some(function (t) { return !has(change.value.receive, t); }))) {
        removes.push('subscriptions/' + k); delete after.subscriptions[k];
      } else effects.push('Subscription ' + k + ' stays. Events already waiting for it are dropped.');
    });
    if (removes.length) effects.push('Also removes ' + removes.join(', ') + '.');
    if (before && !versioned(kind) && op === 'put') effects.push('Replaces the current ' + LABEL[kind] + '. Events already waiting for it are dropped.');
    if (live(after.endpoints).length > LIMITS.endpoints) no('id', 'An account has at most ' + LIMITS.endpoints + ' endpoints.');
    if (live(after.subscriptions).length > LIMITS.subscriptions) no('id', 'An account has at most ' + LIMITS.subscriptions + ' subscriptions.');
    if (bytes(after) > LIMITS.bytes) no('value', 'The registry is full. Remove something first.');
    return done(false);

    function done(noop) {
      function line(r) { return r.from + ' → ' + r.to + ' · ' + r.type; }
      var a = errors.length || noop ? [] : uniq(routes(c).map(line)), b = errors.length || noop ? [] : uniq(routes(after).map(line));
      return { ok: !errors.length, noop: noop, errors: errors, effects: effects, removes: removes, revision: c.revision,
        routes_added: b.filter(function (x) { return a.indexOf(x) < 0; }), routes_removed: a.filter(function (x) { return b.indexOf(x) < 0; }) };
    }
  }
  // Exactly what an approval covers: the change and its effect. If either differs, the owner looks again.
  function seenText(change, p) {
    return canonical({ op: change.op, kind: change.kind, id: change.id, value: change.op === 'put' ? change.value : null,
      effects: p.effects, removes: p.removes, routes_added: p.routes_added, routes_removed: p.routes_removed });
  }
  function matches(change, config) {
    var c = clean(config), now = own(c[change.kind], change.id) ? c[change.kind][change.id] : null;
    return change.op === 'delete' ? !now : !!now && canonical(authored(change.kind, now)) === canonical(change.value);
  }

  // ---- Activity -----------------------------------------------------------------------------
  // The service keeps 7 days and returns the newest 100 entries. "stored" means a receiver has the event,
  // not that it acted on it. Entries do not name the receiver.
  function activity(history, config, now) {
    var events = {}, changes = [], rs = routes(config);
    (history || []).forEach(function (h) {
      if (h.action !== 'published' && h.action !== 'stored') { changes.push({ at: h.at, op: h.action === 'DELETE' ? 'removed' : 'saved', item: h.subject }); return; }
      var e = events[h.subject] = events[h.subject] || { id: h.subject, at: h.at, type: null, from: null, device: null, applet: null, stored: 0, parent: null, expires: null };
      e.at = Math.min(e.at, h.at);
      if (h.action === 'stored') e.stored++;
      if (h.type) {
        var origin = typeof h.origin === 'string' ? JSON.parse(h.origin) : h.origin || {};
        e.type = h.type; e.from = origin.endpoint || null; e.device = origin.device || null; e.applet = origin.applet || null; e.parent = h.parent || null; e.expires = h.expires || null;
      }
    });
    var list = Object.keys(events).map(function (k) {
      var e = events[k];
      e.receivers = e.type ? uniq(rs.filter(function (r) { return r.from === e.from && r.type === e.type; }).map(function (r) { return r.to; })).length : null;
      e.state = e.type === null ? (e.stored ? 'received' : 'expired') : e.stored && e.stored >= e.receivers ? 'received' : e.stored ? 'partly' : e.expires && e.expires <= now ? 'expired' : e.receivers ? 'waiting' : 'unheard';
      return e;
    });
    return { events: list.sort(function (a, b) { return b.at - a.at; }), changes: changes };
  }
  // The event types seen in the window. `complete` is false when 100 entries do not reach back that far.
  function seen(history, hours, now) {
    var from = now - hours * 3600000, types = {}, list = history || [];
    list.forEach(function (h) { if (h.action === 'published' && h.type && h.at >= from) types[h.type] = Math.max(types[h.type] || 0, h.at); });
    // An expired event loses its type, so a nameless recent one leaves the answer open.
    var nameless = list.some(function (h) { return h.action === 'published' && !h.type && h.at >= from; });
    return { hours: hours, types: types, complete: !nameless && (list.length < 100 || list[list.length - 1].at < from) };
  }

  return { KINDS: KINDS, LIMITS: LIMITS, LABEL: LABEL, live: live, clean: clean, check: check, resolve: resolve, routes: routes, problems: problems, plan: plan,
    seenText: seenText, matches: matches, authored: authored, canonical: canonical, activity: activity, seen: seen, usedBy: usedBy, nextVersion: nextVersion, versioned: versioned };
})();
if (typeof module !== 'undefined') module.exports = Registry;
