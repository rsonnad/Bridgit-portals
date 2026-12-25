/** A step that couldn't finish. again: trying later may work. unsure: it may have happened (and been charged) anyway. stop: a normal ending, not a failure. */
export class Fault extends Error {
  constructor(code, message, { again = false, unsure = false, stop = false } = {}) { super(message); Object.assign(this, { code, again, unsure, stop }); }
}
/** Reads at most [max] bytes of a reply. */
export async function bytesOf(res, max) {
  const out = []; let n = 0;
  for await (const c of res.body ?? []) { n += c.length; if (n > max) { throw new Fault('reply_too_big', 'The reply was too big.'); } out.push(c); }
  return Buffer.concat(out);
}
