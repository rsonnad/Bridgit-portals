// What the answers mean. Pure, so every rule here is tested without a camera or a model.
import { AREAS } from './config.mjs';

export const JUDGED = ['clean', 'messy', 'dirty'];
export const AREA_WORDS = { counters: 'Counters', sink: 'Sink', stove: 'Stove', floor: 'Floor' };
export const ITEM_WORDS = { dishes: 'Used dishes', food: 'Food left out', pans: 'Used pans', rubbish: 'Rubbish' };

/** The kitchen is as clean as its worst area. Someone in view means the kitchen is in use: no verdict. */
export function judge(seen, { wait_for_empty }) {
  const none = v => ({ verdict: v, areas: {}, items: [], private: seen.person >= 0.4 });
  if (wait_for_empty && seen.person >= 0.6) return none('busy');
  if (seen.visible < 0.6) return none('unclear');
  const states = Object.values(seen.areas).map(a => a.state).filter(s => JUDGED.includes(s));
  const verdict = states.length ? JUDGED[Math.max(...states.map(s => JUDGED.indexOf(s)))] : 'unclear';
  // A picture that may show a person is never stored.
  return { verdict, areas: seen.areas, items: verdict === 'clean' || verdict === 'unclear' ? [] : seen.items, private: seen.person >= 0.4 };
}
/** What needs doing, worst first. */
export function todo(check) {
  if (!check || !['messy', 'dirty'].includes(check.verdict)) return [];
  return ['dirty', 'messy'].flatMap(level => AREAS.filter(a => check.areas[a]?.state === level).map(a => ({ area: a, level, text: `${AREA_WORDS[a]}: ${level === 'dirty' ? 'needs cleaning' : 'needs a tidy'}` })));
}
const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1);
export function dirtyNotice(check) {
  const where = todo(check).filter(t => t.level === 'dirty').map(t => AREA_WORDS[t.area].toLowerCase()), what = check.items.map(i => ITEM_WORDS[i].toLowerCase());
  const s = list(where), are = where.length > 1 || where[0] === 'counters';
  return { title: 'Kitchen needs a clean-up', text: `The ${s} ${are ? 'look' : 'looks'} dirty.${what.length ? ` Seen: ${list(what)}.` : ''}` };
}
export const nightNotice = () => ({ title: 'Kitchen not clean yet today', text: 'No clean kitchen seen today. A quick tidy before bed?' });
