// Finds cameras on the home network without signing in to anything: TP-Link's own discovery (the read-only TDP v2
// question the Tapo app and python-kasa ask, UDP 20002 and 20004) and ONVIF WS-Discovery (UDP 3702).
import dgram from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';

const num = ip => ip.split('.').reduce((n, x) => n * 256 + Number(x), 0) >>> 0;
const dotted = n => [24, 16, 8, 0].map(s => (n >>> s) & 255).join('.');
/** The machine's own home networks. Containers, VPNs and virtual switches are left out. */
export function lans(list = networkInterfaces()) {
  return Object.entries(list).filter(([n]) => !/^(lo|docker|br-|veth|virbr|tailscale|tun|tap|wg|zt)/.test(n)).flatMap(([, a]) => a ?? [])
    .filter(a => a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))
    .map(a => { const mask = num(a.netmask), net = (num(a.address) & mask) >>> 0; return { address: a.address, broadcast: dotted((net | ~mask) >>> 0), has: ip => ((num(ip) & mask) >>> 0) === net }; });
}

let key;
export function tdpQuery() {
  key ??= generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' });
  const body = Buffer.from(JSON.stringify({ params: { rsa_key: key } })), head = Buffer.alloc(16);
  head[0] = 2; head.writeUInt16BE(1, 2); head.writeUInt16BE(body.length, 4); head[6] = 17;
  randomBytes(4).copy(head, 8); head.writeUInt32BE(0x5A6B7C8D, 12);
  const all = Buffer.concat([head, body]);
  all.writeUInt32BE(crc32(all), 12);
  return all;
}
const clean = s => typeof s === 'string' ? s.replace(/[^\w .()/-]/g, '').trim().slice(0, 60) || null : null;
const mac = s => /^([0-9A-F]{2}[-:]?){5}[0-9A-F]{2}$/i.test(s ?? '') ? s.replace(/[-:]/g, '').toUpperCase() : null;
/** A Tapo camera's answer, or null for anything else. Encrypted account data in it is ignored. */
export function tdpParse(b) {
  try {
    if (b.length < 17 || b.length > 8192 || b[0] !== 2) return null;
    const { error_code, result: r } = JSON.parse(b.subarray(16).toString('utf8'));
    if (error_code !== 0 || !/\.IPCAMERA$/.test(r.device_type)) return null;
    return { tapo: true, model: clean(String(r.device_model ?? '').replace(/\(.*$/, '')), device_id: mac(r.mac) };
  } catch { return null; }
}
export const wsProbe = () => Buffer.from(`<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:n="http://www.onvif.org/ver10/network/wsdl"><s:Header><a:MessageID>uuid:${randomUUID()}</a:MessageID><a:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To><a:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</a:Action></s:Header><s:Body><d:Probe><d:Types>n:NetworkVideoTransmitter</d:Types></d:Probe></s:Body></s:Envelope>`);
export function wsParse(b) {
  const t = b.length <= 16384 ? b.toString('utf8') : '';
  if (!/ProbeMatches/.test(t)) return null;
  const scope = k => { const v = new RegExp(`onvif://www\\.onvif\\.org/${k}/([^\\s<]+)`, 'i').exec(t)?.[1]; try { return v ? clean(decodeURIComponent(v)) : null; } catch { return null; } };
  const name = scope('name'), hardware = scope('hardware');
  return { tapo: /tapo|tp-?link/i.test(`${name} ${hardware}`), model: hardware ?? name, device_id: null };
}

/** Cameras that answer within [wait] ms: [{host, model, tapo, device_id}], Tapo first. Throws when nothing could be asked: that isn't "no camera". */
export async function discover({ wait = 3000, networks = lans(), ports = { tdp: [20002, 20004], ws: 3702 }, open = () => dgram.createSocket({ type: 'udp4', reuseAddr: true }) } = {}) {
  if (!networks.length) throw new Error('this computer has no home network address');
  const found = new Map(); let asked = 0, refusal = null;
  const note = (host, hit) => { if (!hit) return; const old = found.get(host); found.set(host, { host, model: old?.tapo ? old.model ?? hit.model : hit.model ?? old?.model ?? null, tapo: hit.tapo || !!old?.tapo, device_id: hit.device_id ?? old?.device_id ?? null }); };
  await Promise.all(networks.flatMap(n => [
    ask(n, tdpQuery(), ports.tdp.flatMap(p => [n.broadcast, ...(n.direct ? [] : ['255.255.255.255'])].map(a => [a, p])), tdpParse),
    ask(n, wsProbe(), [[n.direct ? n.address : '239.255.255.250', ports.ws]], wsParse)
  ]));
  if (!asked) throw new Error(`this computer may not ask on the network (${refusal ?? 'no answer from the system'})`);
  return [...found.values()].sort((a, b) => b.tapo - a.tapo || num(a.host) - num(b.host)).slice(0, 32);

  function ask(n, query, targets, parse) {
    return new Promise(resolve => {
      const s = open(), send = () => { for (const [a, p] of targets) s.send(query, p, a, e => { if (e) refusal = e.code ?? e.message; else asked++; }); };
      const again = setTimeout(send, wait / 3), stop = setTimeout(end, wait);
      function end() { clearTimeout(again); clearTimeout(stop); try { s.close(); } catch { /* closed */ } resolve(); }
      s.on('error', e => { refusal = e.code ?? e.message; end(); });
      s.on('message', (b, from) => { if (n.has(from.address)) note(from.address, parse(b)); });
      s.bind(0, n.address, () => { try { s.setBroadcast(true); s.setMulticastInterface(n.address); s.setMulticastTTL(1); } catch { /* no multicast here */ } send(); });
    });
  }
}
