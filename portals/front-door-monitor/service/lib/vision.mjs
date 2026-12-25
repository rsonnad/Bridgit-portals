// One look at one picture by a vision model that speaks the Clef decision format ({state, questions, images} in,
// typed answers out): the model the example portal uses. It counts parcels and vehicles and says whether a person
// is there; tracker.mjs decides what that means.
import { fetchLimited, why } from './cameras.mjs';
import { shrink } from './jpeg.mjs';

const WORDS = ['none', 'one', 'two', 'three', 'four', 'five', 'six_or_more'];
const counting = (n, thing) => Object.fromEntries(WORDS.slice(0, n).map((w, i) => [i === n - 1 && n < 7 ? w + '_or_more' : w, i === 0 ? `No ${thing} in view.` : `${w.replaceAll('_', ' ')} ${thing} in view.`]));
const NUMBER = Object.fromEntries(WORDS.flatMap((w, i) => [[w, i], [w + '_or_more', i]]));

export function questions(jobs) {
  const q = { view: { type: 'choice', instructions: 'Can this security camera picture be judged at all?', criteria: { clear: 'The scene is visible, even at night or in rain.', unclear: 'Too dark, blurred or blocked to tell what is there.' } } };
  if (jobs.includes('person')) q.person = { type: 'noul', instructions: 'Is a person standing at or walking up to the front door? People inside vehicles, on the street or in pictures do not count.' };
  if (jobs.includes('package')) q.package = { type: 'choice', instructions: 'How many delivered parcels, boxes or delivery bags are sitting on the ground by the front door? Do not count anything a person is holding, doormats, planters or furniture.', criteria: counting(4, 'delivered parcels') };
  if (jobs.includes('vehicle')) q.vehicle = { type: 'choice', instructions: 'How many vehicles (cars, vans, trucks, motorcycles) are in the driveway or parking area? Do not count vehicles passing on the street.', criteria: counting(7, 'vehicles') };
  return q;
}

/** {clear, person?, package?, vehicle?} with only the answers sure enough to use. */
export function read(answers) {
  const sure = (a, min) => a?.type === 'choice' && a.confidence >= min;
  if (!sure(answers.view, 0) || answers.view.choice !== 'clear') return { clear: false };
  const o = { clear: true, confidence: {} };
  if (answers.person?.type === 'noul' && Number.isFinite(answers.person.noul)) {
    const p = answers.person.noul;
    if (p >= 0.6) o.person = true; else if (p <= 0.4) o.person = false; // in between: no opinion
    o.confidence.person = p;
  }
  for (const k of ['package', 'vehicle']) if (sure(answers[k], 0.5) && Object.hasOwn(NUMBER, answers[k].choice)) { o[k] = NUMBER[answers[k].choice]; o.confidence[k] = answers[k].confidence; }
  return o;
}

export async function look(jpeg, jobs, { url, token }) {
  const small = await shrink(jpeg, 1280);
  const body = JSON.stringify({ model: 'clef-omni', state: 'A still from a fixed security camera at a house.', questions: questions(jobs), images: [{ content_type: 'image/jpeg', base64: small.toString('base64') }] });
  let r;
  try { r = await fetchLimited(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body, timeout: 30_000, max: 256 * 1024 }); }
  catch (e) { throw new Error('Vision service: ' + why(e)); }
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'The vision service refused the token' : r.status === 429 ? 'The vision service is at its limit' : `The vision service answered ${r.status}`);
  let j; try { j = JSON.parse(r.body); } catch { throw new Error("The vision service's answer wasn't readable"); }
  const answers = j.answers ?? j.result?.answers;
  if (!answers || typeof answers !== 'object') throw new Error("The vision service's answer wasn't readable");
  return read(answers);
}
