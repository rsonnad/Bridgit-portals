// The devices the applet works on, worked out from its settings: what each one does, where each part runs and how
// they connect. Used by the card, the page's diagram and the agent client.
import { DEVICE_WORDS } from './settings.mjs';

export const GROUPS = ['Host', 'Cameras', 'Microphones', 'Services', 'People and agents'];
const isLan = ref => ref.startsWith('lan:');
const LINK = { lens: 'Inside the host', lan: 'Home Wi-Fi: RTSP for pictures, ONVIF to aim', mic: 'Inside the host', lanMic: 'Home Wi-Fi: RTSP sound' };

/**
 * {nodes: [{id, group, name, ref?, role, runs, link}], links: [{from, to, carries}], notes: []}
 * [names]: the owner's names for enrolled cameras ({ 'lan:1': 'Tapo Cam Dog' }); [host]: the host device's name.
 */
export function topology(config, { names = {}, host = 'Monitoring host' } = {}) {
  const nodes = [], links = [], notes = [];
  const add = n => { nodes.push(n); return n.id; };
  const nameOf = ref => names[ref] ?? DEVICE_WORDS[ref] ?? ref;

  add({ id: 'host', group: 'Host', name: host, role: 'Runs the applet', runs: 'Both watches, the flows, the counts, the saved checks and the card', link: 'Android phone or tablet, on power and home Wi-Fi' });

  const roles = new Map();
  const role = (ref, words) => roles.set(ref, [...(roles.get(ref) ?? []), words]);
  role(config.monitor_camera, 'Watches the dog');
  for (const ref of config.additional_cameras) role(ref, 'Takes turns watching');
  role(config.bowl_camera, 'Sees the bowl');
  role(config.camera, 'Takes the photo for Check pet activity');
  for (const [ref, words] of roles) {
    add({ id: 'cam:' + ref, group: 'Cameras', name: nameOf(ref), ref, role: words.join('. '), runs: isLan(ref) ? 'Its own firmware; the host reads it' : 'The host’s camera', link: isLan(ref) ? LINK.lan : LINK.lens });
    links.push({ from: 'cam:' + ref, to: 'host', carries: 'pictures' });
  }
  for (const ref of config.microphones) {
    add({ id: 'mic:' + ref, group: 'Microphones', name: isLan(ref) ? `${nameOf(ref)} microphone` : nameOf(ref), ref, role: 'Listens for barking, growling, eating and drinking', runs: isLan(ref) ? 'Its own firmware; the host listens' : 'The host’s loudness check', link: isLan(ref) ? LINK.lanMic : LINK.mic });
    links.push({ from: 'mic:' + ref, to: 'host', carries: 'loud sounds' });
  }
  add({ id: 'clef', group: 'Services', name: 'Clef', role: 'Answers the questions about a picture or a sound', runs: 'The AI model, in the cloud', link: 'HTTPS, one paid call at a time, inside the budget' });
  links.push({ from: 'host', to: 'clef', carries: 'one photo or 5 s of sound' });
  add({ id: 'account', group: 'Services', name: 'Bridgit account', role: 'Private web portal and page, when turned on', runs: 'Counts and the latest checks', link: 'HTTPS, off until approved' });
  links.push({ from: 'host', to: 'account', carries: 'counts, when on' });
  add({ id: 'agent', group: 'People and agents', name: 'Managing agent', role: 'Reads status and history, proposes settings', runs: 'Nothing on the host', link: 'Bridgit’s API with its own key' });
  links.push({ from: 'agent', to: 'host', carries: 'API calls' });
  add({ id: 'apple', group: 'People and agents', name: 'iPhone, iPad or Mac', role: 'Checks started by hand', runs: 'Check pet activity and Check bowl now, with its own camera', link: 'Its own installation and history' });

  if (isLan(config.bowl_camera)) notes.push(`Aim ${nameOf(config.bowl_camera)} at the bowl and save the position named bowl in Saved camera positions on the host. Bowl checks fail until then.`);
  if (config.microphones.some(isLan)) notes.push('Camera microphones need the owner’s approval for network cameras and their sound.');
  if (!config.microphones.length) notes.push('No microphone is chosen, so eating and drinking sounds cannot start a bowl check.');
  if (config.bowl_camera === config.monitor_camera && !isLan(config.bowl_camera)) notes.push('One lens watches the dog and the bowl, so the bowl must be in its view.');
  return { nodes, links, notes };
}

/** The card's device rows: the same roles, with `$input` blanks the phone fills with the settings in use. */
export function cardDeviceRows() {
  const t = topology({ monitor_camera: 'rear', additional_cameras: [], bowl_camera: 'rear', camera: 'rear', microphones: [] });
  const node = id => t.nodes.find(n => n.id === id);
  const row = n => ({ group: n.group, device: n.name, role: n.role, link: n.link });
  const where = 'In the host, or on home Wi-Fi';
  return [row(node('host')),
    { group: 'Cameras', device: { $input: 'monitor_camera' }, role: 'Watches the dog', link: where },
    { group: 'Cameras', device: { $input: 'bowl_camera' }, role: 'Sees the bowl', link: where },
    { group: 'Cameras', device: { $input: 'camera' }, role: 'Takes the photo for Check pet activity', link: 'In the host' },
    ...['clef', 'account', 'agent', 'apple'].map(id => row(node(id)))];
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const cut = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;

/** The topology as inline SVG, one 340-unit column so its text stays readable on a phone. currentColor follows the theme. */
export function topologySvg(t) {
  const out = [];
  let y = 0;
  const box = (n, strong) => {
    out.push(`<rect x="10" y="${y + 1}" width="340" height="46" rx="8" fill="none" stroke="currentColor" stroke-width="${strong ? 2.5 : 1.2}"/>`,
      `<text x="22" y="${y + 20}" font-size="14" font-weight="700" fill="currentColor">${esc(cut(n.name, 40))}</text>`,
      `<text x="22" y="${y + 38}" font-size="12" fill="currentColor">${esc(cut(n.role, 54))}</text>`);
    y += 48;
  };
  const arrow = (words, both) => {
    out.push(`<path d="M180 ${y + 4} V${y + 34} M174 ${y + 27} L180 ${y + 35} L186 ${y + 27}${both ? ` M174 ${y + 12} L180 ${y + 4} L186 ${y + 12}` : ''}" fill="none" stroke="currentColor" stroke-width="1.5"/>`,
      `<text x="196" y="${y + 24}" font-size="12" fill="currentColor">${esc(words)}</text>`);
    y += 40;
  };
  const list = nodes => nodes.forEach((n, i) => { if (i) y += 6; box(n); });
  const by = g => t.nodes.filter(n => n.group === g);
  list([...by('Cameras'), ...by('Microphones')]);
  arrow('pictures and loud sounds');
  box(t.nodes.find(n => n.id === 'host'), true);
  arrow('one photo or 5 s of sound', true);
  list(by('Services'));
  y += 18;
  out.push(`<text x="10" y="${y + 4}" font-size="12" fill="currentColor">Also connected to the host, or on their own:</text>`);
  y += 12;
  list(by('People and agents'));
  const label = `Topology. ${t.nodes.map(n => `${n.name}: ${n.role}. ${n.link}`).join('. ')}`;
  return `<svg viewBox="0 0 360 ${y + 4}" width="360" height="${y + 4}" role="img" aria-label="${esc(label)}">${out.join('')}</svg>`;
}
