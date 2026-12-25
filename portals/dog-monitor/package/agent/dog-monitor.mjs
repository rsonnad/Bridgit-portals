#!/usr/bin/env node
// The managing agent's client for Dog Monitor: status, topology, history, settings, pause and the page, over Bridgit's
// own APIs. Import DogMonitor, or run it:
//
//   BRIDGIT_URL=http://<host>:<port> BRIDGIT_KEY=… node dog-monitor.mjs status
//   … topology | how | settings | checks [--limit 20] | moments | episodes main|audio | photos | native-history
//   … set '{"meal_deadline":"19:00"}' --intent "Later dinner" [--review review.json | --review-unavailable "why"] [--send]
//   … pause | resume
//   … page [--send]            (also BRIDGIT_CLOUD_URL and BRIDGIT_CLOUD_KEY to send)
//
// `set` and `page` only show what they would do unless --send is given. Keys come from the environment, are sent only
// to the address they belong to, and are never printed.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { problems, WATCH_NAMES } from '../src/settings.mjs';
import { topology } from '../src/topology.mjs';
import { orchestration } from '../src/orchestration.mjs';
import { restarted } from '../src/definition.mjs';
import { page, PAGE_ID } from '../src/page.mjs';

const PACKAGE = 'dog-monitor';
export class ApiError extends Error {
  constructor(status, body) { super(body?.message || body?.error || `HTTP ${status}`); this.status = status; this.code = body?.error ?? null; }
}

export class DogMonitor {
  /** [device] and [cloud]: {url, key}. The cloud is needed only to read or send the page. */
  constructor({ device, cloud = null, fetchImpl = fetch }) { this.device = device; this.cloud = cloud; this.fetch = fetchImpl; }

  async call(to, method, path, body, headers = {}) {
    if (!to?.url || !to?.key) throw new Error('No address or key for this call.');
    const res = await this.fetch(to.url.replace(/\/$/, '') + path, { method, redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${to.key}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const out = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, out);
    return out;
  }
  get(path) { return this.call(this.device, 'GET', '/v1' + path); }

  /** The installed applet's entry; throws when it isn't installed. */
  async instance() {
    const found = (await this.get('/applets/installed')).installed.find(a => a.package_id === PACKAGE);
    if (!found) throw new Error('Dog Monitor isn’t installed on this device.');
    return found;
  }
  /** Names the owner gave enrolled cameras; empty when this key may not list them. */
  async names() {
    try {
      const r = await this.get('/lan-cameras');
      return Object.fromEntries((r.cameras ?? []).map(c => [c.id, c.name]).filter(([id, name]) => id && name));
    } catch (e) { if (e instanceof ApiError && [403, 404].includes(e.status)) return {}; throw e; }
  }
  async topology() { const [a, names] = await Promise.all([this.instance(), this.names()]); return topology(a.config, { names }); }
  async how() { return orchestration((await this.instance()).config); }

  /** Everything needed to say how the monitor is doing, without taking a photo or paying for a check. */
  async status() {
    const a = await this.instance();
    const [data, newest] = await Promise.all([this.get(`/applets/installed/${a.id}/data`), this.checks(1, a)]);
    return { id: a.id, version: a.version, status: a.status, lifecycle: a.lifecycle, budget: a.budget, config: a.config, web_portal: a.web_portal ?? null,
      counts: (data.watch_tallies ?? []).map(t => ({ watch: t.id, available: t.available, ...t.counts })),
      tables: (data.tables ?? []).map(t => ({ id: t.id, rows: t.count })), last_check: newest[0] ?? null, notes: topology(a.config).notes };
  }

  async rows(table, limit, a = null) {
    const { id } = a ?? await this.instance();
    const all = [];
    // Pages run oldest first, so the newest are at the end (at most 3,000 rows, fifteen pages).
    for (let since = null, i = 0; i < 20; i++) {
      const p = await this.get(`/applets/installed/${id}/tables/${table}/rows?limit=200${since ? `&since=${encodeURIComponent(since)}` : ''}`);
      all.push(...p.items);
      if (!p.next || p.next === since) break;
      since = p.next;
    }
    return all.slice(-limit).reverse();
  }
  checks(limit = 20, a = null) { return this.rows('checks', limit, a); }
  moments(limit = 20) { return this.rows('moments', limit); }
  photos(limit = 24) { return this.rows('photos', limit); }

  /** Every retained episode of a watch (main or audio), newest first. */
  async episodes(watch = 'main') {
    if (!WATCH_NAMES[watch]) throw new Error('watch must be main or audio.');
    const { id } = await this.instance();
    const out = [];
    for (let offset = 0; offset !== null;) {
      const p = await this.get(`/applets/installed/${id}/data/tallies/${watch}?section=episodes&offset=${offset}`);
      out.push(...p.items.map(([label, start, last, readings]) => ({ label, start: new Date(start).toISOString(), end: new Date(last).toISOString(), readings })));
      offset = p.next ?? null;
    }
    return out.reverse();
  }
  /** Readings of the older built-in Pet monitor, when this device has one. Read only. */
  nativeHistory(limit = 100) { return this.get(`/applets/dog-monitor/history?limit=${limit}`); }

  /** What changing settings would do. Nothing is sent. */
  async plan(patch) {
    const a = await this.instance();
    const dev = await this.get(`/applets/installed/${a.id}/development`);
    const config = { ...dev.config, ...patch };
    const changed = Object.keys(patch).filter(k => JSON.stringify(dev.config[k]) !== JSON.stringify(patch[k])).map(key => ({ key, from: dev.config[key], to: patch[key] }));
    const wrong = problems(config, dev.package.config_schema);
    return { id: a.id, revision: dev.revision, package: dev.package, config, changed, problems: wrong,
      restarts: wrong.length ? [] : restarted(dev.package, dev.config, config).map(w => WATCH_NAMES[w]), notes: wrong.length ? [] : topology(config).notes };
  }
  /**
   * Proposes new settings. The owner approves on the device, so the answer is normally awaiting_owner: that is not done yet.
   * [review]: the practice review the device requires, {model, source_sha256, disposition} or {status: 'unavailable', reason}.
   */
  async configure(patch, { intent, review }) {
    const p = await this.plan(patch);
    if (p.problems.length) throw new Error(p.problems.join(' '));
    if (!p.changed.length) return { status: 'unchanged' };
    if (!intent?.trim()) throw new Error('Say why: intent is what the owner wants.');
    if (!review) throw new Error('A practice review is required: pass its result, or say why it is unavailable.');
    const words = p.changed.map(c => `${c.key} from ${JSON.stringify(c.from)} to ${JSON.stringify(c.to)}`).join(', ');
    const out = await this.call(this.device, 'POST', `/v1/applets/installed/${p.id}/update`, { package: p.package, config: p.config, practice_review: review,
      change: { expected_revision: p.revision, intent: intent.trim(), acceptance: [`The installed settings show ${words}.`, 'Owner checks and kept photos are still there.'].map(s => s.slice(0, 1000)),
        evidence: `Settings only; the package is unchanged. Checked against its config_schema. Counts that restart: ${p.restarts.join(', ') || 'none'}. Not tested on the device.` } }, { 'idempotency-key': randomUUID() });
    return { ...out, changed: p.changed, restarts: p.restarts };
  }
  async pause(paused) { const { id } = await this.instance(); return this.call(this.device, 'POST', `/v1/applets/installed/${id}/pause`, { paused }); }

  /** The page for this installation, from its own settings and camera names. */
  async page(host) { const [a, names] = await Promise.all([this.instance(), this.names()]); return page(a.config, { names, ...(host ? { host } : {}) }); }
  /** Sends the page. The owner approves it; publishing to the web is a separate request this client never makes. */
  async sendPage(host) {
    const definition = await this.page(host), path = `/v1/applets/installed/pkg.${PACKAGE}/pages/${PAGE_ID}`;
    let revision = 0;
    try { revision = (await this.call(this.cloud, 'GET', path)).revision ?? 0; } catch (e) { if (!(e instanceof ApiError) || e.status !== 404) throw e; }
    return this.call(this.cloud, 'PUT', path, { definition, expected_revision: revision }, { 'idempotency-key': randomUUID() });
  }
}

async function main([command, ...rest]) {
  const flag = name => { const i = rest.indexOf('--' + name); return i < 0 ? undefined : rest[i + 1]; };
  const send = rest.includes('--send'), env = process.env, arg = rest[0]?.startsWith('--') ? undefined : rest[0];
  const monitor = new DogMonitor({ device: { url: env.BRIDGIT_URL, key: env.BRIDGIT_KEY }, cloud: { url: env.BRIDGIT_CLOUD_URL, key: env.BRIDGIT_CLOUD_KEY } });
  const limit = Number(flag('limit') ?? 20);
  const commands = {
    status: () => monitor.status(), topology: () => monitor.topology(), how: () => monitor.how(), settings: async () => (await monitor.instance()).config,
    checks: () => monitor.checks(limit), moments: () => monitor.moments(limit), photos: () => monitor.photos(limit), episodes: () => monitor.episodes(arg), 'native-history': () => monitor.nativeHistory(limit),
    pause: () => monitor.pause(true), resume: () => monitor.pause(false), page: () => send ? monitor.sendPage(flag('host')) : monitor.page(flag('host')),
    set: async () => {
      const patch = JSON.parse(arg);
      if (!send) { const { package: _, config: __, ...plan } = await monitor.plan(patch); return { sent: false, ...plan }; }
      const review = flag('review') ? JSON.parse(readFileSync(flag('review'), 'utf8')) : flag('review-unavailable') ? { status: 'unavailable', reason: flag('review-unavailable') } : null;
      return monitor.configure(patch, { intent: flag('intent'), review });
    },
  };
  if (!Object.hasOwn(commands, command ?? '')) throw new Error(`Commands: ${Object.keys(commands).join(', ')}.`);
  console.log(JSON.stringify(await commands[command](), null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exitCode = 1; });
