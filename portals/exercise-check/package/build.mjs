// Builds applet.json from card.html (embeds the card text and its SHA-256). Run: node build.mjs from this folder.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const dir = new URL('.', import.meta.url);
const card = readFileSync(new URL('card.html', dir), 'utf8');

const pkg = {
  format: 'bridgit-template/1',
  id: 'exercise-check',
  version: '1.2.4',
  kind: 'applet',
  name: 'Exercise check',
  summary: 'Move for 20-60 seconds in front of the phone: it tracks 33 body points in every frame, finds your moves, counts reps and scores strength, cardio, balance and mobility, with calories and an AI judge’s second opinion.',
  runtime: { adapter: 'bridgit.package.v1', applet_key: 'exercise-check', status: 'installable_package', supports_dynamic_execution: false },
  config_schema: {
    type: 'object',
    properties: {
      camera: { type: 'string', enum: ['front', 'rear'] },
      seconds: { type: 'integer', minimum: 20, maximum: 60 },
      weight_kg: { type: 'integer', minimum: 30, maximum: 200 },
      voice: { type: 'boolean' },
    },
    required: ['camera', 'seconds', 'weight_kg', 'voice'],
    additionalProperties: false,
  },
  defaults: { camera: 'front', seconds: 45, weight_kg: 70, voice: true },
  observation_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  metrics: [],
  processing: { tables: [{ id: 'workouts', label: 'Workouts', keep_days: 365, max_rows: 1000,
    columns: { result: { type: 'json', label: 'Workout result', description: 'One completed workout: kind and at (milliseconds), label, numeric metrics (score, calories), items of moves with reps/seconds, and judge answers with value/confidence. No images or free text.' } } }] },
  permissions: { required: ['camera', 'interactions', 'judgment', 'speaker', 'applet_data'], optional: [], remote: ['Your workout summary (no pictures) goes to a cloud AI model for a second opinion, after owner approval.'], automatic_grants: false },
  lifecycle: {
    states: ['awaiting_owner', 'active', 'paused', 'removed'],
    start: 'The owner approves the package once on the phone; the phone creates the card.',
    stop: 'Nothing runs in the background: the camera is on only while a set is being tracked on the open card.',
    delete: 'Remove deletes the card and its permissions.',
  },
  migration: { strategy: 'explicit_owner_opt_in', from: '1.2.3', rules: ['A revision that adds a permission waits for the owner.'], rollback: 'Install the earlier revision as an update.' },
  ui: {
    inputs: {
      camera: { label: 'Camera', help: 'front: you see yourself while you move.' },
      seconds: { label: 'Default length of a set (seconds)', help: '20 to 60. You can pick another on the card.' },
      weight_kg: { label: 'Weight in kg (for calories)', help: 'Changeable on the card.' },
      voice: { label: 'Spoken countdown', help: 'The phone says 3, 2, 1, go and reads out your score.' },
    },
    card: {
      asset: 'card.html',
      title: 'Exercise check',
      data: { camera: { $input: 'camera' }, seconds: { $input: 'seconds' }, weight_kg: { $input: 'weight_kg' }, voice: { $input: 'voice' } },
    },
    portal: { records: { kind: 'workout', title: 'Workouts', table: 'workouts', column: 'result' } },
  },
  data_policy: {
    backend_default: 'device_only',
    device_only: { server_registration: false, uploads: false, remote_models: true, derived_telemetry: false, queue: false },
    scope: ['device_id', 'applet_instance_id'],
    sharing: { role: 'none', people: 'Only you see your results: on the phone, and on your private web portal if you turn it on.' },
    retention: {
      local: 'Body points and small replay pictures stay in the phone’s memory for 15 minutes after a set, then are deleted. Workout summaries are saved in the declared Workouts table for 365 days.',
      server: 'Only if you turn on the web portal for this applet: each set’s scores, calories, moves and reps (numbers and words, never pictures), kept 30 days in your private portal. The judge gets only the numbers listed on the card; Bridgit keeps nothing from it.',
    },
    enable: 'Owner approval on the phone.',
    disable: 'Remove on the phone.',
    execution: 'Body tracking runs on the phone with ML Kit (offline, free): no picture leaves the phone. After each set the card sends a short summary of numbers to the Jev judge through Bridgit for its second opinion (one cheap text call).',
  },
  budget: { day_usd: 1, month_usd: 10 },
  assets: { 'card.html': { media_type: 'text/html', text: card, sha256: createHash('sha256').update(card, 'utf8').digest('hex') } },
};

pkg.ui.practices = {
  "contract": "bridgit-practices/1",
  "catalog": "1.0.0",
  "review": {
    "decision": "no-new-practice",
    "reason": "Body tracking runs locally. The optional hosted judgment uses summary numbers. Limit polling after disconnect and distinguish an unreported judgment price from a reported charge.",
    "practice_ids": [
      "GOV-001",
      "PERF-001",
      "STATE-003",
      "DATA-003",
      "UI-001",
      "visible-review",
      "capture-when-ready",
      "frame-guidance",
      "recover-save-failures",
      "one-primary-action",
      "UI-002",
      "UI-003",
      "A11Y-002",
      "LAYOUT-001",
      "UPGRADE-003"
    ]
  },
  "exceptions": [
    {
      "id": "exercise-check-custom-card-1-2-2",
      "practice": "UI-001",
      "target": "/assets/card.html",
      "reason": "The custom card coordinates native capture with live pose timing and replay.",
      "alternative": "Move these controls to managed components when they support this interaction.",
      "acceptance": [
        "Verify capture, explicit stop and bounded retries after loss of the phone."
      ],
      "review_on": "next change to the custom card"
    }
  ]
};
const out = JSON.stringify(pkg, null, 1) + '\n';
writeFileSync(new URL('applet.json', dir), out);
console.log(`applet.json: ${out.length} bytes; card.html: ${Buffer.byteLength(card)} bytes`);
