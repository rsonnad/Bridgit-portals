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
function seenText(change, p) {
return canonical({ op: change.op, kind: change.kind, id: change.id, value: change.op === 'put' ? change.value : null,
effects: p.effects, removes: p.removes, routes_added: p.routes_added, routes_removed: p.routes_removed });
}
function matches(change, config) {
var c = clean(config), now = own(c[change.kind], change.id) ? c[change.kind][change.id] : null;
return change.op === 'delete' ? !now : !!now && canonical(authored(change.kind, now)) === canonical(change.value);
}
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
function seen(history, hours, now) {
var from = now - hours * 3600000, types = {}, list = history || [];
list.forEach(function (h) { if (h.action === 'published' && h.type && h.at >= from) types[h.type] = Math.max(types[h.type] || 0, h.at); });
var nameless = list.some(function (h) { return h.action === 'published' && !h.type && h.at >= from; });
return { hours: hours, types: types, complete: !nameless && (list.length < 100 || list[list.length - 1].at < from) };
}
return { KINDS: KINDS, LIMITS: LIMITS, LABEL: LABEL, live: live, clean: clean, check: check, resolve: resolve, routes: routes, problems: problems, plan: plan,
seenText: seenText, matches: matches, authored: authored, canonical: canonical, activity: activity, seen: seen, usedBy: usedBy, nextVersion: nextVersion, versioned: versioned };
})();
var Flow = (function () {
'use strict';
var DEFS = [
{ id: 'check', name: 'Check the registry', runs: 'applet',
triggers: ['The page opens', 'Refresh', 'The timer, while the page is visible (refresh_seconds)', 'An agent calls check'],
steps: [
{ id: 'records', name: 'Read settings and saved changes', needs: 'Shared mode', on_fail: 'continue', failure: 'Uses the default settings. Changes are kept only until the page closes.' },
{ id: 'registry', name: 'Read the registry', needs: 'Owner’s Google sign-in', on_fail: 'stop', failure: 'Keeps the last result and marks it as old.' },
{ id: 'activity', name: 'Read recent activity', needs: 'Owner’s Google sign-in', on_fail: 'continue', failure: 'Shows the registry without activity.' },
{ id: 'devices', name: 'Read linked devices', needs: 'Owner’s Google sign-in', on_fail: 'continue', failure: 'Shows device ids and makes no claim about them.' },
{ id: 'assess', name: 'Work out what needs attention', needs: 'The registry', on_fail: 'stop', failure: 'Keeps the last result.' },
{ id: 'settle', name: 'Settle interrupted changes', needs: 'The registry and saved changes', on_fail: 'continue', failure: 'Tries again at the next check.' },
{ id: 'record', name: 'Save this check if something changed', needs: 'Shared mode and record_checks', on_fail: 'continue', failure: 'The result still shows. The history has a gap.' }
],
keeps: 'registry_checks: one row each time the revision or the problems change.' },
{ id: 'change', name: 'Change the registry', runs: 'applet',
triggers: ['The owner fills in a form', 'A suggested fix', 'An agent proposes a change'],
steps: [
{ id: 'validate', name: 'Check the change and its effect', needs: 'The registry', on_fail: 'stop', failure: 'Shows what to correct. Nothing is saved.' },
{ id: 'propose', name: 'Save it as waiting', needs: 'Shared mode', on_fail: 'continue', failure: 'Kept only until the page closes.' },
{ id: 'approve', name: 'Wait for the owner', needs: 'The owner’s decision on this exact change', on_fail: 'wait', failure: 'Waits without a time limit. Decline or withdraw ends it.' },
{ id: 'recheck', name: 'Read the registry again', needs: 'Owner’s Google sign-in', on_fail: 'wait', failure: 'If the effect is different now, the owner is asked again.' },
{ id: 'apply', name: 'Send one change', needs: 'The revision just read', on_fail: 'wait', failure: 'A newer revision sends it back to the owner. It is never forced.' },
{ id: 'readback', name: 'Read it back', needs: 'Owner’s Google sign-in', on_fail: 'wait', failure: 'Marked as unconfirmed. The next check settles it.' },
{ id: 'result', name: 'Save the result', needs: 'Shared mode', on_fail: 'continue', failure: 'The registry has changed. The next check saves the result.' }
],
keeps: 'registry_changes: the change, who proposed it, its state and the revision it produced.' },
{ id: 'event', name: 'How an event travels', runs: 'bridgit',
triggers: ['An applet or service on an enrolled device reports something'],
steps: [
{ id: 'publish', name: 'The device saves and signs the event', needs: 'An endpoint that sends this type', on_fail: 'wait', failure: 'Offline: kept on the device until the event expires, at most 24 hours.' },
{ id: 'match', name: 'The account matches it to subscriptions', needs: 'A live subscription', on_fail: 'stop', failure: 'No match: nothing is delivered.' },
{ id: 'pull', name: 'The receiving device collects it', needs: 'A linked device', on_fail: 'wait', failure: 'Android checks about every 15 minutes. An expired event is dropped.' },
{ id: 'store', name: 'The device confirms it has the event', needs: 'An endpoint that receives this type', on_fail: 'wait', failure: 'Collected again. Each receiver confirms separately.' },
{ id: 'act', name: 'The receiving flow decides what to do', needs: 'That applet’s own permissions', on_fail: 'stop', failure: 'Receiving an event never gives permission to act.' }
],
keeps: 'The account keeps activity for 7 days, without event contents.' }
];
var TOPOLOGY = {
nodes: [
{ id: 'account', name: 'Bridgit account service', kind: 'Cloud', role: 'Keeps the registry and routes events', runs: 'Rules, matching, 7 days of activity, the applet’s shared records' },
{ id: 'web', name: 'Owner’s browser', kind: 'Any device with a browser', role: 'Shows the registry and approves changes', runs: 'The Event Registry page' },
{ id: 'agent', name: 'Managing agent', kind: 'Any computer', role: 'Checks, configures and proposes changes', runs: 'agent/registry.mjs or the same APIs' },
{ id: 'android', name: 'Android phone or tablet', kind: 'Bridgit 4.x or attested 3.0.x', role: 'Sends and receives events', runs: 'Event journal, sync about every 15 minutes, installed flows' },
{ id: 'service', name: 'Linux or Windows computer', kind: 'Bridgit 4.x service', role: 'Sends and receives events; subscriptions must name it', runs: 'Event journal and sync' },
{ id: 'apple', name: 'iPhone, iPad or Mac', kind: 'Browser only', role: 'Shows the registry; cannot send or receive events yet', runs: 'The Event Registry page' }
],
links: [
{ from: 'web', to: 'account', carries: 'Reads, approved changes', how: 'HTTPS, owner’s Google sign-in' },
{ from: 'agent', to: 'account', carries: 'Reads, proposals, settings, approved changes', how: 'HTTPS, a session the owner authorized' },
{ from: 'android', to: 'account', carries: 'Events and confirmations', how: 'HTTPS, signed by the attested device key' },
{ from: 'service', to: 'account', carries: 'Events and confirmations', how: 'HTTPS, signed by the service’s software key' },
{ from: 'android', to: 'android', carries: 'Events between applets on one device', how: 'On the device, for 5 minutes after a sync' }
]
};
function def(id) { return DEFS.filter(function (d) { return d.id === id; })[0]; }
async function run(id, work, ctx, o) {
var d = def(id), on = !(o && o.from), trace = (o && o.trace) || { flow: id, trigger: (o && o.trigger) || '', started: Date.now(), state: 'running', steps: [] };
trace.state = 'running'; trace.error = null;
for (var i = 0; i < d.steps.length; i++) {
var s = d.steps[i];
if (o && o.from === s.id) on = true;
if (!on) continue;
var t = { id: s.id, state: 'running', note: '', at: Date.now() };
trace.steps = trace.steps.filter(function (x) { return x.id !== s.id; }).concat(t);
try { t.note = (await work[s.id](ctx)) || ''; t.state = 'done'; }
catch (e) {
t.note = e.message; t.state = 'failed';
if (s.on_fail !== 'continue') { trace.state = s.on_fail === 'wait' ? 'waiting' : 'stopped'; trace.error = e; break; }
}
if (o && o.until === s.id) { trace.state = 'waiting'; break; }
}
if (trace.state === 'running') trace.state = 'done';
trace.ended = Date.now();
return trace;
}
return { DEFS: DEFS, TOPOLOGY: TOPOLOGY, def: def, run: run };
})();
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
var WebHost = (function () {
'use strict';
var APPLET = 'pkg.event-registry';
function create(o) {
async function call(base, method, path, body) {
var token = o.session(), r, j;
if (!token) { var out = new Error('Sign in with Google to see your registry.'); out.status = 401; throw out; }
var init = { method: method, headers: { authorization: 'Bearer ' + token }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000) };
if (body) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
try { r = await o.fetch(base + path, init); j = await r.json().catch(function () { return {}; }); }
catch (e) { throw new Error('No connection to Bridgit.'); }
if (r.ok) return j;
var e = new Error(j.message || j.error || 'Bridgit answered ' + r.status + '.');
e.status = r.status; e.code = typeof j.error === 'string' ? j.error : j.code;
throw e;
}
var reg = function (m, p, b) { return call(o.registry, m, '/v1/orchestration' + p, b); };
var rows = function (m, p, q, b) { return call(o.shared, m, '/v1/watch/shared/' + p + '?' + new URLSearchParams(Object.assign({ applet: APPLET }, q)), b); };
function flat(r) { return Object.assign({}, r.values, { uid: r.uid, created_by: r.created_by, revision: r.revision, retired: r.retired }); }
return {
readRegistry: function () { return reg('GET', ''); },
readHistory: async function () { return (await reg('GET', '/history')).history; },
readDevices: async function () {
return (await call(o.registry, 'GET', '/v1/watch/phones')).phones.map(function (p) { return { id: p.phone, name: p.name || p.phone, type: p.device_type || null, seen_at: p.last_push_at || null }; });
},
write: async function (op, kind, id, revision, value) {
try { return await reg(op === 'put' ? 'PUT' : 'DELETE', '/' + kind + '/' + encodeURIComponent(id).replace('%40', '@'), op === 'put' ? { revision: revision, value: value } : { revision: revision }); }
catch (e) { if (e.status === 405 || (e.status === 404 && e.code !== 'not_found')) { // the site's answer, not the service's
e.message = 'This site can show the registry but not change it yet. Your agent can apply this change.'; e.code = 'read_only_site'; } throw e; }
},
rows: async function (table) {
var out = [], since;
do {
var b = await rows('GET', 'rows', Object.assign({ table: table, limit: 200 }, since ? { since: since } : {}));
b.items.forEach(function (r) { if (!r.retired) out.push(flat(r)); });
since = b.next;
} while (since);
return out;
},
insert: async function (table, row) {
var values = Object.assign({}, row); delete values.uid;
await rows('POST', 'rows', {}, { table: table, uid: row.uid, values: values });
return flat((await rows('GET', 'row', { table: table, uid: row.uid })).row);
},
update: async function (table, uid, set, revision) {
var b = { table: table, uid: uid, set: set, change_id: crypto.randomUUID() };
if (revision != null) b.if_revision = revision;
return flat((await rows('PATCH', 'row', {}, b)).row);
}
};
}
return { create: create };
})();
var UI = (function () {
'use strict';
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function when(t) { var d = new Date(t); return t && !isNaN(d) ? d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'; }
function pill(state, text) { return '<span class="pill ' + esc(state) + '">' + esc(text) + '</span>'; }
var STEP = { done: 'Done', failed: 'Failed', running: 'Running' }, RUN = { done: 'Finished', waiting: 'Waiting', stopped: 'Stopped', running: 'Running' };
var FAIL = { 'continue': 'If it fails, go on', stop: 'If it fails, stop', wait: 'If it fails, wait' };
function flow(d, trace) {
return '<details class="flow" id="flow-' + d.id + '"><summary>' + esc(d.name) + (trace ? ' ' + pill(trace.state, RUN[trace.state]) : '') + '</summary>' +
'<p><b>Starts when</b> ' + d.triggers.map(esc).join(' · ') + '</p><ol>' + d.steps.map(function (s) {
var t = trace && trace.steps.filter(function (x) { return x.id === s.id; })[0];
return '<li><b>' + esc(s.name) + '</b>' + (t ? ' ' + pill(t.state, STEP[t.state]) + ' <span class="dim">' + esc(t.note) + '</span>' : '') +
'<br><span class="dim">Needs: ' + esc(s.needs) + '. ' + FAIL[s.on_fail] + ': ' + esc(s.failure) + '</span></li>';
}).join('') + '</ol><p><b>Keeps</b> ' + esc(d.keeps) + '</p></details>';
}
function roles(t) {
return '<ul class="cards">' + t.nodes.map(function (n) { return '<li><b>' + esc(n.name) + '</b><span class="dim">' + esc(n.kind) + '</span><span>' + esc(n.role) + '</span><span class="dim">Runs: ' + esc(n.runs) + '</span></li>'; }).join('') + '</ul>' +
'<ul class="links">' + t.links.map(function (l) {
var name = function (id) { return t.nodes.filter(function (n) { return n.id === id; })[0].name; };
return '<li><b>' + esc(name(l.from)) + ' ↔ ' + esc(name(l.to)) + '</b> ' + esc(l.carries) + '<br><span class="dim">' + esc(l.how) + '</span></li>';
}).join('') + '</ul>';
}
return { esc: esc, when: when, pill: pill, flow: flow, roles: roles };
})();
(function () {
'use strict';
var esc = UI.esc, when = UI.when, pill = UI.pill;
var at = window.EVENT_REGISTRY || { registry: '/api/watch', shared: 'https://bridgit-feedback.bridgit-app.workers.dev', installs: '/api/account/applets' };
var session = at.session || function () { return localStorage.getItem('bridgit-watch-session') || ''; };
var api = Applet.create(WebHost.create({ registry: at.registry, shared: at.shared, session: session, fetch: function (u, o) { return fetch(u, o); } }));
var VIEWS = [['overview', 'Overview'], ['registry', 'Registry'], ['activity', 'Activity'], ['devices', 'Devices'], ['setup', 'Setup']];
var TITLE = { types: 'Event types', groups: 'Groups', endpoints: 'Endpoints', subscriptions: 'Subscriptions' };
var CHANGE = { waiting: 'Waiting for you', applying: 'Sending', unconfirmed: 'Not confirmed', applied: 'Applied', declined: 'Declined', withdrawn: 'Withdrawn', failed: 'Failed' };
var EVENT = { received: 'Received', partly: 'Partly received', waiting: 'On its way', expired: 'Expired', unheard: 'No receiver' };
var view = null, sorts = {}, draft = null, timer, installed = null, said = '', token = session();
var $ = function (s) { return document.querySelector(s); };
window.EventRegistry = api;
function btn(label, act, arg, main, id) { return '<button data-do="' + act + '" data-arg="' + esc(arg == null ? '' : arg) + '"' + (main ? ' class="main"' : '') + ' id="' + esc(id || act + '-' + (arg == null ? '' : arg)) + '">' + esc(label) + '</button>'; }
function device(id) { var d = (api.state.devices || []).filter(function (x) { return x.id === id; })[0]; return d ? d.name : id; }
function change(c) { return (c.op === 'delete' ? 'Remove ' : 'Save ') + (Registry.LABEL[c.kind] || c.kind) + ' ' + c.id; }
function table(name, cols, rows, empty) {
if (!rows.length) return '<p>' + esc(empty) + '</p>';
var s = sorts[name] || null;
if (s) rows = rows.map(function (r, i) { return [cols[s.col][1](r), i, r]; }).sort(function (a, b) {
var x = a[0], y = b[0], nx = x == null || x === '', ny = y == null || y === '';
if (nx || ny) return nx - ny || a[1] - b[1];
return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * s.dir || a[1] - b[1];
}).map(function (r) { return r[2]; });
return '<div class="scroll" tabindex="0" role="region" aria-label="' + esc(name) + '"><table><thead><tr>' + cols.map(function (c, i) {
var on = s && s.col === i;
return '<th aria-sort="' + (on ? s.dir > 0 ? 'ascending' : 'descending' : 'none') + '">' + (c[1] ? btn(c[0] + (on ? s.dir > 0 ? ' ▲' : ' ▼' : ''), 'sort', name + '|' + i) : esc(c[0])) + '</th>';
}).join('') + '</tr></thead><tbody>' + rows.map(function (r) { return '<tr>' + cols.map(function (c) { return '<td>' + c[2](r) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
}
function changesHtml(list) {
return '<ul class="list">' + list.map(function (c) {
return '<li><b>' + esc(change(c)) + '</b> ' + pill(c.state, CHANGE[c.state] || c.state) + '<br>' + (c.reason ? esc(c.reason) + '<br>' : '') + (c.outcome ? esc(c.outcome) + '<br>' : '') +
'<span class="dim">' + esc(c.by) + ' · ' + when(c.proposed_at) + (c.local ? ' · kept only until this page closes' : '') + '</span>' +
(c.state === 'waiting' || c.state === 'failed' ? '<div class="row">' + btn('Review', 'review', c.uid, c.state === 'waiting') + '</div>' : '') + '</li>';
}).join('') + '</ul>';
}
var DRAW = {
overview: function (s) {
var n = api.summary(), waiting = s.changes.filter(function (c) { return Applet.OPEN.indexOf(c.state) >= 0; });
return '<p>' + pill(n.state, n.state === 'ok' ? 'Working' : n.state === 'empty' ? 'Nothing connected yet' : n.problems + (n.problems === 1 ? ' problem' : ' problems')) + '</p>' +
'<div class="stats">' + Registry.KINDS.map(function (k) { return '<button data-do="kind" data-arg="' + k + '" id="stat-' + k + '"><b>' + n.counts[k] + '</b>' + TITLE[k] + '</button>'; }).join('') + '</div>' +
(waiting.length ? '<h2>Waiting changes</h2>' + changesHtml(waiting) : '') +
'<h2>Needs attention</h2>' + (s.problems.length ? '<ul class="list">' + s.problems.map(function (p, i) {
return '<li>' + pill(p.level, p.level === 'problem' ? 'Problem' : 'Note') + ' ' + esc(p.text) + (p.fix ? '<div class="row">' + btn(p.fix.op === 'delete' ? 'Remove it' : p.code === 'service_not_named' ? 'Name it' : 'Add subscription', 'fix', i) + '</div>' : '') + '</li>';
}).join('') + '</ul>' : '<p>Nothing.</p>') +
(n.state === 'empty' ? '<h2>Start here</h2><ol><li>Register an event type, like door.opened@1.</li><li>Add an endpoint for each device that sends or receives it.</li><li>Add a subscription for the receiver.</li></ol><div class="row">' + btn('Register an event type', 'add', 'types', true) + '</div>' : '');
},
registry: function (s) {
var r = s.registry, list = function (x) { return (x || []).map(esc).join('<br>') || '<span class="dim">None</span>'; };
var cols = {
types: [['Fields', function (x) { return Object.keys(x.v.fields).length; }, function (x) { return Object.keys(x.v.fields).map(function (f) { return esc(f + ' (' + x.v.fields[f] + ')'); }).join('<br>') || '<span class="dim">None</span>'; }],
['Used by', function (x) { return Registry.usedBy('types', x.id, r).length; }, function (x) { return String(Registry.usedBy('types', x.id, r).length); }]],
groups: [['Event types', function (x) { return x.v.types.length; }, function (x) { return list(x.v.types); }]],
endpoints: [['Device', function (x) { return device(x.v.device); }, function (x) { return esc(device(x.v.device)) + (x.v.applet ? '<br><span class="dim">' + esc(x.v.applet) + '</span>' : '') + (x.v.softwareKey ? '<br><span class="dim">Linux or Windows service</span>' : '') + (x.v.flow ? '<br><span class="dim">Flow ' + esc(x.v.flow.id) + '</span>' : ''); }],
['Sends', function (x) { return x.v.publish.length; }, function (x) { return list(x.v.publish); }], ['Receives', function (x) { return x.v.receive.length; }, function (x) { return list(x.v.receive); }]],
subscriptions: [['Receiver', function (x) { return x.v.receiver; }, function (x) { return esc(x.v.receiver); }],
['Hears', function (x) { return x.v.resolved.length; }, function (x) { return list(x.v.resolved) + (x.v.where ? '<br><span class="dim">Only if ' + esc(pairs(x.v.where).replace(/\n/g, ', ')) + '</span>' : ''); }],
['From', function (x) { return x.v.publisher; }, function (x) { return esc(x.v.publisher || (x.v.device ? device(x.v.device) : 'Any sender')); }], ['Acts', function (x) { return x.v.mode; }, function (x) { return x.v.mode === 'immediate' ? 'On arrival' : 'On schedule'; }]]
};
return Registry.KINDS.map(function (k) {
var rows = Registry.live(r[k]).map(function (id) { return { id: id, v: r[k][id] }; });
return '<div class="row top" id="kind-' + k + '"><h2>' + TITLE[k] + ' (' + rows.length + ')</h2>' + btn('Add', 'add', k) + '</div>' +
table(TITLE[k], [['Name', function (x) { return x.id; }, function (x) { return '<b>' + esc(x.id) + '</b>'; }]].concat(cols[k], [['', null, function (x) {
return '<div class="row">' + btn(Registry.versioned(k) ? 'New version' : 'Edit', 'edit', k + '|' + x.id) + btn('Remove', 'remove', k + '|' + x.id) + '</div>'; }]]), rows, 'None yet.');
}).join('');
},
activity: function (s) {
if (!s.history) return '<p class="error">Recent activity could not be loaded.</p>' + changeLog(s);
var a = Registry.activity(s.history, s.registry, Date.now()), max = s.settings.activity_rows;
return '<h2>Events</h2>' + table('Events', [['Time', function (e) { return e.at; }, function (e) { return when(e.at); }], ['Event', function (e) { return e.type; }, function (e) { return e.type ? esc(e.type) : '<span class="dim">Details expired</span>'; }],
['From', function (e) { return e.from; }, function (e) { return esc(e.from || '—') + (e.applet ? '<br><span class="dim">' + esc(e.applet) + '</span>' : ''); }],
['Status', function (e) { return e.state; }, function (e) { return pill(e.state, EVENT[e.state]) + ' <span class="dim">' + e.stored + (e.receivers == null ? '' : ' of up to ' + Math.max(e.receivers, e.stored)) + '</span>'; }]], a.events.slice(0, max), 'No events in the last 7 days.') +
'<p class="dim">Received means the device has the event. It does not mean something was done.</p>' +
'<h2>Registry edits</h2>' + table('Registry edits', [['Time', function (e) { return e.at; }, function (e) { return when(e.at); }], ['Item', function (e) { return e.item; }, function (e) { return esc(e.item); }], ['Edit', function (e) { return e.op; }, function (e) { return e.op === 'removed' ? 'Removed' : 'Saved'; }]], a.changes.slice(0, max), 'No edits in the last 7 days.') + changeLog(s);
},
devices: function (s) {
var r = s.registry, rs = Registry.routes(r), ids = {};
Registry.live(r.endpoints).forEach(function (n) { (ids[r.endpoints[n].device] = ids[r.endpoints[n].device] || []).push(n); });
return '<h2>Who hears what</h2><div id="map"></div>' +
table('Routes', [['From', function (x) { return x.from; }, function (x) { return esc(x.from); }], ['Event', function (x) { return x.type; }, function (x) { return esc(x.type) + (x.where ? '<br><span class="dim">Only if ' + esc(pairs(x.where).replace(/\n/g, ', ')) + '</span>' : ''); }], ['To', function (x) { return x.to; }, function (x) { return esc(x.to); }],
['Path', function (x) { return x.path; }, function (x) { return x.path === 'device' ? 'On the device' : 'Through the account'; }], ['Subscription', function (x) { return x.subscription; }, function (x) { return esc(x.subscription); }]], rs, 'No routes yet.') +
'<h2>Linked devices</h2>' + (s.devices ? table('Linked devices', [['Device', function (d) { return d.name; }, function (d) { return '<b>' + esc(d.name) + '</b><br><span class="dim">' + esc(d.type || '') + '</span>'; }],
['Endpoints', function (d) { return (ids[d.id] || []).length; }, function (d) { return (ids[d.id] || []).map(esc).join(', ') || '<span class="dim">Takes no part</span>'; }], ['Last contact', function (d) { return d.seen_at; }, function (d) { return when(d.seen_at); }]], s.devices, 'No linked devices.') : '<p class="error">Linked devices could not be loaded.</p>') +
'<h2>Where each part runs</h2>' + UI.roles(Flow.TOPOLOGY);
},
setup: function (s) {
return '<h2>Settings</h2>' + (s.shared.ok === false ? '<p class="error">Settings and history are not being saved: ' + esc(s.shared.error) + '</p>' : '') + '<form id="settings">' + Object.keys(Applet.SETTINGS).map(function (k) {
var d = Applet.SETTINGS[k], v = s.settings[k], id = 'set-' + k;
return d.type === 'boolean' ? '<label class="tick"><input type="checkbox" id="' + id + '"' + (v ? ' checked' : '') + '> ' + d.label + ' <span class="dim">' + d.help + '</span></label>' :
'<label>' + d.label + ' <span class="dim">' + d.help + '</span>' + (d.enum ? '<select id="' + id + '">' + d.enum.map(function (o) { return '<option' + (o === v ? ' selected' : '') + '>' + o + '</option>'; }).join('') + '</select>' : '<input type="number" id="' + id + '" min="' + d.minimum + '" max="' + d.maximum + '" value="' + v + '">') + '</label>';
}).join('') + '<button class="main">Save settings</button></form><h2>How it runs</h2>' + Flow.DEFS.map(function (d) { return UI.flow(d, s.traces[d.id]); }).join('') +
'<h2>Let your agent manage it</h2><textarea readonly id="prompt" aria-label="Instructions for my agent">' + esc('Review my Bridgit event registry with the authorized owner API, GET /v1/orchestration. I saw revision ' + s.registry.revision + '. Ask what I want to change, show me the change and its effect, then propose it. Apply it only after I approve. Read back the result. Guide: https://bridgit.cc/developers/orchestration-events.md. The applet’s own commands (settings, checks, proposals): portals/event-registry/README.md in the Bridgit-portals repository.') + '</textarea>' + btn('Copy instructions', 'copy') +
'<h2>Checks</h2>' + table('Checks', [['Time', function (c) { return Date.parse(c.checked_at); }, function (c) { return when(c.checked_at); }], ['Revision', function (c) { return c.revision_seen; }, function (c) { return String(c.revision_seen); }], ['Result', function (c) { return c.problems; }, function (c) { return c.problems ? c.problems + (c.problems === 1 ? ' problem' : ' problems') : 'No problems'; }]], s.checks.slice(0, 100), 'No saved checks.');
}
};
function changeLog(s) { var l = s.changes.filter(function (c) { return Applet.OPEN.indexOf(c.state) < 0; }).slice(0, s.settings.activity_rows); return '<h2>Changes made here</h2>' + (l.length ? changesHtml(l) : '<p>None yet.</p>'); }
function map() {
var box = $('#map'), r = api.state.registry; if (!box || !r) return;
var rs = Registry.routes(r), W = Math.max(280, Math.min(box.clientWidth, 760)), w = W * .36, H = 52, on = function (k) { return Registry.live(r.endpoints).filter(function (n) { return r.endpoints[n][k].length; }); };
var L = on('publish'), R = on('receive'), h = Math.max(L.length, R.length, 1) * (H + 10) + 10, mid = h / 2;
if (!L.length && !R.length) { box.innerHTML = '<p>No endpoints yet.</p>'; return; }
var cut = function (t) { var n = Math.floor(w / 8) - 1; return esc(t.length > n ? t.slice(0, n - 1) + '…' : t); }, y = function (list, n) { return 10 + list.indexOf(n) * (H + 10); };
var node = function (list, x) { return list.map(function (n) { return '<g><title>' + esc(n + ' on ' + device(r.endpoints[n].device)) + '</title><rect x="' + x + '" y="' + y(list, n) + '" width="' + w + '" height="' + H + '" rx="8"/><text x="' + (x + 8) + '" y="' + (y(list, n) + 21) + '">' + cut(n) + '</text><text class="dim" x="' + (x + 8) + '" y="' + (y(list, n) + 39) + '">' + cut(device(r.endpoints[n].device)) + '</text></g>'; }).join(''); };
var done = {}, lines = rs.map(function (x) {
var k = x.from + '|' + x.to; if (done[k]) return ''; done[k] = 1;
var a = y(L, x.from) + H / 2, b = y(R, x.to) + H / 2, x2 = W - w, m = W / 2;
return x.path === 'device' ? '<path class="direct" d="M' + w + ' ' + a + 'L' + x2 + ' ' + b + '"/>' : '<path d="M' + w + ' ' + a + 'Q' + (w + 20) + ' ' + mid + ' ' + m + ' ' + mid + 'Q' + (x2 - 20) + ' ' + mid + ' ' + x2 + ' ' + b + '"/>';
}).join('');
box.innerHTML = '<svg role="img" width="' + W + '" height="' + (h + 20) + '" aria-label="' + esc(rs.length + ' routes. The table below lists each one.') + '">' + lines + node(L, 0) + node(R, W - w) +
(rs.some(function (x) { return x.path === 'cloud'; }) ? '<rect x="' + (W / 2 - 34) + '" y="' + (mid - 14) + '" width="68" height="28" rx="14"/><text x="' + W / 2 + '" y="' + (mid + 5) + '" text-anchor="middle">Account</text>' : '') + '</svg><p class="dim">Left sends, right receives.' + (rs.some(function (x) { return x.path === 'device'; }) ? ' Dashed: stays on the device.' : '') + '</p>';
}
function render(quiet) {
var s = api.state, el = document.activeElement, id = el && el.id, editing = el && el.closest && el.closest('#settings');
$('#actions').innerHTML = installed === false ? btn('Add to my applets', 'install', '', true) : btn('Refresh', 'refresh') + (installed ? btn('Remove from my applets', 'uninstall') : '');
if (installed === false) { $('#message').textContent = ''; $('#tabs').hidden = true; $('#view').innerHTML = ''; return; }
if (s.signed_out) { $('#message').innerHTML = 'Sign in to see your event registry. <a href="/myapps/#pkg.event-registry">Sign in with Google</a>'; $('#tabs').hidden = true; $('#view').innerHTML = ''; $('#dialog').close(); return; }
if (!s.registry) { $('#message').textContent = s.error ? 'Could not load your registry: ' + s.error : 'Loading…'; $('#tabs').hidden = true; $('#view').innerHTML = ''; return; }
view = view || s.settings.default_view;
$('#message').textContent = (said ? said + ' ' : '') + (s.old ? 'Could not refresh: ' + s.error + ' Showing ' : 'Revision ' + s.registry.revision + ', ') + 'checked ' + when(s.read_at) + '.' + (s.shared.ok === false ? ' History is not being saved.' : '');
$('#tabs').hidden = false;
$('#tabs').innerHTML = VIEWS.map(function (v) { return '<button data-do="view" data-arg="' + v[0] + '" id="tab-' + v[0] + '"' + (v[0] === view ? ' aria-current="page"' : '') + '>' + v[1] + '</button>'; }).join('');
if (quiet && editing) return;
var open = Array.prototype.map.call(document.querySelectorAll('#view details[open]'), function (d) { return d.id; });
$('#view').innerHTML = DRAW[view](s);
open.forEach(function (d) { var x = document.getElementById(d); if (x) x.open = true; });
map();
if (id && document.activeElement !== el) { var again = document.getElementById(id); if (again) again.focus(); }
}
async function refresh(why, quiet) {
if (at.installs) {
if (!session()) { installed = null; await api.check(why); return render(quiet); }
try { installed = (await installs('GET')).applets.some(function (a) { return a.applet === 'pkg.event-registry'; }); } catch (e) { /* the registry still opens */ }
if (installed === false) return render();
}
await api.check(why); render(quiet); clearTimeout(timer);
var n = api.state.settings.refresh_seconds;
if (n) timer = setTimeout(function () { if (document.hidden) timer = null; else refresh('Timer', true); }, n * 1000);
}
async function installs(method) {
var r = await fetch(at.installs + (method === 'DELETE' ? '?applet=pkg.event-registry' : ''), { method: method, cache: 'no-store', headers: { authorization: 'Bearer ' + session(), 'content-type': 'application/json' }, body: method === 'POST' ? '{"applet":"pkg.event-registry"}' : undefined });
if (!r.ok) throw new Error('My applets answered ' + r.status + '.');
return r.json();
}
function pairs(o) { return Object.keys(o || {}).map(function (k) { return k + ' = ' + o[k]; }).join('\n'); }
function readPairs(text) { var o = {}; text.split('\n').forEach(function (l) { var i = l.indexOf('='); if (l.trim()) o[(i < 0 ? l : l.slice(0, i)).trim()] = i < 0 ? '' : l.slice(i + 1).trim(); }); return o; }
function typed(v, type) { return type === 'number' ? (/^-?\d+$/.test(v) ? Number(v) : v) : type === 'boolean' ? (v === 'true' ? true : v === 'false' ? false : v) : v; }
function ticks(name, legend, all, on) { return '<fieldset><legend>' + legend + '</legend>' + (all.map(function (k) { return '<label class="tick"><input type="checkbox" name="' + name + '" value="' + esc(k) + '"' + ((on || []).indexOf(k) >= 0 ? ' checked' : '') + '> ' + esc(k) + '</label>'; }).join('') || 'None registered yet.') + '</fieldset>'; }
function pick(name, label, all, on, none) { return '<label>' + label + '<select name="' + name + '">' + (none ? '<option value="">' + none + '</option>' : '') + all.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === on ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></label>'; }
function area(name, label, v) { return '<label>' + label + '<textarea name="' + name + '">' + esc(v) + '</textarea></label>'; }
function openForm(kind, id) {
var r = api.state.registry, v = id ? Registry.authored(kind, r[kind][id]) : {}, types = Registry.live(r.types), ends = Registry.live(r.endpoints).map(function (n) { return [n, n]; });
var devs = (api.state.devices || []).map(function (d) { return [d.id, d.name]; });
if (v.device && !devs.some(function (d) { return d[0] === v.device; })) devs.push([v.device, v.device]);
var name = id && Registry.versioned(kind) ? Registry.nextVersion(id, r[kind]) : id || '';
draft = { kind: kind, old: v };
dialog((id ? 'Edit ' : 'Add ') + Registry.LABEL[kind], '<form id="form"><label>Name<input name="id" value="' + esc(name) + '"' + (id && !Registry.versioned(kind) ? ' readonly' : '') + ' placeholder="' + ({ types: 'door.opened@1', groups: 'evening@1', endpoints: 'hallway', subscriptions: 'hallway-music' })[kind] + '" autocomplete="off" autocapitalize="none" spellcheck="false"></label>' + {
types: function () { return area('fields', 'Fields, one per line: name = string, number or boolean', pairs(v.fields)) + area('example', 'Example, one per line: name = value', pairs(v.example)); },
groups: function () { return ticks('types', 'Event types', types, v.types); },
endpoints: function () { return pick('device', 'Device', devs, v.device) + '<label>Applet on that device (optional)<input name="applet" value="' + esc(v.applet || '') + '" autocapitalize="none"></label><label class="tick"><input type="checkbox" name="softwareKey"' + (v.softwareKey ? ' checked' : '') + '> This is a Linux or Windows service</label>' + ticks('publish', 'Sends', types, v.publish) + ticks('receive', 'Receives', types, v.receive) + '<details' + (v.flow ? ' open' : '') + '><summary>Start an installed flow</summary>' + area('flow', 'Flow (JSON: id, sha256, starts, firstAt, intervalMs)', v.flow ? JSON.stringify(v.flow, null, 1) : '') + '</details>'; },
subscriptions: function () { return pick('receiver', 'Receiver', ends, v.receiver) + ticks('types', 'Event types', types, v.types) + ticks('groups', 'Groups', Registry.live(r.groups), v.groups) + pick('publisher', 'From', ends, v.publisher, 'Any sender') + pick('device', 'Only from this device', devs, v.device, 'Any device') + pick('mode', 'Act', [['immediate', 'On arrival'], ['scheduled', 'On schedule']], v.mode) + area('where', 'Only if, one per line: field = value', pairs(v.where)); }
}[kind]() + '<div id="errors" class="error" role="alert"></div><div class="row"><button class="main">Continue</button>' + btn('Cancel', 'close') + '</div></form>');
}
function readForm(f) {
var kind = draft.kind, d = new FormData(f), v = {}, all = function (k) { return d.getAll(k); }, text = function (k) { return String(d.get(k) || '').trim(); }, r = api.state.registry;
if (kind === 'types') { v.fields = readPairs(text('fields')); v.example = readPairs(text('example')); Object.keys(v.example).forEach(function (k) { v.example[k] = typed(v.example[k], v.fields[k]); }); }
else if (kind === 'groups') v.types = all('types');
else if (kind === 'endpoints') {
v.device = text('device'); v.publish = all('publish'); v.receive = all('receive');
if (text('applet')) v.applet = text('applet'); if (d.get('softwareKey')) v.softwareKey = true;
if (text('flow')) try { v.flow = JSON.parse(text('flow')); } catch (e) { throw new Error('The flow is not valid JSON.'); }
} else {
v = { receiver: text('receiver'), types: all('types'), groups: all('groups'), mode: text('mode') };
['publisher', 'device'].forEach(function (k) { if (text(k)) v[k] = text(k); });
var where = readPairs(text('where')), first = r.types[Registry.resolve(v, r)[0]];
if (Object.keys(where).length) { v.where = {}; Object.keys(where).forEach(function (k) { v.where[k] = typed(where[k], first && first.fields[k]); }); }
}
return { op: 'put', kind: kind, id: text('id'), value: v };
}
function dialog(title, body) { var d = $('#dialog'); d.innerHTML = '<h2 id="dialog-title">' + esc(title) + '</h2>' + body; if (!d.open) d.showModal(); d.scrollTop = 0; }
function review(c) {
var p = api.plan(c), li = function (l, head) { return l.length ? '<p><b>' + head + '</b></p><ul>' + l.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : ''; };
draft = { change: c, seen: Registry.seenText(c, p) };
dialog(change(c), (c.uid ? '<p class="dim">Proposed by ' + esc(c.by) + ', ' + when(c.proposed_at) + '</p>' : '') + (c.reason ? '<p>' + esc(c.reason) + '</p>' : '') + (c.op === 'put' ? '<pre>' + esc(JSON.stringify(c.value, null, 1)) + '</pre>' : '') +
li(p.errors.map(function (e) { return e.message; }), 'This cannot be applied') + li(p.effects, 'Also') + li(p.routes_added, 'Starts') + li(p.routes_removed, 'Stops') + (p.noop ? '<p>' + (c.op === 'delete' ? 'This is already gone.' : 'The registry already has this.') + '</p>' : p.ok && !p.routes_added.length && !p.routes_removed.length ? '<p>No change to who hears what.</p>' : '') +
'<div id="errors" class="error" role="alert"></div><div class="row">' + (p.ok && !p.noop && c.state !== 'failed' ? btn(c.op === 'delete' ? 'Remove' : 'Apply', 'apply', '', true) : '') + (c.uid ? btn('Decline', 'decline', c.uid) : p.ok && !p.noop ? btn('Save for later', 'later') : '') + btn('Close', 'close') + '</div>');
}
async function working(fn) {
var all = $('#dialog').querySelectorAll('button'), box = $('#errors');
all.forEach(function (b) { b.disabled = true; }); if (box) box.textContent = 'Working…';
try { said = await fn() || ''; $('#dialog').close(); }
catch (e) {
if (e.code === 'look_again' && draft.change) { review(api.state.changes.filter(function (c) { return c.uid === draft.change.uid; })[0] || draft.change); box = $('#errors'); }
all.forEach(function (b) { b.disabled = false; }); if (box) box.textContent = e.message;
}
render();
}
var DO = {
refresh: function () { said = ''; $('#message').textContent = 'Checking…'; refresh('Refresh'); },
view: function (a) { view = a; said = ''; render(); },
kind: function (a) { view = 'registry'; render(); document.getElementById('kind-' + a).scrollIntoView(); document.getElementById('add-' + a).focus(); },
sort: function (a) { var p = a.split('|'), s = sorts[p[0]], i = Number(p[1]); sorts[p[0]] = { col: i, dir: s && s.col === i ? -s.dir : 1 }; render(); },
add: function (a) { openForm(a); }, edit: function (a) { openForm.apply(null, a.split('|')); },
remove: function (a) { var p = a.split('|'); review({ op: 'delete', kind: p[0], id: p[1] }); },
fix: function (a) { var p = api.state.problems[Number(a)]; review(Object.assign({ reason: p.text }, p.fix)); },
review: function (a) { review(api.state.changes.filter(function (c) { return c.uid === a; })[0]); },
close: function () { $('#dialog').close(); },
apply: function () { working(async function () { var c = draft.change; if (!c.uid) c = draft.change = (await api.propose(c, 'The owner')).change; await api.approve(c.uid, draft.seen); await api.check('After a change'); return 'Applied.'; }); },
later: function () { working(async function () { var r = await api.propose(draft.change, 'The owner'); return r.change.local ? 'Kept until this page closes.' : 'Saved for later.'; }); },
decline: function (a) { working(async function () { await api.decline(a); return 'Declined.'; }); },
copy: async function () { var p = $('#prompt'), b = $('#copy-'); try { await navigator.clipboard.writeText(p.value); b.textContent = 'Copied'; } catch (e) { p.focus(); p.select(); } },
install: async function () { try { await installs('POST'); } catch (e) { $('#message').textContent = 'Not added: ' + e.message; return; } refresh('Added'); },
uninstall: async function () { if (!confirm('Remove Event Registry from My applets? Your event types and subscriptions stay as they are.')) return; try { await installs('DELETE'); } catch (e) { $('#message').textContent = 'Not removed: ' + e.message; return; } refresh('Removed'); }
};
document.addEventListener('click', function (ev) { var b = ev.target.closest('[data-do]'); if (b) { ev.preventDefault(); DO[b.dataset.do](b.dataset.arg); } });
document.addEventListener('submit', async function (ev) {
ev.preventDefault();
if (ev.target.getAttribute('id') === 'form') {
try { var c = readForm(ev.target), p = api.plan(c); if (!p.ok) { $('#errors').innerHTML = p.errors.map(function (e) { return esc(e.message); }).join('<br>'); return; } review(c); } catch (e) { $('#errors').textContent = e.message; }
} else {
said = 'Settings saved.';
for (var k in Applet.SETTINGS) {
var d = Applet.SETTINGS[k], el = document.getElementById('set-' + k), v = d.type === 'boolean' ? el.checked : d.type === 'integer' ? Number(el.value) : el.value;
if (v !== api.state.settings[k]) try { await api.set(k, v); } catch (e) { said = 'Not saved: ' + e.message; break; }
}
document.activeElement.blur(); render(); refresh('Settings');
}
});
document.addEventListener('visibilitychange', function () { if (!document.hidden && !timer && api.state.settings.refresh_seconds) refresh('Timer', true); });
window.addEventListener('storage', function () { if (session() !== token) location.reload(); });
window.addEventListener('resize', map);
refresh('The page opened');
})();
