// One look at one picture by a hosted vision model that speaks the Clef decision format: {state, questions, images}
// in, typed answers out. The questions and thresholds continue the phone edition (1.3.x) of this applet.
import { AREAS } from './config.mjs';
import { shrink } from './jpeg.mjs';
import { fetchLimited, why } from './web.mjs';

const IGNORE = 'Ignore people, lighting, appliances that live there, the soap and sponge, the dish rack and mugs hanging on a rail.';
const area = (what, clean, messy, dirty) => ({ type: 'choice', instructions: `Rate only ${what} in this kitchen photo. ${IGNORE}`, criteria: { clean, messy, dirty, not_in_view: `The photo doesn’t show ${what} well enough to judge.` } });
const QUESTIONS = {
  counters: area('the counters and worktops', 'Clear or neatly arranged, no crumbs or spills.', 'A few items out of place, like a cutting board or a couple of dishes.', 'Clearly needs cleaning: piles of dishes, food or packaging left out, visible spills or crumbs.'),
  sink: area('the kitchen sink', 'Empty or nearly empty.', 'Some dishes waiting in it.', 'Full of dishes or pans, or visibly grimy.'),
  stove: area('the stove top', 'Clear and wiped, or only a clean kettle on it.', 'A used pan or pot left on it, or light marks.', 'Spills, grease or burnt food on it, or several used pans.'),
  floor: area('the kitchen floor', 'Clear, nothing dropped or spilled.', 'A few crumbs or something small dropped.', 'Spills, scattered crumbs, food, rubbish or bags lying on it.')
};
const seen = what => ({ type: 'noul', instructions: `${what} ${IGNORE}` });
/** Things left out, asked only when an area they lie on is checked. */
const ITEMS = {
  dishes: { on: ['counters', 'sink'], q: seen('Are used dishes, cups or cutlery left in the sink or on a counter?') },
  food: { on: ['counters', 'stove'], q: seen('Is food or opened food packaging left out?') },
  pans: { on: ['stove', 'counters'], q: seen('Are used pots or pans left on the stove or a counter?') },
  rubbish: { on: ['counters', 'floor'], q: seen('Is rubbish or empty packaging lying on a counter or the floor?') }
};
export function questions(checks) {
  const on = AREAS.filter(a => checks[a]);
  return {
    visible: { type: 'noul', instructions: 'Is a kitchen counter, sink, stove top or kitchen floor clearly visible in this photo, with the lights on and the camera not blocked?' },
    person: { type: 'noul', instructions: 'Is a person, or part of a person, visible in this photo?' },
    ...Object.fromEntries(on.map(a => [a, QUESTIONS[a]])),
    ...Object.fromEntries(Object.entries(ITEMS).filter(([, i]) => i.on.some(a => checks[a])).map(([k, i]) => ['left_' + k, i.q]))
  };
}

const p = a => a?.type === 'noul' && Number.isFinite(a.noul) ? a.noul : null;
/** Answers as {visible, person, areas: {sink: {state, confidence}}, items: ['dishes']}. */
export function read(answers, checks) {
  const visible = p(answers.visible), person = p(answers.person);
  if (visible === null || person === null) throw new Error('The vision service’s answer wasn’t complete');
  const areas = {};
  for (const a of AREAS.filter(a => checks[a])) {
    const r = answers[a], ok = r?.type === 'choice' && Object.hasOwn(QUESTIONS[a].criteria, r.choice), confidence = Number.isFinite(r?.confidence) ? r.confidence : 0;
    // The model’s confidence runs much lower than its winning probability: 0.2 is a sound answer (learned on the first real kitchen).
    areas[a] = { state: !ok ? 'unsure' : r.choice === 'not_in_view' ? 'not_in_view' : confidence >= 0.2 ? r.choice : 'unsure', confidence };
  }
  return { visible, person, areas, items: Object.keys(ITEMS).filter(k => p(answers['left_' + k]) >= 0.6) };
}

export async function look(jpeg, checks, { url, token }) {
  const small = await shrink(jpeg, 1280);
  let r;
  try {
    r = await fetchLimited(url, { method: 'POST', timeout: 40_000, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify({ model: 'clef-omni', state: 'A still from a fixed camera in a home kitchen.', questions: questions(checks), images: [{ content_type: 'image/jpeg', base64: small.toString('base64') }] }) });
  } catch (e) { throw new Error('Vision service: ' + why(e)); }
  if (!r.ok) throw new Error([401, 403].includes(r.status) ? 'The vision service refused the token' : r.status === 429 ? 'The vision service is at its limit' : `The vision service answered ${r.status}`);
  let j; try { j = JSON.parse(r.body); } catch { /* below */ }
  const answers = j?.answers ?? j?.result?.answers;
  if (!answers || typeof answers !== 'object') throw new Error('The vision service’s answer wasn’t readable');
  return read(answers, checks);
}
