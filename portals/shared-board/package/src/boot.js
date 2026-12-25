// The board page. It is served by bridgit.cc, which adds the signed-in session to /v1/records on the same address.
// A page host may set BOARD = {base, instance, scope} before this script.
var Host = RecordsHost.create({
  base: (window.BOARD || {}).base || '', instance: (window.BOARD || {}).instance || 'default', scope: (window.BOARD || {}).scope || null, tables: PAGE.tables, node: 'web',
  store: { get: function (k) { return localStorage.getItem(k); }, set: function (k, v) { localStorage.setItem(k, v); } },
  // two tabs share one origin: only one of them sends at a time
  lock: navigator.locks ? function (k, fn) { return navigator.locks.request(k, fn); } : null
}, Board.uuid);
