// Host adapter: the portal page, served by the monitor itself. Every call goes to the REST API that agents use;
// ROUTES is made from the service's own operation table when the page is built.
const Host = (() => {
  const ROUTES = /*ROUTES*/{};
  const KEY = 'front-door-key';
  const store = { get: () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } }, set: v => { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch { /* private window: kept for this page only */ } } };
  let key = store.get();
  async function request(op, args = {}) {
    const [method, path] = ROUTES[op].split(' '), rest = { ...args };
    let url = path.replace(/\{(\w+)\}/g, (_, k) => { const v = rest[k]; delete rest[k]; return encodeURIComponent(v); }), body;
    if (method === 'GET' || method === 'DELETE') { const q = new URLSearchParams(Object.entries(rest).filter(([, v]) => v !== undefined)).toString(); if (q) url += '?' + q; }
    else body = JSON.stringify(rest.camera ?? rest);
    let r;
    try { r = await fetch(url, { method, body, headers: { authorization: 'Bearer ' + key, ...(body ? { 'content-type': 'application/json' } : {}) }, signal: AbortSignal.timeout(35000) }); }
    catch { throw new Error('The monitor isn’t answering. Check that this device is on the house network or VPN.'); }
    if (r.ok) return r;
    const j = await r.json().catch(() => ({}));
    throw Object.assign(new Error(j.message || 'The monitor answered ' + r.status), { code: j.error, field: j.field });
  }
  return {
    kind: 'web', live: true, thumbnails: true, secrets: true, refresh: 5000, page: 50,
    ready: () => !!key,
    enter(k) { key = k.trim(); store.set(key); },
    leave() { key = ''; store.set(''); },
    call: async (op, args) => (await request(op, args)).json(),
    async picture(op, id) { const r = await request(op, { id }); return { src: URL.createObjectURL(await r.blob()), at: r.headers.get('x-picture-at') }; },
    done: src => { if (src?.startsWith('blob:')) URL.revokeObjectURL(src); }
  };
})();
