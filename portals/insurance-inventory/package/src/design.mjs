// The applet's design in one place: settings, tables, the orchestration flow and the device topology.
// build.mjs turns it into applet.json, and the words shown on the applet's page are made from the same objects,
// so what the page says about the flow, the devices and the settings is what the package does.
export const VERSION = '3.1.0';

const from = (kind, path) => ({ ['$' + kind]: path });
const text = (label, description) => ({ type: 'text', label, ...(description ? { description } : {}) });

// ---- Settings: config_schema values, changed through the installed applet's update API ----------------------------
export const SETTINGS = {
  room: {
    schema: { type: 'string', maxLength: 40 }, default: '',
    label: 'Room for Take photos', help: 'Every photo from the Take photos button gets this room. Leave it empty to have the room worked out from each photo.',
  },
  items_per_photo: {
    schema: { type: 'integer', minimum: 1, maximum: 30 }, default: 30,
    label: 'Items to list per photo, at most', help: '1 to 30, most valuable first.',
  },
  photo_reads_per_day: {
    schema: { type: 'integer', minimum: 1, maximum: 500 }, default: 300,
    label: 'Photos to read a day, at most', help: '1 to 500. The spending budget can stop reading sooner.',
  },
};
export const BUDGET = { day_usd: 1, month_usd: 10 };

// ---- State kept on the device ---------------------------------------------------------------------------------------
export const TABLES = [
  { id: 'photos', label: 'Photos', keep_days: 3650, max_rows: 1000, columns: {
    photo: { type: 'photo', label: 'Photo' },
    status: { type: 'choice', label: 'Status', options: ['new', 'reading', 'done', 'failed'] },
    items: { type: 'integer', label: 'Items' },
    taken_at: { type: 'time', label: 'Taken' },
    room: text('Room', 'Set by the room button or the room setting; otherwise filled in when the photo is read.'),
    tried_at: { type: 'time', label: 'Last tried', description: 'When reading this photo last started. A photo that is still New but has this time was not finished.' },
    cost_usd: { type: 'number', label: 'Cost' },
    model: text('Model', 'The model that read the photo.') } },
  { id: 'items', label: 'Items', keep_days: 3650, max_rows: 1000, columns: {
    label: text('Item'), category: text('Category'), brand: text('Brand'), model: text('Model'),
    quantity: { type: 'integer', label: 'Qty' }, condition: text('Condition'),
    new_usd: { type: 'number', label: 'New', description: 'Estimated price of one, bought new today, in US dollars.' },
    used_usd: { type: 'number', label: 'Used', description: 'Estimated resale price of one in its visible condition, in US dollars.' },
    insurable: { type: 'boolean', label: 'Insurable' }, note: text('Note'),
    confidence: { type: 'number', label: 'Confidence' }, box: text('Box'), photo: { type: 'photo', label: 'Photo' },
    room: text('Room') } },
  { id: 'setup', label: 'Setup', keep_days: 3650, max_rows: 200, columns: {
    room: text('Room for Take photos', 'Empty: worked out from each photo.'),
    items_per_photo: { type: 'integer', label: 'Items per photo' },
    photo_reads_per_day: { type: 'integer', label: 'Photo reads a day' },
    edition: text('Edition'),
    since: { type: 'time', label: 'Recorded' } } },
];

// ---- Orchestration ----------------------------------------------------------------------------------------------------
// Each entry is one flow step as the engine runs it, with the words the page shows for it (says). Steps with the same
// words are the two sides of one choice.
const setupRow = {
  room: from('input', 'room'), items_per_photo: from('input', 'items_per_photo'),
  photo_reads_per_day: from('input', 'photo_reads_per_day'), edition: VERSION, since: from('trigger', 'at'),
};
const roomGiven = { trigger: 'with.room', is_not: '' };
const roomMissing = { any: [{ trigger: 'with.room', exists: false }, { trigger: 'with.room', is: '' }] };
const itemRow = room => ({
  ...Object.fromEntries(['label', 'category', 'brand', 'model', 'quantity', 'condition', 'new_usd', 'used_usd', 'insurable']
    .map(k => [k, from('item', k)])),
  note: from('item', 'insurable_note'), confidence: from('item', 'confidence'), box: from('item', 'box'),
  photo: from('trigger', 'with.photo'), room,
});
const done = extra => ({ status: 'done', items: from('step', 'look.count'), cost_usd: from('step', 'look.cost_usd'), model: from('step', 'look.model'), ...extra });

const READ = [
  { says: 'Note the settings in use, if they changed since the last reading.', step:
    { id: 'last', type: 'lookup', table: 'setup', limit: 1 } },
  { says: 'Note the settings in use, if they changed since the last reading.', step:
    { id: 'settings', type: 'record', table: 'setup', row: setupRow, only_if: { any: [
      { step: 'last.count', below: 1 },
      ...['room', 'items_per_photo', 'photo_reads_per_day'].map(k => ({ step: 'last.row.' + k, is_not: from('input', k) })),
      { step: 'last.row.edition', is_not: VERSION }] } } },
  { says: 'Stamp the photo with the time of this try.', step:
    { id: 'begin', type: 'update', table: 'photos', row: from('trigger', 'with.row'), set: { tried_at: from('trigger', 'at') } } },
  { says: 'Send the photo to the appraisal service, which lists the items with prices.', step:
    { id: 'look', type: 'service', service: 'appraise.signed-edition-budget.v2', operation: 'appraise',
      photo: from('trigger', 'with.photo'), max_items: from('input', 'items_per_photo') } },
  { says: 'Save every item, in the photo’s own room or else the room the service saw.', step:
    { id: 'rec', type: 'record', table: 'items', for_each: from('step', 'look.items'), only_if: roomGiven, row: itemRow(from('trigger', 'with.room')) } },
  { says: 'Save every item, in the photo’s own room or else the room the service saw.', step:
    { id: 'rec_seen', type: 'record', table: 'items', for_each: from('step', 'look.items'), only_if: roomMissing, row: itemRow(from('step', 'look.room')) } },
  { says: 'Mark the photo Done with its item count, cost and model.', step:
    { id: 'mark', type: 'update', table: 'photos', row: from('trigger', 'with.row'), only_if: roomGiven, set: done() } },
  { says: 'Mark the photo Done with its item count, cost and model.', step:
    { id: 'mark_seen', type: 'update', table: 'photos', row: from('trigger', 'with.row'), only_if: roomMissing, set: done({ room: from('step', 'look.room') }) } },
];

export const FLOWS = [
  { id: 'read', name: 'Read one photo', max_paid_per_day: from('input', 'photo_reads_per_day'),
    trigger: { type: 'called', with: { row: 'text', photo: 'text', room: 'text' } }, steps: READ.map(s => s.step) },
  { id: 'note_setup', name: 'Record the current setup', trigger: { type: 'called' },
    steps: [{ id: 'settings', type: 'record', table: 'setup', row: setupRow }] },
];

export const ORCHESTRATION = {
  trigger: 'Create inventory runs this once for each photo that isn’t Done, one at a time, up to 200 a tap. Nothing runs on a schedule.',
  steps: [...new Set(READ.map(s => s.says))],
  failures: [
    'If a photo can’t be read, it stays New with its Last tried time and the next photo is read. Tap Create inventory to try again.',
    'If the daily count or the budget is used up, reading stops and the rest stay New.',
    'If the app is cut off mid-photo, that photo may list its items twice after the next try: delete the extra rows.',
  ],
  state: 'Photos, items and the settings used are saved on the device as each step finishes. They are kept for 10 years, up to 1000 photos and 1000 items; then the oldest go.',
};

// ---- Device topology ----------------------------------------------------------------------------------------------------
export const TOPOLOGY = [
  { id: 'home', name: 'Phone or tablet with the applet', role: 'the home device',
    runs: 'Takes the photos, runs the flow, keeps every photo and row, and makes the CSV.', link: 'Everything else connects to it.' },
  { id: 'appraisal', name: 'Appraisal service', role: 'cloud, needed to read photos',
    runs: 'Reads one photo at a time with Gemini 3.8 Flash and returns items, prices and the room.', link: 'The home device sends it a photo over the internet, only while Create inventory runs.' },
  { id: 'portal', name: 'Your Bridgit portal', role: 'cloud copy of this page',
    runs: 'Holds a copy of the photos, items and setup while the portal is on.', link: 'The home device sends changes up and collects your edits when it checks in.' },
  { id: 'viewer', name: 'Your computer or another device', role: 'optional viewer',
    runs: 'Shows this page at bridgit.cc after you sign in, edits rows and downloads the CSV. It can’t take photos for the applet.', link: 'It talks to the portal, never straight to the home device.' },
];

// ---- What a managing agent can call (the page names the first; README lists them all) -----------------------------------
export const SETTINGS_API = 'POST /v1/applets/installed/{id}/update with config';
