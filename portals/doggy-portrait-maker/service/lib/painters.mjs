// The three painters. Each takes the photo and the prompt and gives back picture bytes and what it cost.
import { Fault, bytesOf } from './fault.mjs';
import { crop, effect, typeOf } from './images.mjs';

const SIZES = { tall: '1024x1536', square: '1024x1024', wide: '1536x1024' };
const say = (v, words) => v && v !== 'unclear' ? words(v.replaceAll('_', ' ')) : null;

/** The dog in words: the owner's description first, then what the phone's check saw. */
export function dogWords(dog, look) {
  const seen = look && [say(look.coat, v => `a ${v} coat`), say(look.coat_length, v => `${v} fur`), say(look.ears, v => `${v} ears`)].filter(Boolean);
  return { described: !!(dog.description || seen?.length), look: [dog.description?.replace(/[.\s]+$/, ''), seen?.length ? `The dog has ${seen.join(', ')}` : null].filter(Boolean).join('. '), pose: say(look?.pose, v => v === 'face' ? 'head and shoulders, facing the viewer' : v) };
}
export function promptFor({ style, dog, look, sees }) {
  const w = dogWords(dog, look);
  return [sees ? 'Paint a portrait of the dog in this photo. Keep its real markings, colours, face and pose. Leave out people and clutter.' : 'Paint a portrait of one dog.',
    w.look && `About the dog: ${w.look}.`, !sees && w.pose && `Pose: ${w.pose}.`, `Style: ${style.prompt}`, 'One dog only. No words, signature, frame or watermark.'].filter(Boolean).join('\n');
}
export const PAINTERS = {
  bridgit: { sees: false, paid: true, sameKey: true, where: 'phone',
    async paint({ phone, prompt, key, s }) {
      const flux = s.bridgit_model === 'flux';
      return phone.paint({ prompt, size: SIZES[s.shape], output_format: 'jpeg', quality: flux ? 'medium' : s.quality, ...(flux ? { task_key: 'flux_image_generation' } : {}) }, key);
    } },
  service: { sees: true, paid: true, sameKey: false, where: 'service',
    async paint({ photo, box, prompt, s, secret, fetch: f = fetch }) {
      const form = new FormData(), pic = box ? await crop(photo, box) : photo, type = typeOf(pic);
      form.set('model', s.service_model); form.set('prompt', prompt); form.set('n', '1'); form.set('size', SIZES[s.shape]); form.set('quality', s.quality);
      form.set('image', new Blob([pic], { type }), type === 'image/png' ? 'dog.png' : 'dog.jpg');
      let res, b;
      try { res = await f(s.service_url.replace(/\/+$/, '') + '/images/edits', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(240_000), headers: secret ? { authorization: 'Bearer ' + secret } : {}, body: form }); b = await bytesOf(res, 40_000_000); }
      catch (e) {
        if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH'].includes(e.cause?.code)) throw new Fault('painter_unreachable', "The image service didn't answer.", { again: true });
        throw new Fault('painter_unknown', "The image service didn't finish answering. It may have painted and charged for the picture.", { unsure: true });
      }
      let v = null; try { v = JSON.parse(b); } catch { /* handled below */ }
      if (!res.ok) {
        const why = typeof v?.error?.message === 'string' ? v.error.message.slice(0, 200) : `It answered ${res.status}.`;
        throw new Fault('painter_refused', `The image service refused: ${why}`, { again: res.status === 429, unsure: res.status >= 500 });
      }
      return { bytes: Buffer.from(String(v?.data?.[0]?.b64_json ?? ''), 'base64'), model: s.service_model, cost_usd: null };
    } },
  effects: { sees: true, paid: false, sameKey: true, where: 'studio',
    async paint({ photo, box, style }) { return { bytes: await effect(photo, style.effect, box), model: 'Photo effect: ' + style.effect, cost_usd: 0 }; } }
};
