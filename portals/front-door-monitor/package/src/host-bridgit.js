// Host adapter: the Bridgit card. A card has no network of its own; it reaches the monitor through a connection the
// owner approved on the phone: POST /v1/connections/send with wait_reply. The phone allows 60 sends an hour to a
// connection and replies up to 16 KiB, so the card refreshes slowly and asks for small pictures.
const Host = (() => {
  const RECIPE = /*RECIPE*/{}/*END RECIPE*/;
  const phone = window.Bridgit || window.Bridget;
  async function call(op, args) {
    if (!phone || typeof phone.act !== 'function') throw new Error('Open this card in Bridgit.');
    const r = await phone.act({ method: 'POST', path: '/v1/connections/send', body: { to: RECIPE.connection, wait_reply: true, data: { op, ...(args ? { args: JSON.stringify(args) } : {}) } } });
    if (!r?.ok) {
      const code = r?.body?.error || r?.error;
      throw Object.assign(new Error(code === 'rate_limited' ? 'The phone allows 60 requests an hour to the monitor. Try again in a few minutes.' : code === 'not_found' ? 'The connection to the monitor isn’t set up on this phone.' : r?.body?.message || 'The monitor didn’t answer. Check that the phone is on the house network or VPN.'), { code });
    }
    const a = r.body?.reply;
    if (!a) throw new Error('The connection answered, but not as a Front Door Monitor. Check its address.');
    if (!a.ok) throw Object.assign(new Error(a.message || 'The monitor refused that.'), { code: a.error, field: a.field });
    return a.result;
  }
  return {
    kind: 'bridgit', live: false, thumbnails: false, secrets: false, refresh: 150000, page: 20,
    ready: () => true, call,
    async picture(op, id) { const r = await call(op, { id }); return { src: 'data:image/jpeg;base64,' + r.jpeg_base64, at: r.at }; },
    done() {}
  };
})();
