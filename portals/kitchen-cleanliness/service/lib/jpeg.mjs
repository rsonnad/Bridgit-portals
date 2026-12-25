// Picture work, through ffmpeg: the one program this service needs besides Node.
import { spawn } from 'node:child_process';

export function ffmpeg(args, input = null, { timeout = 15_000, max = 12 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; let size = 0, err = '', done = false;
    const end = (e, v) => { if (done) return; done = true; clearTimeout(timer); if (e) { p.kill('SIGKILL'); reject(e); } else resolve(v); };
    const timer = setTimeout(() => end(Object.assign(new Error('ffmpeg took too long'), { code: 'timeout' })), timeout);
    p.on('error', e => end(new Error(e.code === 'ENOENT' ? 'ffmpeg is not installed' : 'ffmpeg could not start')));
    p.stdout.on('data', b => { size += b.length; if (size > max) end(new Error('The picture is too big')); else out.push(b); });
    p.stderr.on('data', b => { if (err.length < 4000) err += b; });
    p.stdin.on('error', () => {}); // ffmpeg may close its input early
    // ffmpeg repeats addresses, passwords included, in its messages. They are cut out here and never logged.
    p.on('close', code => end(code === 0 && size ? null : Object.assign(new Error('ffmpeg could not read the picture'), { detail: err.replace(/\w+:\/\/\S+/g, '<address>') }), Buffer.concat(out)));
    p.stdin.end(input ?? undefined);
  });
}
export const isJpeg = b => b?.length > 100 && b[0] === 0xff && b[1] === 0xd8;

export const GRAY = { w: 64, h: 36 };
/** A tiny grey copy, for the free change check. */
export const gray = jpeg => ffmpeg(['-f', 'mjpeg', '-i', 'pipe:0', '-frames:v', '1', '-vf', `scale=${GRAY.w}:${GRAY.h}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], jpeg);

/** A copy at most [width] wide and, when [maxBytes] is set, at most that big. */
export async function shrink(jpeg, width, maxBytes = Infinity) {
  for (const [w, q] of [[width, 5], [width, 12], [width, 22], [Math.round(width * 0.7), 24], [Math.round(width * 0.5), 28]]) {
    const b = await ffmpeg(['-f', 'mjpeg', '-i', 'pipe:0', '-frames:v', '1', '-vf', `scale='min(${w},iw)':-2`, '-q:v', String(q), '-f', 'mjpeg', 'pipe:1'], jpeg);
    if (b.length <= maxBytes) return b;
  }
  throw new Error('The picture could not be made small enough');
}
/** A made-up picture, to try the vision service before there is a camera. */
export const testCard = () => ffmpeg(['-f', 'lavfi', '-i', 'testsrc=s=640x360', '-frames:v', '1', '-f', 'mjpeg', 'pipe:1']);

const SHARE = { low: 0.03, normal: 0.012, high: 0.004 };
/** Share of the picture that differs from [ref], after taking out overall brightness (a cloud is not a dirty plate). */
export function difference(ref, now) {
  const mean = b => b.reduce((s, x) => s + x, 0) / b.length, shift = mean(now) - mean(ref);
  let n = 0;
  for (let i = 0; i < ref.length; i++) if (Math.abs(now[i] - ref[i] - shift) > 16) n++;
  return n / ref.length;
}
export const changed = (ref, now, sensitivity) => !ref || ref.length !== now.length || difference(ref, now) > SHARE[sensitivity];
