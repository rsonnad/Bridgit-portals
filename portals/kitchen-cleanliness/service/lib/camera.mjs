// The Tapo camera, any model that streams on the home network. Pictures come over RTSP (port 554, stream1 is the
// best picture), the model and firmware over ONVIF (port 2020). Both use the Camera Account made in the Tapo app
// (Settings > Advanced settings > Camera Account), never the TP-Link cloud sign-in.
import net from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { ffmpeg, isJpeg } from './jpeg.mjs';
import { fetchLimited, why } from './web.mjs';

/** Something the owner can act on. [code] says which step failed: address, stream, account, path or picture. */
export class CameraError extends Error { constructor(code, message) { super(message); this.code = code; } }

const esc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/** Whether anything answers at host:port. Resolves to 'open', 'refused' or 'silent'. */
export const knock = (host, port, timeout = 3000) => new Promise(resolve => {
  const s = net.connect({ host, port, timeout }), end = r => { s.destroy(); resolve(r); };
  s.on('connect', () => end('open')); s.on('timeout', () => end('silent')); s.on('error', e => end(e.code === 'ECONNREFUSED' ? 'refused' : 'silent'));
});

/** One full, clean picture. The address goes to ffmpeg over standard input, so the password never shows in the process list. */
export async function frame(cam, { username, password }, timeout = 20_000) {
  const url = `rtsp://${esc(username)}:${esc(password)}@${cam.host}:${cam.port}/${cam.stream}`;
  const list = `ffconcat version 1.0\nfile '${url}'\noption rtsp_transport tcp\noption timeout 8000000\n`;
  let b;
  try {
    // Only key frames are decoded: the first picture of a stream joined midway is otherwise smeared.
    b = await ffmpeg(['-protocol_whitelist', 'pipe,fd,rtsp,rtp,tcp,udp', '-f', 'concat', '-safe', '0', '-skip_frame', 'nokey', '-i', 'pipe:0', '-frames:v', '1', '-q:v', '3', '-f', 'mjpeg', 'pipe:1'], list, { timeout });
  } catch (e) {
    const d = e.detail ?? '';
    if (/ffmpeg is not|could not start/.test(e.message)) throw new CameraError('program', e.message);
    if (/\b401\b|Unauthorized|\b403\b|Forbidden/i.test(d)) throw new CameraError('account', 'The camera refused the user name or password. Use the Camera Account from the Tapo app, not the TP-Link sign-in.');
    if (/\b404\b|Not Found/i.test(d)) throw new CameraError('path', `The camera has no ${cam.stream}. Try stream1 or stream2.`);
    if (/refused/i.test(d)) throw new CameraError('stream', refused);
    if (/No route|unreachable|timed out/i.test(d)) throw new CameraError('address', silent(cam.host));
    throw new CameraError('picture', e.code === 'timeout' ? 'The camera answered but sent no picture in time.' : 'The camera answered but sent no picture.');
  }
  if (!isJpeg(b)) throw new CameraError('picture', 'The camera answered but sent no picture.');
  return b;
}
const refused = 'The camera is there but isn’t streaming. In the Tapo app, make a Camera Account and allow third-party viewing. Most battery cameras can’t stream.';
const silent = host => `Nothing answers at ${host}. Check that the camera is on and on the house Wi-Fi.`;

// ---- ONVIF ----
const WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-';
const xml = s => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export const tag = (doc, name) => new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([^<]*)<`).exec(doc)?.[1].trim().slice(0, 120) || null;

async function soap(cam, path, op, user, created) {
  const nonce = randomBytes(16);
  const head = user ? `<s:Header><w:Security xmlns:w="${WSSE}wssecurity-secext-1.0.xsd" xmlns:u="${WSSE}wssecurity-utility-1.0.xsd"><w:UsernameToken><w:Username>${xml(user.username)}</w:Username><w:Password Type="${WSSE}username-token-profile-1.0#PasswordDigest">${createHash('sha1').update(Buffer.concat([nonce, Buffer.from(created + user.password)])).digest('base64')}</w:Password><w:Nonce EncodingType="${WSSE}soap-message-security-1.0#Base64Binary">${nonce.toString('base64')}</w:Nonce><u:Created>${created}</u:Created></w:UsernameToken></w:Security></s:Header>` : '';
  const r = await fetchLimited(`http://${cam.host}:${cam.onvif_port}${path}`, { method: 'POST', timeout: 6000, max: 256 * 1024,
    headers: { 'content-type': `application/soap+xml; charset=utf-8; action="http://www.onvif.org/ver10/device/wsdl/${op}"` },
    body: `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">${head}<s:Body><${op} xmlns="http://www.onvif.org/ver10/device/wsdl"/></s:Body></s:Envelope>` });
  return { ...r, text: r.body.toString('utf8') };
}
/** The camera's model and firmware. A sign-in is only valid near the camera's own time, so its clock is read first. */
export async function info(cam, account) {
  let problem;
  for (const path of ['/onvif/service', '/onvif/device_service']) try {
    const clock = await soap(cam, path, 'GetSystemDateAndTime'), utc = /<(?:[\w-]+:)?UTCDateTime>([\s\S]*?)<\/(?:[\w-]+:)?UTCDateTime>/.exec(clock.text)?.[1] ?? '';
    const [y, mo, d, h, mi, s] = ['Year', 'Month', 'Day', 'Hour', 'Minute', 'Second'].map(k => Number(tag(utc, k) ?? NaN)), at = Date.UTC(y, mo - 1, d, h, mi, s);
    const r = await soap(cam, path, 'GetDeviceInformation', account, new Date(Number.isFinite(at) ? at : Date.now()).toISOString().replace(/\.\d+Z/, 'Z'));
    if (r.ok && tag(r.text, 'Model')) return { model: tag(r.text, 'Model'), firmware: tag(r.text, 'FirmwareVersion') };
    problem ??= /NotAuthorized|Unauthorized/i.test(r.text) || r.status === 401 ? 'sign-in refused' : r.status === 404 ? undefined : `answered ${r.status}`;
  } catch (e) { problem ??= why(e); }
  throw new CameraError('onvif', `The camera’s model could not be read (${problem ?? 'not offered'}).`);
}

/** Tries a camera step by step without saving anything. Only a picture counts as working; the model is a bonus. */
export async function tryCamera(cam, account, io = { knock, frame, info }) {
  const steps = [], add = (id, ok, text) => steps.push({ id, ok, text });
  const door = await io.knock(cam.host, cam.port);
  if (door !== 'open') {
    const there = door === 'refused' || await io.knock(cam.host, cam.onvif_port) !== 'silent';
    add('address', there, there ? `A device answers at ${cam.host}.` : silent(cam.host));
    if (there) add('stream', false, refused);
    return { ok: false, steps, problem: steps.at(-1).text, field: there ? 'port' : 'host' };
  }
  add('address', true, `A device answers at ${cam.host}.`);
  let jpeg;
  try { jpeg = await io.frame(cam, account); }
  catch (e) { add(e.code ?? 'picture', false, e.message); return { ok: false, steps, problem: e.message, field: { account: 'password', path: 'stream' }[e.code] ?? 'host' }; }
  add('picture', true, 'The camera sent a picture.');
  const about = await io.info(cam, account).catch(e => { add('model', null, e.message); return {}; });
  if (about.model) add('model', true, `Tapo ${about.model}${about.firmware ? `, firmware ${about.firmware}` : ''}`.replace('Tapo Tapo', 'Tapo'));
  return { ok: true, steps, model: about.model ?? null, firmware: about.firmware ?? null, jpeg };
}
