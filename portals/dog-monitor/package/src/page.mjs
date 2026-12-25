// The applet's page (bridgit-page/1): the same live data as the card, plus the topology diagram, the numbered steps and
// every setting with its value. A page is one instance's document, so the managing agent builds it from that
// instance's settings (agent/dog-monitor.mjs page); package/page.json is the page at the default settings.
import { DEVICE_WORDS, VALUE_WORDS, WATCH_NAMES, SETTINGS, settingRows } from './settings.mjs';
import { topology, topologySvg } from './topology.mjs';
import { orchestration } from './orchestration.mjs';
import { NOW, TODAY_TILES, LAST_TILES, CHECKS, MOMENTS, PHOTOS, sources } from './card.mjs';

export const PAGE_ID = 'dog-monitor';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function page(config, options = {}) {
  const t = topology(config, options), names = { ...DEVICE_WORDS, ...options.names };
  const shown = v => Array.isArray(v) ? v.map(x => names[x] ?? x).join(', ') || 'None' : typeof v === 'string' ? names[v] ?? v : v;
  const paths = orchestration(config).map(p => `<h3>${esc(p.title)}</h3><p><strong>Starts:</strong> ${esc(p.starts)}.</p><ol>${p.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol><p><strong>Needs:</strong> ${esc(p.needs)}.</p><p><strong>If it fails:</strong> ${esc(p.fails)}</p><p><strong>Keeps:</strong> ${esc(p.keeps)}</p>`);
  const restart = Object.fromEntries(SETTINGS.map(s => [s.key, s.watches.map(w => WATCH_NAMES[w]).join(' and ')]));
  return {
    format: 'bridgit-page/1', id: PAGE_ID, title: 'Dog Monitor',
    summary: 'What your dog was seen and heard doing, the devices that watch, and how the applet is set up.',
    theme: { accent: 'frost' }, fresh_s: 900, sources: sources(),
    blocks: [
      { type: 'header', eyebrow: 'Bridgit applet', title: 'Dog Monitor', text: 'Dog activity and sound' },
      NOW(),
      { type: 'section', title: 'History' },
      TODAY_TILES(), LAST_TILES(), CHECKS(50), MOMENTS(50),
      PHOTOS(24),
      { type: 'note', text: 'Sampled observations, not continuous coverage. Gaps and absence are unknown.' },
      { type: 'section', title: 'Devices' },
      { type: 'rich_text', html: topologySvg(t) },
      { type: 'table', rows: t.nodes.map(n => ({ device: n.name, role: n.role, runs: n.runs, link: n.link })), columns: [{ key: 'device', label: 'Device' }, { key: 'role', label: 'What it does' }, { key: 'runs', label: 'What runs there' }, { key: 'link', label: 'Connection' }] },
      ...t.notes.map(text => ({ type: 'status', tone: 'info', text })),
      { type: 'section', title: 'How it works' },
      { type: 'rich_text', html: paths.join('') },
      { type: 'section', title: 'Setup' },
      { type: 'table', group_by: 'group', rows: settingRows(s => shown(config[s.key])).map(({ key, ...r }) => ({ ...r, restarts: restart[key] })), columns: [
        { key: 'setting', label: 'Setting' }, { key: 'value', label: 'Now', format: 'words', words: VALUE_WORDS }, { key: 'restarts', label: 'Changing it restarts' }] },
      { type: 'note', text: 'Settings are changed on the device in Installed applets, or proposed by the managing agent for the owner to approve.' },
    ],
    states: { empty: 'Nothing recorded yet.', stale: 'Last updated {ago}.' },
  };
}
