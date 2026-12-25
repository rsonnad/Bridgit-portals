// Settings, schedule, questions, verdicts and discovery packets: pure rules, no camera and no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { Invalid, applyPatch, camera, defaults, inSchedule, privateHost, upgrade } from '../lib/config.mjs';
import { questions, read } from '../lib/vision.mjs';
import { dirtyNotice, judge, todo } from '../lib/verdict.mjs';
import { lans, tdpParse, tdpQuery, wsParse } from '../lib/discover.mjs';
import { difference, changed } from '../lib/jpeg.mjs';

const bad = (f, field) => assert.throws(f, e => e instanceof Invalid && e.field === field);
const at = s => Date.parse(s), Z = 'America/Chicago';

test('settings: partial changes, resets, and nothing changed on error', () => {
  const d = defaults(), s = applyPatch(d, { checks: { floor: false }, schedule: { every_min: 30, from: null } });
  assert.equal(s.checks.floor, false); assert.equal(s.checks.sink, true); assert.equal(s.schedule.every_min, 30);
  assert.equal(s.schedule.from, null, 'null means no time, not the default'); assert.equal(d.checks.floor, true);
  assert.equal(applyPatch(s, { schedule: { every_min: null } }).schedule.every_min, 10);
  bad(() => applyPatch(d, { schedule: { every_min: 1 } }), 'schedule.every_min');
  bad(() => applyPatch(d, { checks: { fridge: true } }), 'checks.fridge');
  bad(() => applyPatch(d, { __proto__x: 1 }), '__proto__x');
  bad(() => applyPatch(d, { schedule: { days: [] } }), 'schedule.days');
  assert.deepEqual(upgrade({ checks: { sink: false }, gone: 1, schedule: { every_min: 9999 } }), { ...d, checks: { ...d.checks, sink: false } });
});
test('the vision address must be encrypted unless it stays in the house', () => {
  const set = url => applyPatch(defaults(), { vision: { url } }).vision.url;
  assert.equal(set('https://vision.example/v1'), 'https://vision.example/v1'); assert.equal(set('http://192.168.1.9:9000/v1'), 'http://192.168.1.9:9000/v1');
  for (const u of ['http://vision.example/v1', 'https://u:p@vision.example/', 'file:///etc/passwd', 'nope']) bad(() => set(u), 'vision.url');
});
test('camera: only a private address, any Tapo stream number', () => {
  for (const h of ['192.168.1.85', '10.0.0.4', '172.16.9.1']) assert.ok(privateHost(h));
  for (const h of ['8.8.8.8', '172.32.0.1', '192.168.1.256', '192.168.01.5', 'camera.local', '127.0.0.1', '', null]) assert.ok(!privateHost(h), String(h));
  assert.equal(camera({ host: '192.168.1.85' }).stream, 'stream1'); assert.equal(camera({ host: '192.168.1.85', stream: 'stream6' }).stream, 'stream6');
  bad(() => camera({ host: '192.168.1.85', stream: "stream1'\nfile '/etc/passwd" }), 'stream');
  bad(() => camera({ host: "192.168.1.85/x' " }), 'host');
  assert.ok(!('password' in camera({ host: '10.0.0.4', password: 'x' })), 'a password never lands in the camera record');
});
test('schedule: hours, days, and a window that crosses midnight', () => {
  const day = { from: '07:00', to: '23:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] };
  assert.ok(inSchedule(day, at('2026-12-24T14:00:00-06:00'), Z)); assert.ok(!inSchedule(day, at('2026-12-24T23:00:00-06:00'), Z)); assert.ok(!inSchedule(day, at('2026-12-26T14:00:00-06:00'), Z), 'Saturday');
  const night = { from: '20:00', to: '02:00', days: ['fri'] };
  assert.ok(inSchedule(night, at('2026-12-26T01:00:00-06:00'), Z), 'early Saturday belongs to Friday night'); assert.ok(!inSchedule(night, at('2026-12-25T01:00:00-06:00'), Z));
  assert.ok(inSchedule({ from: null, to: null, days: ['thu'] }, at('2026-12-24T03:00:00-06:00'), Z));
});
test('only the chosen areas are asked about, and items only where they can lie', () => {
  assert.deepEqual(Object.keys(questions({ counters: true, sink: true, stove: true, floor: true })), ['visible', 'person', 'counters', 'sink', 'stove', 'floor', 'left_dishes', 'left_food', 'left_pans', 'left_rubbish']);
  assert.deepEqual(Object.keys(questions({ floor: true })), ['visible', 'person', 'floor', 'left_rubbish']);
});
const noul = n => ({ type: 'noul', noul: n }), choice = (c, confidence = 0.5) => ({ type: 'choice', choice: c, confidence });
const ALL = { counters: true, sink: true, stove: true, floor: true }, EMPTY = { wait_for_empty: true };
test('answers: weak ones are unsure, unknown words are not trusted, a missing answer is an error', () => {
  const r = read({ visible: noul(0.9), person: noul(0), counters: choice('messy', 0.24), sink: choice('dirty', 0.1), stove: choice('sparkling'), floor: choice('not_in_view'), left_dishes: noul(0.7), left_food: noul(0.5) }, ALL);
  assert.deepEqual(Object.values(r.areas).map(a => a.state), ['messy', 'unsure', 'unsure', 'not_in_view']); assert.deepEqual(r.items, ['dishes']);
  assert.throws(() => read({ person: noul(0) }, ALL), /complete/);
});
test('verdict: the worst area counts; people, darkness and hidden areas give none', () => {
  const seen = (states, x = {}) => ({ visible: 0.9, person: 0, areas: Object.fromEntries(Object.entries(states).map(([k, state]) => [k, { state, confidence: 0.5 }])), items: ['dishes'], ...x });
  assert.equal(judge(seen({ counters: 'clean', sink: 'dirty', floor: 'not_in_view' }), EMPTY).verdict, 'dirty');
  assert.equal(judge(seen({ counters: 'clean', sink: 'messy' }), EMPTY).verdict, 'messy');
  assert.deepEqual(judge(seen({ counters: 'clean' }), EMPTY).items, []);
  assert.equal(judge(seen({ counters: 'not_in_view', sink: 'unsure' }), EMPTY).verdict, 'unclear');
  assert.equal(judge(seen({ sink: 'dirty' }, { visible: 0.3 }), EMPTY).verdict, 'unclear');
  const busy = judge(seen({ sink: 'dirty' }, { person: 0.8 }), EMPTY); assert.equal(busy.verdict, 'busy'); assert.ok(busy.private); assert.deepEqual(busy.areas, {});
  const both = judge(seen({ sink: 'dirty' }, { person: 0.8 }), { wait_for_empty: false }); assert.equal(both.verdict, 'dirty'); assert.ok(both.private, 'still no stored picture');
  assert.ok(judge(seen({ sink: 'clean' }, { person: 0.45 }), EMPTY).private, 'perhaps a person: not stored');
});
test('what needs cleaning, worst first, in words', () => {
  const c = { verdict: 'dirty', items: ['dishes', 'pans'], areas: { counters: { state: 'messy' }, sink: { state: 'dirty' }, stove: { state: 'dirty' }, floor: { state: 'clean' } } };
  assert.deepEqual(todo(c).map(t => t.text), ['Sink: needs cleaning', 'Stove: needs cleaning', 'Counters: needs a tidy']);
  assert.equal(dirtyNotice(c).text, 'The sink and stove look dirty. Seen: used dishes and used pans.');
  assert.equal(dirtyNotice({ ...c, items: [], areas: { sink: { state: 'dirty' } } }).text, 'The sink looks dirty.');
  assert.equal(dirtyNotice({ ...c, items: [], areas: { counters: { state: 'dirty' } } }).text, 'The counters look dirty.');
});
test('change check: brightness alone is no change, a pile of plates is', () => {
  const a = Buffer.alloc(64 * 36, 100), bright = Buffer.alloc(64 * 36, 140), plates = Buffer.from(a); for (let y = 10; y < 16; y++) plates.fill(220, y * 64 + 20, y * 64 + 27);
  assert.equal(difference(a, bright), 0); assert.ok(changed(a, plates, 'normal')); assert.ok(!changed(a, plates, 'low')); assert.ok(changed(null, a, 'low'));
});
test('discovery: the question is well formed, only cameras count, account data is ignored', () => {
  const q = tdpQuery(), sum = q.readUInt32BE(12), copy = Buffer.from(q); copy.writeUInt32BE(0x5A6B7C8D, 12);
  assert.equal(sum, crc32(copy)); assert.equal(q.readUInt16BE(4), q.length - 16); assert.doesNotMatch(q.toString('latin1'), /PRIVATE/);
  const answer = r => Buffer.concat([Buffer.from([2, ...Array(15).fill(0)]), Buffer.from(JSON.stringify({ error_code: 0, result: r }))]);
  assert.deepEqual(tdpParse(answer({ device_type: 'SMART.IPCAMERA', device_model: 'C225(EU)', mac: 'aa-bb-cc-dd-ee-ff', encrypt_info: { data: 'SECRET' } })), { tapo: true, model: 'C225', device_id: 'AABBCCDDEEFF' });
  for (const x of [answer({ device_type: 'SMART.TAPOPLUG' }), Buffer.from('junk'), Buffer.alloc(20, 2)]) assert.equal(tdpParse(x), null);
  assert.deepEqual(wsParse(Buffer.from('<x:ProbeMatches> onvif://www.onvif.org/hardware/G5%20PTZ </x>')), { tapo: false, model: 'G5 PTZ', device_id: null }); assert.equal(wsParse(Buffer.from('<x/>')), null);
  const nets = lans({ eth0: [{ family: 'IPv4', address: '192.168.1.20', netmask: '255.255.255.0' }], docker0: [{ family: 'IPv4', address: '172.17.0.1', netmask: '255.255.0.0' }], tailscale0: [{ family: 'IPv4', address: '100.70.1.1', netmask: '255.255.255.255' }] });
  assert.deepEqual(nets.map(n => [n.address, n.broadcast]), [['192.168.1.20', '192.168.1.255']]); assert.ok(nets[0].has('192.168.1.7')); assert.ok(!nets[0].has('192.168.2.7'));
});
