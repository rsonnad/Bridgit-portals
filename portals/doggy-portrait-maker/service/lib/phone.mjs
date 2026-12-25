// The camera phone, over its own Bridgit API with an agent key. Paths and replies: https://bridgit.cc/learn (API revision 162).
import { Fault, bytesOf } from './fault.mjs';
import { typeOf } from './images.mjs';

const PACKAGE = 'doggy-portrait-maker', TABLE = 'portraits';
const AGAIN = new Set(['sensor_busy', 'capture_timeout', 'rate_limited', 'team_unavailable', 'upstream_failed', 'model_not_ready', 'service_start_blocked']);

export class Phone {
  constructor({ settings, key, fetch: f = fetch }) { this.s = settings; this.key = key; this.fetch = f; }
  get ready() { return !!(this.s().phone.url && this.key()); }

  async call(method, path, { body, headers, timeout = 20_000, max = 2_000_000, raw = false, paid = false } = {}) {
    if (!this.ready) throw new Fault('phone_not_set_up', 'Set up the camera phone first.');
    let res, b;
    try {
      res = await this.fetch(this.s().phone.url.replace(/\/+$/, '') + path, { method, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { authorization: 'Bearer ' + this.key(), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
      b = await bytesOf(res, max);
    } catch (e) {
      if (e instanceof Fault) throw e;
      // A refused connection never reached the phone; anything else may have.
      const refused = ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN'].includes(e.cause?.code);
      throw new Fault('phone_unreachable', "The camera phone didn't answer.", { again: true, unsure: paid && !refused });
    }
    if (raw && res.ok) return { bytes: b, headers: res.headers };
    let v = null; try { v = JSON.parse(b); } catch { /* handled below */ }
    if (!res.ok) {
      const code = typeof v?.error === 'string' ? v.error : res.status === 401 ? 'unauthorized' : 'phone_error';
      // image_provider_failed covers both a refusal and a lost answer. Asking again with the same key tells them apart.
      const text = res.status === 401 ? "The camera phone didn't accept the agent key." : typeof v?.message === 'string' ? v.message.slice(0, 300) : `The camera phone answered ${res.status}.`;
      throw new Fault(code, text, { again: AGAIN.has(code), unsure: paid && (['image_outcome_unknown', 'image_in_progress', 'image_provider_failed'].includes(code) || (res.status >= 500 && !v?.error)) });
    }
    if (!v || typeof v !== 'object') throw new Fault('phone_error', "The camera phone's answer could not be read.", { unsure: paid });
    return v;
  }

  async health() { const h = await this.call('GET', '/v1/health', { timeout: 8000 }); return { name: h.app_label ?? 'Bridgit', version: h.app_version ?? null, battery: h.battery_level ?? null, api_revision: h.api_revision ?? null }; }
  async cameras() {
    const own = [{ kind: 'rear', id: null, name: 'Rear camera' }, { kind: 'front', id: null, name: 'Front camera' }];
    try { const r = await this.call('GET', '/v1/lan-cameras'); return { cameras: [...own, ...(r.cameras ?? []).map(c => ({ kind: 'house', id: String(c.id), name: String(c.name ?? c.id) }))] }; }
    catch (e) { return { cameras: own, house_cameras_problem: e.message }; }
  }
  async snapshot({ kind, house_id }) {
    const r = kind === 'house' ? await this.call('POST', '/v1/lan-cameras/snapshot', { body: { camera: house_id }, timeout: 60_000, max: 16_000_000 })
      : await this.call('POST', '/v1/camera/snapshot', { body: { camera: kind, size: 'agent' }, timeout: 60_000, max: 16_000_000 });
    const bytes = Buffer.from(String(r.data_base64 ?? ''), 'base64');
    if (!typeOf(bytes)) throw new Fault('phone_error', 'The camera phone sent no photo.', { again: true });
    const at = typeof r.captured_at === 'number' ? r.captured_at : Date.parse(r.captured_at);
    return { bytes, at: Number.isFinite(at) ? at : null };
  }
  async find(jpeg, where) {
    const r = await this.call('POST', '/v1/images/find', { timeout: 90_000, body: { query: 'the dog (a real dog, not a toy, statue or picture of one)', data_base64: jpeg.toString('base64'), max_items: 5, ...(where === 'phone' ? { engine: 'on_device_detector' } : { mode: 'cloud' }) } });
    const boxes = (Array.isArray(r.items) ? r.items : []).map(i => i?.box).filter(b => b && ['x0', 'y0', 'x1', 'y1'].every(k => Number.isFinite(b[k]))).map(b => ({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 })).filter(b => b.x1 > b.x0 && b.y1 > b.y0);
    const area = b => (b.x1 - b.x0) * (b.y1 - b.y0);
    return { box: boxes.sort((a, b) => area(b) - area(a))[0] ?? null, model: r.model ?? r.source ?? null, cost_usd: Number.isFinite(r.cost_usd) ? r.cost_usd : 0 };
  }
  async paint(body, key) {
    const r = await this.call('POST', '/v1/images/generations', { body, headers: { 'idempotency-key': key }, timeout: 230_000, max: 24_000_000, paid: true });
    return { bytes: Buffer.from(String(r.data?.[0]?.b64_json ?? ''), 'base64'), model: r.model ?? null, cost_usd: Number.isFinite(r.cost_usd) ? r.cost_usd : null, estimated: r.cost_estimated === true };
  }
  async allowance() { const r = await this.call('GET', '/v1/images/usage'); return { limit: r.limit, used: r.used, remaining: r.remaining, resets_at: r.resets_at }; }

  /** The phone's own copy of this applet, or null when it isn't installed. */
  async applet() {
    const r = await this.call('GET', '/v1/applets/installed'), want = this.s().phone.applet_id;
    const a = (r.installed ?? []).find(x => want ? x.id === want : x.package_id === PACKAGE);
    return a && /^[A-Za-z0-9_-]{1,64}$/.test(a.id) ? { id: a.id, version: a.version, status: a.status, camera: a.config?.camera ?? null } : null;
  }
  async rows(applet) {
    const out = []; let since = null;
    for (let i = 0; i < 20; i++) {
      const r = await this.call('GET', `/v1/applets/installed/${applet}/tables/${TABLE}/rows?limit=200${since ? '&since=' + encodeURIComponent(since) : ''}`);
      out.push(...(r.items ?? [])); if (!r.next || r.next === since) break; since = r.next;
    }
    return out;
  }
  async photo(applet, ref) {
    const id = /^kept:([a-z0-9]{1,40})$/.exec(ref ?? '')?.[1];
    if (!id) throw new Fault('photo_missing', 'The photo is no longer on the phone.');
    const { bytes } = await this.call('GET', `/v1/applets/installed/${applet}/photos/${id}`, { raw: true, timeout: 60_000, max: 21_000_000 });
    if (!typeOf(bytes)) throw new Fault('photo_missing', "The phone's photo could not be read.");
    return bytes;
  }
  async report(applet, row, set) {
    const path = `/v1/applets/installed/${applet}/tables/${TABLE}/rows/${encodeURIComponent(row)}`;
    try { return await this.call('PATCH', path, { body: { set } }); }
    catch (e) {
      // Applet 1.0 has fewer columns and no "painting" or "failed".
      if (e.code !== 'invalid_parameter') throw e;
      if (set.status === 'painting') return null;
      return this.call('PATCH', path, { body: { set: { status: set.status === 'painted' ? 'painted' : 'skipped' } } });
    }
  }
}
