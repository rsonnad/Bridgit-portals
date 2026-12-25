// Small HTTP client: a time limit, a size limit, no redirects, and reasons that never repeat an address.
export async function fetchLimited(url, { timeout = 12_000, max = 1024 * 1024, ...init } = {}) {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout) });
  const chunks = []; let size = 0;
  for await (const c of res.body ?? []) { size += c.length; if (size > max) throw new Error('The answer is too big'); chunks.push(c); }
  return { ok: res.ok, status: res.status, body: Buffer.concat(chunks) };
}
export const why = e => {
  const code = e?.cause?.code ?? e?.code;
  return e?.name === 'TimeoutError' ? 'no answer in time' : code === 'ECONNREFUSED' ? 'connection refused' : ['EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN'].includes(code) ? 'not reachable' : ['ENOTFOUND', 'EAI_AGAIN'].includes(code) ? 'name not found' : e?.cause ? 'connection failed' : e?.message || 'failed';
};
