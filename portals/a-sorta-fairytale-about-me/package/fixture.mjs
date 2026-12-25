// The built card in a small stand-in page, with a device that answers like Bridgit and keeps real table rows.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
export const pkg = JSON.parse(readFileSync(new URL('applet.json', import.meta.url), 'utf8'));
const script = pkg.assets['card.html'].text.match(/<script>([\s\S]*?)<\/script>/)[1];
export const ok = body => ({ ok: true, status: 200, body });
export const no = (message, error = 'upstream_failed', status = 502) => ({ ok: false, status, body: { message, error } });
export const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
export const STORY = 'You found the key. '.repeat(80);

export function device(tables = {}) {
  const rows = { stories: [], runs: [], settings: [], ...tables };
  let n = 0;
  return { rows, answer(r) {
    const t = r.path.match(/^\/v1\/applet\/tables\/(\w+)\/rows(?:\/(.+))?$/);
    if (t) {
      const [, name, id] = t, list = rows[name], keep = pkg.processing.tables.find(x => x.id === name).max_rows;
      if (r.method === 'POST') { const row = { id: 'r' + ++n, at: Date.now(), by: { type: 'card' }, ...structuredClone(r.body.row) }; list.push(row); if (list.length > keep) list.shift(); return ok(row); }
      if (r.method === 'PATCH') { const row = list.find(x => x.id === id); if (!row) return no('No such row', 'row_not_found', 404); Object.assign(row, structuredClone(r.body.set), { edited_at: Date.now() }); return ok(row); }
      return ok({ items: structuredClone(list), next: null, count: list.length });
    }
    switch (r.path) {
      case '/v1/health': return ok({ api_revision: 124 });
      case '/v1/camera/video': return ok({ video_capture_id: 'video1', camera: 'rear', frames: [{ capture_id: 'frame1' }, { capture_id: 'frame2' }] });
      case '/v1/camera/snapshot': return ok({ capture: { capture_id: 'portrait' } });
      case '/v1/location': return ok({ latitude: 52, longitude: 21 });
      case '/v1/services/context': return ok({ service: r.body.service, data: { secret_place: 'Hidden Alley' }, cost_usd: 0.01 });
      case '/v1/story/generate': return ok({ presentation_token: '1', mode: r.body.mode, title: 'A tiny kingdom', narration: STORY, cost_usd: 0.004 });
      case '/v1/speaker': return ok({ playing: null, queued: [] });
      default: return ok({});
    }
  } };
}

export function card(handler, { config, now } = {}) {
  const nodes = new Map(), calls = [], portal = { functions: [], state: null, call: null };
  const make = () => ({ value: '', disabled: false, hidden: false, textContent: '', className: '', attrs: {}, children: [],
    replaceChildren(...k) { this.children = k; }, append(...k) { this.children.push(...k); }, prepend(...k) { this.children.unshift(...k); },
    setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } });
  const node = id => { if (!nodes.has(id)) nodes.set(id, make()); return nodes.get(id); };
  const data = JSON.stringify({ ...pkg.ui.card.data, config: { ...pkg.defaults, ...config } });
  const context = { document: { getElementById: node, createElement: tag => Object.assign(make(), { tag }) },
    window: { Bridgit: { async act(r) { calls.push(r); return handler(r); }, portal: { expose: (n, s) => { portal.functions.push([n, s]); return true; }, setState: s => { portal.state = JSON.parse(JSON.stringify(s)); }, on: (e, f) => { portal.call = f; } } } },
    // Short waits pass at once; time limits never fire.
    setTimeout: (fn, ms) => { if (ms <= 1000) setImmediate(fn); return 1; }, clearTimeout() {}, setInterval: () => 1, clearInterval() {}, Date: now ? class extends Date { static now() { return now(); } } : Date, Error, console };
  vm.runInNewContext(script.replace('/*RECIPE*/{}', () => '/*RECIPE*/' + data), context);
  const text = n => typeof n === 'string' ? n : n == null ? '' : [n.textContent, ...n.children.map(text)].join(' ');
  return { node, calls, portal, text: id => text(node(id)), paths: () => calls.map(c => c.path),
    async capture(mode = 'kind') { await settle(); node(mode).onclick(); await node('panorama').onclick(); await node('portrait').onclick(); },
    async tale(mode) { await this.capture(mode); await node('create').onclick(); await settle(); } };
}
