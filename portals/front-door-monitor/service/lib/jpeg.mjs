// Picture work, through ffmpeg (the one program this service needs besides Node).
import { spawn } from 'node:child_process';

export function ffmpeg(args, input = null, { timeout = 15_000, max = 12 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; let size = 0, err = '', done = false;
    const end = (e, v) => { if (done) return; done = true; clearTimeout(timer); if (e) { p.kill('SIGKILL'); reject(e); } else resolve(v); };
    const timer = setTimeout(() => end(new Error('ffmpeg took too long')), timeout);
    p.on('error', e => end(new Error(e.code === 'ENOENT' ? 'ffmpeg is not installed' : 'ffmpeg could not start')));
    p.stdout.on('data', b => { size += b.length; if (size > max) end(new Error('The picture is too big')); else out.push(b); });
    p.stderr.on('data', b => { if (err.length < 2000) err += b; });
    p.stdin.on('error', () => {}); // ffmpeg may close its input early
    // Its messages can repeat a camera address with a password in it, so they never leave this function.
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
  let last, from = jpeg; // after the first pass the small copy is the source: the full picture is decoded once
  for (const [w, q] of [[width, 5], [width, 12], [width, 22], [Math.round(width * 0.7), 24], [Math.round(width * 0.5), 28]]) {
    last = await ffmpeg(['-f', 'mjpeg', '-i', 'pipe:0', '-frames:v', '1', '-vf', `scale='min(${w},iw)':-2`, '-q:v', String(q), '-f', 'mjpeg', 'pipe:1'], from);
    if (last.length <= maxBytes) return last;
    if (from === jpeg) from = last;
  }
  throw new Error('The picture could not be made small enough');
}

const SHARE = { low: 0.05, normal: 0.02, high: 0.008 };
/** Share of the picture that differs from [ref], after taking out overall brightness (a cloud isn't a visitor). */
export function difference(ref, now) {
  const mean = b => b.reduce((s, x) => s + x, 0) / b.length;
  const shift = mean(now) - mean(ref);
  let n = 0;
  for (let i = 0; i < ref.length; i++) if (Math.abs(now[i] - ref[i] - shift) > 20) n++;
  return n / ref.length;
}
export const changed = (ref, now, sensitivity) => !ref || difference(ref, now) > SHARE[sensitivity];
/** Lets slow drift (moving shadows) into the reference without a paid look. */
export const settle = (ref, now) => ref ? Buffer.from(ref.map((x, i) => Math.round(x * 0.9 + now[i] * 0.1))) : now;
