// Where pictures come from. A camera is a go2rtc stream (the usual way: go2rtc holds the camera's own password) or
// an RTSP address kept as a secret. A second camera of any make is added in setup, with no code change.
import { ffmpeg, isJpeg } from './jpeg.mjs';

const MAX = 8 * 1024 * 1024;

export async function fetchLimited(url, { timeout = 12_000, max = MAX, ...init } = {}) {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout) });
  const chunks = []; let size = 0;
  for await (const c of res.body ?? []) { size += c.length; if (size > max) throw new Error('The answer is too big'); chunks.push(c); }
  return { ok: res.ok, status: res.status, body: Buffer.concat(chunks) };
}
const at = (base, path) => new URL(path, base.endsWith('/') ? base : base + '/');

/** Why a request failed, in words that never include the address. */
export const why = e => e?.name === 'TimeoutError' ? 'no answer in time' : e?.cause?.code === 'ECONNREFUSED' ? 'connection refused' : ['EHOSTUNREACH', 'ENETUNREACH'].includes(e?.cause?.code) ? 'host not reachable' : e?.cause?.code === 'ENOTFOUND' ? 'host name not found' : e?.cause ? 'connection failed' : e?.message || 'failed';

export async function snapshot(cam, settings, secrets) {
  if (cam.source.type === 'go2rtc') {
    if (!settings.go2rtc_url) throw new Error('Set the go2rtc address in setup');
    const u = at(settings.go2rtc_url, 'api/frame.jpeg'); u.searchParams.set('src', cam.source.stream);
    let r; try { r = await fetchLimited(u); } catch (e) { throw new Error('go2rtc: ' + why(e)); }
    if (!r.ok) throw new Error(r.status === 404 ? `go2rtc has no stream named ${cam.source.stream}` : `go2rtc answered ${r.status}`);
    if (!isJpeg(r.body)) throw new Error('go2rtc sent no picture');
    return r.body;
  }
  const url = secrets.get('rtsp:' + cam.id);
  if (!url) throw new Error("This camera's address isn't set yet");
  const b = await ffmpeg(['-rtsp_transport', 'tcp', '-i', url, '-frames:v', '1', '-q:v', '4', '-f', 'mjpeg', 'pipe:1'], null, { timeout: 12_000 })
    .catch(e => { throw new Error(e.message.startsWith('ffmpeg could not read') ? 'The camera gave no picture: check its address, user and password' : e.message); });
  if (!isJpeg(b)) throw new Error('The camera sent no picture');
  return b;
}

/** Stream names go2rtc knows. Its answer also holds camera addresses with passwords, so only names are kept. */
export async function streams(settings) {
  if (!settings.go2rtc_url) throw new Error('Set the go2rtc address in setup');
  let r; try { r = await fetchLimited(at(settings.go2rtc_url, 'api/streams'), { max: 1024 * 1024 }); } catch (e) { throw new Error('go2rtc: ' + why(e)); }
  if (!r.ok) throw new Error(`go2rtc answered ${r.status}`);
  return Object.keys(JSON.parse(r.body)).filter(n => /^[A-Za-z0-9_.-]{1,80}$/.test(n)).sort();
}
