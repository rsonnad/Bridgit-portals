// The orchestration, as data. Flow.run follows `steps` in this order and records each one, so what the
// Setup page and orchestration.json show is what runs. applet.js supplies one function per step id.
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
  // Runs steps from `from` (or the first) up to and including `until`. A step returns text for the trace.
  // Throwing follows on_fail: continue goes on; stop and wait end the run with that state.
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
if (typeof module !== 'undefined') module.exports = Flow;
