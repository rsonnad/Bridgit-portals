// The devices this applet works on: what each one is for, which steps it runs, how they connect and how they are now.
import { hostname } from 'node:os';
import { PAINTERS } from './painters.mjs';

const host = u => { try { return new URL(u).hostname; } catch { return null; } };

export function topology(m) {
  const s = m.s, l = m.link, painter = PAINTERS[s.painter.kind], house = s.camera.kind === 'house';
  const phone = !m.phone.ready ? 'not_set_up' : l.error ? 'problem' : l.ok_at ? 'online' : 'checking';
  const devices = [
    { id: 'phone', name: 'Camera phone', kind: 'Android phone or tablet with Bridgit', role: 'Takes the photo and reaches the cloud models with your Bridgit account', needed: 'required', where: 'home', state: phone,
      ...(l.error && m.phone.ready ? { problem: l.error } : {}), detail: l.health ? [`Bridgit ${l.health.version ?? ''}`.trim(), l.health.battery !== null ? `battery ${l.health.battery}%` : null].filter(Boolean).join(', ') : null, runs: ['photo', ...(s.check.enabled && s.check.where === 'phone' ? ['check'] : [])] },
    { id: 'phone_applet', name: 'Phone applet', kind: 'Doggy Portrait Maker on the camera phone', role: 'Style buttons, its own dog check, and the list of photos waiting', needed: 'optional', where: 'home',
      state: phone !== 'online' ? phone : !l.applet ? 'not_installed' : l.applet.status === 'active' ? 'online' : 'paused', detail: l.applet ? `Version ${l.applet.version}` : null, runs: ['photo', 'check'] },
    { id: 'house_camera', name: 'House camera', kind: 'Camera on your network, added to the phone', role: 'Another view for the photo', needed: 'optional', where: 'home', state: house ? (phone === 'online' ? 'ready' : phone) : 'not_used', detail: house ? s.camera.house_id : null, runs: house ? ['photo'] : [] },
    { id: 'studio', name: 'Portrait studio', kind: 'Computer that stays on', role: 'Runs the flow, keeps the portraits, serves this page and the agent API', needed: 'required', where: 'home', state: 'online', detail: hostname(), runs: ['describe', ...(painter.where === 'studio' ? ['paint'] : []), 'report'] },
    { id: 'checker', name: 'Dog check', kind: s.check.where === 'phone' ? 'Detector on the phone' : 'Cloud vision model', role: 'Finds the dog in the photo', needed: s.check.enabled ? 'required' : 'optional', where: s.check.where === 'phone' ? 'home' : 'cloud', state: !s.check.enabled ? 'not_used' : phone === 'online' ? 'ready' : phone, runs: s.check.enabled ? ['check'] : [] },
    { id: 'painter', name: 'Painter', kind: { bridgit: 'Cloud image model on your Bridgit account', service: 'Your image service', effects: 'Photo effects on the studio computer' }[s.painter.kind], role: painter.sees ? 'Paints from the photo' : 'Paints from a description. It never sees the photo', needed: 'required', where: painter.where === 'studio' ? 'home' : 'cloud',
      state: painter.where === 'phone' ? (phone === 'online' ? 'ready' : phone) : 'ready', detail: s.painter.kind === 'service' ? host(s.painter.service_url) : null, runs: ['paint'] },
    { id: 'viewer', name: 'Browser', kind: 'Any phone, tablet or computer', role: 'Shows the gallery and changes the setup', needed: 'optional', where: 'home', state: 'online', runs: [] }
  ];
  const links = [
    ...(house ? [{ from: 'house_camera', to: 'phone', carries: 'Picture', over: 'Home network' }] : []),
    { from: 'phone_applet', to: 'phone', carries: 'Photo and what the dog looks like', over: 'On the phone' },
    { from: 'phone', to: 'studio', carries: 'Dog photo', over: 'Bridgit API, asked by the studio' },
    ...(s.check.enabled ? [{ from: 'studio', to: 'checker', carries: 'Dog photo', over: 'Through the phone' }] : []),
    { from: 'studio', to: 'painter', carries: painter.sees ? 'Dog photo and instructions' : 'Instructions only, no photo', over: { phone: 'Through the phone', service: 'Internet or home network', studio: 'On this computer' }[painter.where] },
    { from: 'painter', to: 'studio', carries: 'Finished portrait', over: 'The same way back' },
    { from: 'studio', to: 'phone_applet', carries: 'Status only, not the picture', over: 'Bridgit API' },
    { from: 'viewer', to: 'studio', carries: 'Portraits and settings', over: 'Access key' }
  ];
  return { devices, links };
}
export const deviceFor = (m, step) => {
  const s = m.s; return { photo: s.camera.kind === 'house' ? 'house_camera' : 'phone', check: 'checker', describe: 'studio', paint: 'painter', report: 'studio' }[step];
};
