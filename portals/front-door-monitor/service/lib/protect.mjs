// UniFi Protect smart detections (person, vehicle, package), read from the console's own local API. Free and made
// on the camera, so it is the quickest trigger. The console uses a self-signed certificate: its fingerprint is
// pinned, and checked before the user name and password are sent.
import tls from 'node:tls';
import https from 'node:https';

const split = host => { const m = /^(.*?)(?::(\d+))?$/.exec(host); return { hostname: m[1], port: Number(m[2] || 443) }; };

function connect(host, timeout = 8000) {
  const { hostname, port } = split(host);
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host: hostname, port, rejectUnauthorized: false, ...(/^[\d.]+$|:/.test(hostname) ? {} : { servername: hostname }) });
    s.setTimeout(timeout, () => s.destroy(new Error('no answer in time')));
    s.once('secureConnect', () => { s.off('error', reject); resolve(s); });
    s.once('error', reject);
  });
}
export async function fingerprint(host) { const s = await connect(host); const f = s.getPeerCertificate().fingerprint256; s.destroy(); return f; }

export function protectClient({ host, username, password, fingerprint256 }) {
  let session = null;
  async function request(method, path, { body, headers = {}, max = 8 * 1024 * 1024 } = {}) {
    const socket = await connect(host);
    if (socket.getPeerCertificate().fingerprint256 !== fingerprint256) { socket.destroy(); throw new Error("The Protect console's certificate changed. Check it and set the new fingerprint."); }
    return new Promise((resolve, reject) => {
      const { hostname, port } = split(host);
      const req = https.request({ method, path, hostname, port, agent: false, createConnection: () => socket, headers: { ...headers, connection: 'close', ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}) } }, res => {
        const out = []; let size = 0;
        res.on('data', c => { size += c.length; if (size > max) req.destroy(new Error('The answer is too big')); else out.push(c); });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(out) }));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  async function login() {
    const r = await request('POST', '/api/auth/login', { body: JSON.stringify({ username, password }) });
    if (r.status !== 200) throw new Error(r.status === 429 ? 'Protect is refusing sign-ins for now' : `Protect refused the sign-in (${r.status})`);
    const cookie = (r.headers['set-cookie'] ?? []).map(c => c.split(';')[0]).find(c => c.startsWith('TOKEN='));
    if (!cookie) throw new Error('Protect sent no session');
    session = { cookie, at: Date.now() };
  }
  async function get(path) {
    if (!session || Date.now() - session.at > 12 * 3600_000) await login();
    let r = await request('GET', path, { headers: { cookie: session.cookie } });
    if (r.status === 401) { await login(); r = await request('GET', path, { headers: { cookie: session.cookie } }); }
    return r;
  }
  return {
    /** Smart detections between two times: [{id, camera, types, score, start, end}]. */
    async events(from, to) {
      const r = await get(`/proxy/protect/api/events?start=${Math.floor(from)}&end=${Math.floor(to)}&types=smartDetectZone`);
      if (r.status !== 200) throw new Error(`Protect answered ${r.status}`);
      const list = JSON.parse(r.body);
      if (!Array.isArray(list)) throw new Error("Protect's answer wasn't a list");
      return list.filter(e => typeof e?.id === 'string' && Array.isArray(e.smartDetectTypes))
        .map(e => ({ id: e.id, camera: e.camera, types: e.smartDetectTypes, score: Number(e.score) || 0, start: Number(e.start) || to, end: Number(e.end) || null }));
    },
    async thumbnail(id) {
      const r = await get(`/proxy/protect/api/thumbnails/e-${encodeURIComponent(id)}`);
      return r.status === 200 && r.body[0] === 0xff && r.body[1] === 0xd8 ? r.body : null;
    }
  };
}
