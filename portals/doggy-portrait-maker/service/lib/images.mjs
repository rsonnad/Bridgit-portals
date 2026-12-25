// Pictures: what kind they are, and the ffmpeg jobs (crop, small copies, photo effects). ffmpeg reads and writes pipes only.
import { spawn } from 'node:child_process';
import { Fault } from './fault.mjs';

/** image/jpeg or image/png from the first bytes, else null. A name or header from outside is never trusted. */
export function typeOf(b) {
  if (b?.length > 100 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b?.length > 100 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}
export function ffmpeg(input, filter, { quality = 3, timeout = 90_000, bin = process.env.FFMPEG ?? 'ffmpeg' } = {}) {
  return new Promise((done, fail) => {
    const demux = typeOf(input) === 'image/png' ? 'png_pipe' : 'jpeg_pipe';
    const p = spawn(bin, ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe', '-threads', '2', '-f', demux, '-i', 'pipe:0', '-filter_complex', filter, '-frames:v', '1', '-q:v', String(quality), '-f', 'mjpeg', 'pipe:1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout.on('data', c => out.push(c)); p.stderr.on('data', c => { if (err.length < 500) err += c; });
    p.on('error', e => { clearTimeout(t); fail(new Fault(e.code === 'ENOENT' ? 'ffmpeg_missing' : 'picture_failed', e.code === 'ENOENT' ? 'ffmpeg is not installed on the studio computer.' : 'The picture could not be processed.')); });
    p.on('close', () => { clearTimeout(t); const b = Buffer.concat(out); typeOf(b) ? done(b) : fail(new Fault('picture_failed', 'The picture could not be read.')); });
    p.stdin.on('error', () => {}); p.stdin.end(input);
  });
}
const fit = n => `scale=w='min(${n},iw)':h='min(${n},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
export const shrink = (b, edge, quality = 4) => ffmpeg(b, `${fit(edge)},format=yuvj420p`, { quality });

/** A box {x0,y0,x1,y1} (fractions) with [margin] percent of its size around it, kept inside the photo. */
export function grow(box, margin) {
  const dx = (box.x1 - box.x0) * margin / 100, dy = (box.y1 - box.y0) * margin / 100, c = v => Math.min(1, Math.max(0, v));
  return { x0: c(box.x0 - dx), y0: c(box.y0 - dy), x1: c(box.x1 + dx), y1: c(box.y1 + dy) };
}
const cropped = b => { const n = v => v.toFixed(5); return `crop=w='max(16,iw*${n(b.x1 - b.x0)})':h='max(16,ih*${n(b.y1 - b.y0)})':x='iw*${n(b.x0)}':y='ih*${n(b.y0)}'`; };
export const crop = (b, box, edge = 1280) => ffmpeg(b, `${cropped(box)},${fit(edge)},format=yuvj420p`);

const LOOKS = {
  pencil: "format=gray,split[a][b];[b]negate,gblur=sigma=9[c];[a][c]blend=all_mode=dodge,eq=gamma=0.4",
  oil: 'format=yuv444p,median=radius=3,unsharp=5:5:1.5,eq=saturation=1.35:contrast=1.08',
  watercolour: 'format=yuv444p,smartblur=lr=4:ls=1:lt=18,smartblur=lr=4:ls=1:lt=18,eq=brightness=0.08:saturation=1.2',
  'pop-art': "format=yuv444p,gblur=sigma=1.5,format=rgb24,lutrgb=r='floor(val/64)*85':g='floor(val/64)*85':b='floor(val/64)*85',format=yuv444p,eq=saturation=1.8"
};
export const effect = (b, look, box) => ffmpeg(b, `${box ? cropped(box) + ',' : ''}${fit(1024)},${LOOKS[look]},format=yuvj420p`);
