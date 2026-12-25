// Chef's Helper orchestration: the one source of the applet's work.
// Each flow says what starts it, what must hold first, its steps in order, where each step runs (a node or part id
// of topology.js), what it needs, what it writes and what happens when it fails. `run` is the exact step the phone's
// workflow engine executes. build.mjs writes processing.flows from `run` and orchestration.json from the rest, so
// what the page shows, what an agent reads and what the phone does cannot drift apart.
var Orchestration = (function () {
  'use strict';
  var SESSION_S = 3600, TIP_GAP_S = 45, CHECK_S = 10, QUEUE_S = 30, CLOSE_S = 60, STALE_S = 45, READ_LIMIT_S = 120;
  var MAX_PROBLEM_ROWS_PER_HOUR = 12;
  var SERVICE = 'chef.signed-edition-budget.v2';
  var PROBLEM = 'A check did not finish. Look at the camera, the connection and the budget.';
  var EXPIRED = 'Session ended after one hour';
  var is = function (column, value) { return { column: column, is: value }; };
  var noItems = { step: 'look.items', exists: false };

  // The steps after a photo has been marked as being read; the same for one photo handed over and one taken from the queue.
  function reading(row, photo) {
    return [
      { id: 'look', label: 'List the ingredients in the photo', runs_on: 'kitchen_analysis',
        needs: ['the kept photo', 'internet', 'budget', 'the published edition'], writes: null,
        on_failure: 'Refused: the photo is marked failed and can be read again. No answer or a server error: the run stops and is never repeated by itself, because it may have been charged.',
        run: { type: 'service', service: SERVICE, operation: 'scan', photo: photo, on_error: 'skip' } },
      { id: 'unread', label: 'Mark the photo failed', runs_on: 'cooking_phone.tables', only_when: 'the analysis was refused',
        needs: [], writes: 'photos.status', on_failure: 'The photo stays marked as being read and counts as interrupted after 2 minutes.',
        run: { type: 'update', table: 'photos', row: row, only_if: noItems, set: { status: 'failed' } } },
      { id: 'halt', label: 'Stop here', runs_on: 'cooking_phone.engine', only_when: 'the analysis was refused',
        needs: [], writes: null, on_failure: null, run: { type: 'stop', only_if: noItems } },
      { id: 'save', label: 'Save the ingredients', runs_on: 'cooking_phone.tables', needs: ['the analysis answer'], writes: 'ingredients',
        on_failure: 'The run stops; the photo counts as interrupted and can be read again.',
        run: { type: 'record', table: 'ingredients', for_each: { $step: 'look.items' },
          row: { label: { $item: 'label' }, category: { $item: 'category' }, note: { $item: 'note' }, photo: photo } } },
      { id: 'done', label: 'Mark the photo read', runs_on: 'cooking_phone.tables', needs: [], writes: 'photos.status',
        on_failure: 'The ingredients are kept; the photo counts as interrupted.',
        run: { type: 'update', table: 'photos', row: row, set: { status: 'done', items: { $step: 'save.count' } } } }
    ];
  }

  var FLOWS = [
    { id: 'read', name: 'Read kitchen photo', purpose: 'Turn one kitchen photo into ingredients.',
      trigger: { says: 'You tap Read kitchen photos on the cooking phone; one run per unread photo.',
        run: { type: 'called', with: { row: 'text', photo: 'text', area: 'text' } } },
      limits: { max_paid_per_day: 200 },
      steps: [
        { id: 'claim', label: 'Mark the photo as being read', runs_on: 'cooking_phone.tables', needs: ['the photo row'], writes: 'photos.status',
          on_failure: 'The run stops before anything is sent.',
          run: { type: 'update', table: 'photos', row: { $trigger: 'with.row' }, set: { status: 'reading', read_at: { $trigger: 'at' } } } }
      ].concat(reading({ $trigger: 'with.row' }, { $trigger: 'with.photo' })) },

    { id: 'queue', name: 'Read queued photos', purpose: 'Read photos asked for from another device or by an agent, one at a time.',
      trigger: { says: 'Every ' + QUEUE_S + ' seconds, only while a photo is marked queued.', run: { type: 'interval', seconds: QUEUE_S } },
      gate: { says: 'At least one photo is queued.', run: { count: { table: 'photos', where: is('status', 'queued') }, at_least: 1 } },
      limits: { max_paid_per_day: 100 },
      steps: [
        { id: 'next', label: 'Take the newest queued photo', runs_on: 'cooking_phone.tables', needs: ['a queued photo'], writes: null,
          on_failure: 'The run stops; the photo stays queued for the next turn.',
          run: { type: 'lookup', table: 'photos', where: is('status', 'queued'), limit: 1 } },
        { id: 'claim', label: 'Mark the photo as being read', runs_on: 'cooking_phone.tables', needs: [], writes: 'photos.status',
          on_failure: 'The run stops before anything is sent; the photo stays queued.',
          run: { type: 'update', table: 'photos', row: { $step: 'next.row.id' }, set: { status: 'reading', read_at: { $trigger: 'at' } } } }
      ].concat(reading({ $step: 'next.row.id' }, { $step: 'next.row.photo' })) },

    { id: 'watch', name: 'Watch cooking', purpose: 'Look at the worktop and offer a timely suggestion.',
      trigger: { says: 'Every ' + CHECK_S + ' seconds, only during a cooking session.', run: { type: 'interval', seconds: CHECK_S } },
      gate: { says: 'A session was started in the last hour and has not been stopped.',
        run: { count: { table: 'activity', hours: 1, where: is('watching', true) }, at_least: 1 } },
      limits: { max_paid_per_day: 500 },
      steps: [
        { id: 'look', label: 'Check the worktop', runs_on: 'cooking_phone.engine',
          needs: ['an active session', 'camera', 'internet', 'budget', 'the published edition'], writes: 'activity',
          on_failure: 'Refused or no camera: the check is skipped and the next one runs ' + CHECK_S + ' seconds later. No answer: the run stops there. Nothing is repeated.',
          // One engine step; these are its stages, in order, as the phone carries them out.
          stages: [
            { id: 'gate', label: 'Session still on?', runs_on: 'cooking_phone.tables', does: 'Reads the newest settings; stops quietly if the session ended or changed.' },
            { id: 'capture', label: 'Take a frame', runs_on: 'cooking_phone.camera', does: 'One frame from the chosen lens, kept in memory only.' },
            { id: 'analyse', label: 'Look at the frame', runs_on: 'kitchen_analysis', does: 'Sends the frame, goals, ingredients and last tip; gets back what is happening and perhaps a tip.' },
            { id: 'record', label: 'Write it down', runs_on: 'cooking_phone.tables', does: 'Saves the action and tip as text. A tip less than ' + TIP_GAP_S + ' seconds after the last, or the same tip again, is dropped.' },
            { id: 'speak', label: 'Say the tip', runs_on: 'cooking_phone.speaker', does: 'Speaks a new tip, unless muted or stopped in the meantime.' }
          ],
          run: { type: 'service', service: SERVICE, operation: 'observe', session_s: SESSION_S, tip_gap_s: TIP_GAP_S, on_error: 'skip' } },
        { id: 'problem', label: 'Note a failed check', runs_on: 'cooking_phone.tables', only_when: 'the check was refused or had no camera',
          needs: [], writes: 'activity', on_failure: 'Nothing is noted; the page still shows that no fresh check arrived.',
          run: { type: 'record', table: 'activity', row: { kind: 'problem', action: PROBLEM },
            only_if: { all: [{ step: 'look.cooking', exists: false }, { step: 'look.skipped', exists: false },
              { count: { table: 'activity', hours: 1, where: is('kind', 'problem') }, below: MAX_PROBLEM_ROWS_PER_HOUR }] } } }
      ] },

    { id: 'close', name: 'Close an expired session', purpose: 'End a session nobody stopped after one hour, and say so in the history.',
      trigger: { says: 'Every ' + CLOSE_S + ' seconds, only while an expired session is still open.', run: { type: 'interval', seconds: CLOSE_S } },
      gate: { says: 'A session is still open and it started more than an hour ago.',
        run: { all: [{ count: { table: 'activity', where: is('watching', true) }, at_least: 1 },
          { count: { table: 'activity', hours: 1, where: is('watching', true) }, below: 1 }] } },
      limits: {},
      steps: [
        { id: 'open', label: 'Find the open session', runs_on: 'cooking_phone.tables', needs: [], writes: null, on_failure: 'Tried again a minute later.',
          run: { type: 'lookup', table: 'activity', where: is('watching', true), limit: 1 } },
        { id: 'end', label: 'Close it', runs_on: 'cooking_phone.tables', needs: [], writes: 'activity.watching', on_failure: 'Tried again a minute later. No capture happens either way.',
          run: { type: 'update', table: 'activity', row: { $step: 'open.row.id' }, set: { watching: false } } },
        { id: 'note', label: 'Add it to the history', runs_on: 'cooking_phone.tables', needs: [], writes: 'activity', on_failure: 'The session is closed without a history line.',
          run: { type: 'record', table: 'activity', row: { kind: 'event', action: EXPIRED } } }
      ] }
  ];

  // The session is the only long-lived state: the newest activity row of kind settings.
  var SESSION = {
    state_in: 'activity (newest row of kind settings): watching, started_at, goals, camera, muted',
    states: [
      { id: 'blocked', label: 'Not ready', means: 'A required device or part is missing or off.' },
      { id: 'ready', label: 'Ready', means: 'No session. Nothing is captured.' },
      { id: 'starting', label: 'Starting', means: 'Session on, first check not back yet.' },
      { id: 'waiting', label: 'Watching', means: 'Checks arrive; no cooking seen yet.' },
      { id: 'cooking', label: 'Cooking', means: 'The last check saw cooking.' },
      { id: 'stalled', label: 'No fresh check', means: 'Session on, but no check came back for ' + STALE_S + ' seconds.' },
      { id: 'expired', label: 'Session over', means: 'The hour is up; capture has stopped and the session is being closed.' }
    ],
    transitions: [
      { from: ['ready'], to: 'starting', on: 'start', by: 'you or an agent, on the cooking phone', guard: 'every required part of the topology is available' },
      { from: ['starting', 'waiting', 'stalled'], to: 'cooking', on: 'a check sees cooking', by: 'watch' },
      { from: ['starting', 'cooking', 'stalled'], to: 'waiting', on: 'a check sees no cooking', by: 'watch' },
      { from: ['starting', 'waiting', 'cooking'], to: 'stalled', on: STALE_S + ' seconds without a check', by: 'time' },
      { from: ['starting', 'waiting', 'cooking', 'stalled'], to: 'ready', on: 'stop', by: 'you or an agent, from any device' },
      { from: ['starting', 'waiting', 'cooking', 'stalled'], to: 'expired', on: 'one hour', by: 'time' },
      { from: ['expired'], to: 'ready', on: 'the session is closed', by: 'close' }
    ]
  };

  var copy = function (v) { return JSON.parse(JSON.stringify(v)); };

  /** processing.flows, exactly as the phone installs them. */
  function packageFlows() {
    return FLOWS.map(function (f) {
      var out = { id: f.id, name: f.name, trigger: copy(f.trigger.run) };
      if (f.gate) out.only_if = copy(f.gate.run);
      Object.keys(f.limits).forEach(function (k) { out[k] = f.limits[k]; });
      out.steps = f.steps.map(function (s) { return Object.assign({ id: s.id }, copy(s.run)); });
      return out;
    });
  }
  /** The readable declaration: everything but the engine bodies, which processing.flows already holds. */
  function declaration() {
    return {
      format: 'chef-orchestration/1',
      timing: { check_every_s: CHECK_S, session_s: SESSION_S, tip_gap_s: TIP_GAP_S, stale_after_s: STALE_S, queue_every_s: QUEUE_S, read_limit_s: READ_LIMIT_S },
      session: copy(SESSION),
      flows: FLOWS.map(function (f) {
        return { id: f.id, name: f.name, purpose: f.purpose, trigger: f.trigger.says, gate: f.gate ? f.gate.says : null, limits: copy(f.limits),
          steps: f.steps.map(function (s) { var o = copy(s); delete o.run; return o; }) };
      })
    };
  }
  return { FLOWS: FLOWS, SESSION: SESSION, SESSION_MS: SESSION_S * 1000, CHECK_MS: CHECK_S * 1000, STALE_MS: STALE_S * 1000, READ_LIMIT_MS: READ_LIMIT_S * 1000,
    EXPIRED: EXPIRED, packageFlows: packageFlows, declaration: declaration };
})();
if (typeof module !== 'undefined') module.exports = Orchestration;
