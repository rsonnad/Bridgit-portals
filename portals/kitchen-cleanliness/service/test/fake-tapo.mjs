// A stand-in for a Tapo camera, close enough to prove the real connection code: H.264 over RTSP with digest sign-in
// (TCP only), ONVIF with a clock that is hours off, and answers to both discovery protocols.
import net from 'node:net';
import http from 'node:http';
import dgram from 'node:dgram';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';

const md5 = s => createHash('md5').update(s).digest('hex');
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));

export const tdpAnswer = (model = 'C210', mac = 'AA-BB-CC-00-11-22') => Buffer.concat([Buffer.from([2, ...Array(15).fill(0)]), Buffer.from(JSON.stringify({ error_code: 0, result: { device_type: 'SMART.IPCAMERA', device_model: `${model}(US)`, mac, encrypt_info: { data: 'PRIVATE' } } }))]);
export const WS_ANSWER = Buffer.from('<e:Envelope><e:Body><d:ProbeMatches><d:ProbeMatch><d:Scopes>onvif://www.onvif.org/name/TP-IPC onvif://www.onvif.org/hardware/Tapo%20C210</d:Scopes></d:ProbeMatch></d:ProbeMatches></e:Body></e:Envelope>');

export async function fakeTapo({ username = 'kitchen', password = 'p@ss:w/ord\'1 ü', model = 'C210', mac = 'AA-BB-CC-00-11-22', scene = 'clean' } = {}) {
  const state = { scene, plays: 0, skew: 2 * 3600_000 }, players = new Set(), closers = [];
  // ---- video: one stored key frame, sent again and again as RTP. No encoder, so tests stay quick on a busy machine ----
  let seq = 0, ts = 0;
  const packets = nals => nals.flatMap((n, i) => {
    const last = i === nals.length - 1, parts = [];
    if (n.length <= 1200) parts.push(n);
    else for (let o = 1; o < n.length; o += 1200) parts.push(Buffer.concat([Buffer.from([(n[0] & 0xe0) | 28, (o === 1 ? 0x80 : 0) | (o + 1200 >= n.length ? 0x40 : 0) | (n[0] & 0x1f)]), n.subarray(o, o + 1200)]));
    return parts.map((p, j) => { const h = Buffer.alloc(16); h[0] = 0x24; h.writeUInt16BE(p.length + 12, 2); h[4] = 0x80; h[5] = 96 | (last && j === parts.length - 1 ? 0x80 : 0); h.writeUInt16BE(seq = (seq + 1) & 0xffff, 6); h.writeUInt32BE(ts >>> 0, 8); h.writeUInt32BE(7, 12); return Buffer.concat([h, p]); });
  });
  const nals = scene => { const b = readFileSync(new URL(`scenes/${scene}.h264`, import.meta.url)), at = []; for (let i = 0; (i = b.indexOf('\0\0\x01', i, 'latin1')) >= 0; i += 3) at.push(i); return at.map((i, k) => b.subarray(i + 3, k + 1 < at.length ? at[k + 1] - (b[at[k + 1] - 1] === 0 ? 1 : 0) : b.length)); };
  const film = setInterval(() => { if (!players.size) return; ts += 18_000; const b = Buffer.concat(packets(nals(state.scene))); for (const s of players) s.write(b); }, 200);
  const rtsp = net.createServer(sock => {
    const nonce = randomBytes(8).toString('hex'); let buf = '';
    sock.on('error', () => {}); sock.on('close', () => players.delete(sock));
    sock.on('data', d => {
      buf += d.toString('latin1');
      for (let i; (i = buf.indexOf('\r\n\r\n')) >= 0;) {
        const lines = buf.slice(0, i).split('\r\n'); buf = buf.slice(i + 4);
        const [method, uri] = lines[0].split(' '), H = Object.fromEntries(lines.slice(1).map(l => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
        const reply = (code, head = {}, body = '') => sock.write(`RTSP/1.0 ${code}\r\nCSeq: ${H.cseq}\r\n${Object.entries({ ...head, ...(body ? { 'Content-Length': body.length } : {}) }).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n${body}`);
        if (method === 'OPTIONS') { reply('200 OK', { Public: 'OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN' }); continue; }
        const a = Object.fromEntries([...(H.authorization ?? '').matchAll(/(\w+)="([^"]*)"/g)].map(x => [x[1], x[2]]));
        const want = md5(`${md5(Buffer.from(`${username}:tapo:${password}`))}:${nonce}:${md5(`${method}:${a.uri}`)}`);
        if (a.response !== want) { reply('401 Unauthorized', { 'WWW-Authenticate': `Digest realm="tapo", nonce="${nonce}"` }); continue; }
        if (method === 'DESCRIBE') { if (!/\/stream[12]\/?$/.test(uri)) reply('404 Not Found'); else reply('200 OK', { 'Content-Type': 'application/sdp', 'Content-Base': uri + '/' }, 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=tapo\r\nt=0 0\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=fmtp:96 packetization-mode=1\r\na=control:track1\r\n'); }
        else if (method === 'SETUP') { if (!/TCP/.test(H.transport)) reply('461 Unsupported Transport'); else reply('200 OK', { Transport: 'RTP/AVP/TCP;unicast;interleaved=0-1', Session: '1' }); }
        else if (method === 'PLAY') { reply('200 OK', { Session: '1' }); state.plays++; players.add(sock); }
        else if (method === 'TEARDOWN') { reply('200 OK'); players.delete(sock); }
        else reply('501 Not Implemented');
      }
    });
  });
  const port = await listen(rtsp); closers.push(() => { rtsp.close(); players.forEach(s => s.destroy()); });
  // ---- ONVIF ----
  const onvif = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    const now = new Date(Date.now() + state.skew), out = (code, x) => { res.writeHead(code, { 'content-type': 'application/soap+xml' }); res.end(`<?xml version="1.0"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><SOAP-ENV:Body>${x}</SOAP-ENV:Body></SOAP-ENV:Envelope>`); };
    if (req.url !== '/onvif/service') return out(404, '');
    if (b.includes('GetSystemDateAndTime')) return out(200, `<tds:GetSystemDateAndTimeResponse><tds:SystemDateAndTime><tt:UTCDateTime><tt:Time><tt:Hour>${now.getUTCHours()}</tt:Hour><tt:Minute>${now.getUTCMinutes()}</tt:Minute><tt:Second>${now.getUTCSeconds()}</tt:Second></tt:Time><tt:Date><tt:Year>${now.getUTCFullYear()}</tt:Year><tt:Month>${now.getUTCMonth() + 1}</tt:Month><tt:Day>${now.getUTCDate()}</tt:Day></tt:Date></tt:UTCDateTime></tds:SystemDateAndTime></tds:GetSystemDateAndTimeResponse>`);
    const g = k => new RegExp(`<\\w+:${k}(?:\\s[^>]*)?>([^<]*)<`).exec(b)?.[1] ?? '', created = g('Created');
    const digest = createHash('sha1').update(Buffer.concat([Buffer.from(g('Nonce'), 'base64'), Buffer.from(created + password)])).digest('base64');
    if (g('Username') !== username || g('Password') !== digest || Math.abs(Date.parse(created) - now) > 60_000) return out(400, '<SOAP-ENV:Fault><SOAP-ENV:Code><SOAP-ENV:Subcode><SOAP-ENV:Value>ter:NotAuthorized</SOAP-ENV:Value></SOAP-ENV:Subcode></SOAP-ENV:Code></SOAP-ENV:Fault>');
    out(200, `<tds:GetDeviceInformationResponse><tds:Manufacturer>tp-link</tds:Manufacturer><tds:Model>Tapo ${model}</tds:Model><tds:FirmwareVersion>1.4.2</tds:FirmwareVersion></tds:GetDeviceInformationResponse>`);
  });
  const onvif_port = await listen(onvif); closers.push(() => { onvif.close(); onvif.closeAllConnections(); });
  // ---- discovery ----
  const udp = async on => { const s = dgram.createSocket('udp4'); s.on('message', (b, r) => { const a = on(b); if (a) s.send(a, r.port, r.address); }); await new Promise(r => s.bind(0, '127.0.0.1', r)); closers.push(() => s.close()); return s.address().port; };
  const tdp = await udp(b => b[0] === 2 && JSON.parse(b.subarray(16)).params.rsa_key.includes('BEGIN PUBLIC KEY') ? tdpAnswer(model, mac) : null);
  const ws = await udp(b => /NetworkVideoTransmitter/.test(b) ? WS_ANSWER : null);
  return {
    host: '127.0.0.1', port, onvif_port, username, password, state, ports: { tdp: [tdp], ws },
    network: { address: '127.0.0.1', broadcast: '127.0.0.1', direct: true, has: () => true },
    show(scene) { state.scene = scene; },
    close() { clearInterval(film); closers.forEach(c => c()); }
  };
}

/** A stand-in for the vision service. Refuses anything the real contract would refuse. */
export async function fakeVision() {
  const v = { token: 'test-token', calls: [], answer: {}, status: 200 };
  const s = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    const j = JSON.parse(b), out = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== 'Bearer ' + v.token) return out(401, { error: 'unauthorized' });
    if (v.status !== 200) return out(v.status, {});
    const img = Buffer.from(j.images?.[0]?.base64 ?? '', 'base64');
    if (j.model !== 'clef-omni' || typeof j.state !== 'string' || img[0] !== 0xff || j.images.length > 4 || Object.keys(j.questions).length > 64) return out(400, { error: 'invalid_parameter' });
    v.calls.push(j);
    const answers = {};
    for (const [k, q] of Object.entries(j.questions)) {
      if (!q.instructions || q.instructions.length > 1000 || !['noul', 'choice'].includes(q.type)) return out(400, { error: 'invalid_parameter' });
      if (q.type === 'noul') answers[k] = { type: 'noul', noul: v.answer[k] ?? (k === 'visible' ? 0.97 : 0.02) };
      else { const c = v.answer[k] ?? 'clean'; answers[k] = { type: 'choice', choice: c, confidence: 0.5, probabilities: Object.fromEntries(Object.keys(q.criteria).map(x => [x, x === c ? 0.8 : 0.05])) }; }
    }
    out(200, { model: 'clef-omni', answers });
  });
  const port = await listen(s);
  return Object.assign(v, { url: `http://127.0.0.1:${port}/v1/clef`, close: () => { s.close(); s.closeAllConnections(); } });
}
