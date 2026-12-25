// Turns "what the camera sees now" into "what happened". Pure: state in, state and changes out.

const CONFIRM = 2;           // looks that must agree before a count changes
const PERSON_GONE_MS = 180_000; // nobody seen for this long: the visit is over
export const REJOIN_MS = 300_000; // seen again within this: the same visit

/**
 * Parcels and vehicles are counted. [seen] is how many are in view. A count changes only after two looks agree, so
 * one bad look or a courier walking past with a box changes nothing. [first] is the count to assume before the
 * first look: 0 for parcels (one that's already there is reported), null for vehicles (parked cars aren't news).
 * [blocked]: something may be hiding them, so a lower count isn't believed.
 */
export function count(state, seen, { first = null, blocked = false } = {}) {
  const s = state ?? { n: first, maybe: null, agree: 0 };
  if (seen === s.n || (blocked && s.n !== null && seen < s.n)) return { state: { n: s.n, maybe: null, agree: 0 }, delta: 0, again: false };
  const agree = s.maybe === seen ? s.agree + 1 : 1;
  if (agree < CONFIRM) return { state: { n: s.n, maybe: seen, agree }, delta: 0, again: true };
  return { state: { n: seen, maybe: null, agree: 0 }, delta: s.n === null ? 0 : seen - s.n, again: false };
}

/** A visit opens on the first sighting, so the greeting is quick, and closes after two empty looks. */
export function visit(state, present, at) {
  const s = state ?? { present: false, last: 0, misses: 0 };
  if (present) {
    const change = s.present ? 'seen' : at - s.last < REJOIN_MS ? 'rejoin' : 'open';
    return { state: { present: true, last: Math.max(at, s.last), misses: 0 }, change };
  }
  if (!s.present) return { state: s, change: null };
  const misses = s.misses + 1;
  return misses < CONFIRM ? { state: { ...s, misses }, change: null, again: true } : { state: { present: false, last: s.last, misses: 0 }, change: 'close' };
}

/** Closes a visit nobody has confirmed for a while (the camera went away, or only Protect is reporting). */
export function expire(state, now) {
  return state?.present && now - state.last > PERSON_GONE_MS ? { state: { present: false, last: state.last, misses: 0 }, change: 'close' } : null;
}
