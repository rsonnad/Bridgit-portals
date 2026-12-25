// Chef's Helper topology: which devices the applet uses, what runs where and how they connect. The declaration is
// shown on the page and written to topology.json; resolve() checks it against what is known right now, and the
// answer decides whether a session may start.
var Topology = (function () {
  'use strict';
  var NODES = [
    { id: 'cooking_phone', label: 'Cooking phone', kind: 'phone', where: 'In the kitchen, facing the worktop', required: true,
      platform: 'Android phone or tablet with Bridgit', count: 1,
      role: 'Runs every flow, takes the frames, keeps the tables and speaks the tips.',
      parts: [
        { id: 'engine', label: 'Flows', required: true, runs: 'All four flows, in Bridgit’s workflow engine, with the page open or closed.' },
        { id: 'camera', label: 'Camera', required: true, options: ['rear', 'front'], runs: 'One frame per check, from the lens you choose.' },
        { id: 'tables', label: 'Tables', required: true, runs: 'Photos, ingredients and the session. The master copy.' },
        { id: 'speaker', label: 'Speaker', required: false, runs: 'Says new tips.', without: 'Tips are still written on the page.' }
      ] },
    { id: 'kitchen_analysis', label: 'Kitchen analysis', kind: 'hosted service', where: 'Bridgit’s cloud', required: true, platform: 'GLM 5.3 Flash through OpenRouter', count: 1,
      role: 'Lists ingredients in a photo; describes a cooking frame and may suggest a tip. Keeps no frames.' },
    { id: 'portal_copy', label: 'Portal copy', kind: 'hosted service', where: 'Your Bridgit account', required: false, platform: 'Bridgit portal', count: 1,
      role: 'A copy of the tables for your other devices, and changes waiting for the phone.', without: 'everything still works on the cooking phone.' },
    { id: 'viewer', label: 'Another device', kind: 'browser', where: 'Anywhere you are signed in', required: false, platform: 'Any web browser', count: 'any',
      role: 'Shows the session. The owner can also stop, mute, change goals and queue photos.', without: 'use the cooking phone.' },
    { id: 'agent', label: 'Your agent', kind: 'agent', where: 'Anywhere it can reach the phone', required: false, platform: 'Any agent paired with the phone', count: 'any',
      role: 'Sets up the applet, reads its state and starts, stops or steers a session.', without: 'use the page.' }
  ];
  var LINKS = [
    { id: 'analysis', from: 'cooking_phone', to: 'kitchen_analysis', required: true, over: 'Internet (HTTPS)',
      carries: 'Up: a photo or frame, goals, ingredients, last tip. Down: ingredients, or the action and a tip.', if_down: 'The check is skipped; the next one runs 10 seconds later.' },
    { id: 'sync', from: 'cooking_phone', to: 'portal_copy', required: false, over: 'Internet (HTTPS)',
      carries: 'Up: table rows and kitchen photos. Down: your changes from other devices.', if_down: 'Rows wait on the phone and changes wait in the account.' },
    { id: 'view', from: 'viewer', to: 'portal_copy', required: false, over: 'Internet (HTTPS, signed in)',
      carries: 'The copied tables, and changes for the phone.', if_down: 'The page says when it last heard from the phone.' },
    { id: 'control', from: 'agent', to: 'cooking_phone', required: false, over: 'The phone’s Bridgit API (local network, private network or relay)',
      carries: 'Settings, state, topology and commands.', if_down: 'The session carries on without the agent.' }
  ];
  var PARTS = {};
  NODES.forEach(function (n) { PARTS[n.id] = n; (n.parts || []).forEach(function (p) { PARTS[n.id + '.' + p.id] = p; }); });

  // ok: seen working or present · idle: optional and not in use · unknown: this page can't tell · down: known not to work
  function put(status, why) { return { status: status, why: why || null }; }
  function hardware(v, what) { return v === 'present' ? put('ok') : v === 'absent' ? put('down', 'This device has no ' + what + '.') : put('unknown', 'Not checked from here.'); }

  /**
   * The topology now. Facts are what a host can observe; anything it leaves out stays unknown and never blocks:
   * { phone: {name, installed, paused, online, camera, speaker, seen_at}, analysis: {ok, at, why}, budget: 'ok'|'warning'|'out',
   *   portal: {on, synced_at}, here: 'cooking_phone'|'viewer'|'agent', camera: 'rear'|'front' }
   */
  function resolve(facts) {
    var f = facts || {}, p = f.phone || {}, at = {};
    at['cooking_phone.engine'] = p.installed === false ? put('down', 'Chef’s Helper isn’t installed on this device.')
      : p.paused === true ? put('down', 'The applet is paused.') : p.online === false ? put('down', 'The phone hasn’t checked in lately.')
      : p.installed === true ? put('ok') : put('unknown', 'Not checked from here.');
    at['cooking_phone.camera'] = hardware(p.camera, 'camera');
    if (f.camera) at['cooking_phone.camera'].using = f.camera;
    at['cooking_phone.tables'] = p.installed === false ? put('down', 'Installed with the applet.') : p.installed === true ? put('ok') : put('unknown', 'Not checked from here.');
    at['cooking_phone.speaker'] = hardware(p.speaker, 'speaker');
    at.kitchen_analysis = f.budget === 'out' ? put('down', 'The budget for this period is used up.')
      : f.analysis && f.analysis.ok === false ? put('warn', f.analysis.why || 'The last check did not come back.')
      : f.analysis && f.analysis.ok ? put('ok') : put('unknown', 'Tried with the first check.');
    at.portal_copy = f.portal && f.portal.on ? put('ok') : f.portal && f.portal.on === false ? put('idle', 'Not in use.') : put('unknown', 'Not checked from here.');
    at.viewer = f.here === 'viewer' ? put('ok', 'You are here.') : put('idle', 'Not in use.');
    at.agent = f.here === 'agent' ? put('ok', 'You are here.') : put('idle', 'Not in use from here.');
    var order = ['ok', 'unknown', 'warn', 'down'];
    var nodes = NODES.map(function (n) {
      var parts = (n.parts || []).map(function (x) { return Object.assign({ id: x.id, label: x.label, required: x.required, runs: x.runs, without: x.without || null, options: x.options || null }, at[n.id + '.' + x.id]); });
      var own = at[n.id];
      if (!own) { // a device is as good as the worst of its required parts
        var worst = parts.filter(function (x) { return x.required; }).reduce(function (a, b) { return order.indexOf(b.status) > order.indexOf(a.status) ? b : a; });
        own = put(worst.status, worst.why);
      }
      return Object.assign({ id: n.id, label: n.id === 'cooking_phone' && p.name ? p.name : n.label, role_label: n.label, kind: n.kind, where: n.where, required: n.required,
        platform: n.platform, role: n.role, without: n.without || null, here: f.here === n.id, parts: parts }, own);
    });
    var byId = {}; nodes.forEach(function (n) { byId[n.id] = n; });
    var links = LINKS.map(function (l) {
      var a = byId[l.from].status, b = byId[l.to].status, bad = [a, b].indexOf('down') >= 0;
      var s = bad ? 'down' : [a, b].indexOf('idle') >= 0 ? 'idle' : [a, b].indexOf('warn') >= 0 ? 'warn' : a === 'ok' && b === 'ok' ? 'ok' : 'unknown';
      return Object.assign({}, l, { status: s });
    });
    var blockers = [];
    nodes.forEach(function (n) {
      if (!n.required) return;
      if (!n.parts.length && n.status === 'down') blockers.push({ id: n.id, label: n.label, why: n.why });
      n.parts.forEach(function (x) { if (x.required && x.status === 'down') blockers.push({ id: n.id + '.' + x.id, label: x.label, why: x.why }); });
    });
    return { nodes: nodes, links: links, blockers: blockers, ready: blockers.length === 0 };
  }
  function declaration() { return JSON.parse(JSON.stringify({ format: 'chef-topology/1', nodes: NODES, links: LINKS })); }
  return { NODES: NODES, LINKS: LINKS, has: function (id) { return !!PARTS[id]; }, resolve: resolve, declaration: declaration };
})();
if (typeof module !== 'undefined') module.exports = Topology;
