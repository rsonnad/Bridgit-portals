// Notifications that leave the house, to the one address the owner set. json is signed the Standard Webhooks way
// when a key is set; ntfy is text with a title. Retries keep the same id.
import { createHmac, randomUUID } from 'node:crypto';
import { fetchLimited, why } from './web.mjs';

export function notification(format, message, { secret, now = Date.now(), id = randomUUID() } = {}) {
  if (format === 'ntfy') return { headers: { 'content-type': 'text/plain; charset=utf-8', title: message.title }, body: message.text };
  const body = JSON.stringify({ type: 'kitchen.notice', ...message }), headers = { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': String(Math.floor(now / 1000)) };
  if (secret) headers['webhook-signature'] = 'v1,' + createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64')).update(`${id}.${headers['webhook-timestamp']}.${body}`).digest('base64');
  return { headers, body };
}
export async function notify({ url, format, secret, message, waits = [2000, 10_000] }) {
  const id = randomUUID();
  for (let i = 0; ; i++) {
    let problem, final = false;
    try {
      const r = await fetchLimited(url, { method: 'POST', ...notification(format, message, { secret, id }), timeout: 10_000, max: 64 * 1024 });
      if (r.ok) return;
      problem = `The notification service answered ${r.status}`; final = r.status >= 400 && r.status < 500 && r.status !== 429;
    } catch (e) { problem = 'Notification: ' + why(e); }
    if (final || i >= waits.length) throw new Error(problem);
    await new Promise(r => setTimeout(r, waits[i]));
  }
}
