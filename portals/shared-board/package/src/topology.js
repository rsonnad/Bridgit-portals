// Draws topology.json: the devices and services the board works on, what runs on each and how they connect. It is also
// in the package as ui.topology. "ready" says what works with today's released clients.
var Topology = (function (MAP) {
  'use strict';
  var NODES = MAP.nodes || [], LINKS = MAP.links || [];
  // Devices never talk to each other: every path goes through the shared copy.
  var BOX = { web: [10, 10], android: [10, 130], agent: [10, 250], cloud: [230, 130], other: [230, 10] };
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
  function svg(hereId) {
    var W = 130, H = 50, out = '<svg viewBox="0 0 370 310" role="img" aria-label="' + LINKS.map(function (l) { return name(l.from) + ' to ' + name(l.to); }).join('; ') + '">';
    LINKS.forEach(function (l) {
      var a = BOX[l.from], b = BOX[l.to], x1 = a[0] + W / 2, y1 = a[1] + H / 2, x2 = b[0] + W / 2, y2 = b[1] + H / 2;
      out += '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="currentColor" stroke-width="1.5"' + (l.from === 'other' ? ' stroke-dasharray="4 4"' : '') + '/>';
    });
    NODES.forEach(function (n) {
      var p = BOX[n.id], label = { web: 'Browser', android: 'Android app', cloud: 'Shared copy', agent: 'Managing agent', other: 'Other devices' }[n.id], here = n.id === hereId;
      out += '<rect x="' + p[0] + '" y="' + p[1] + '" width="' + W + '" height="' + H + '" rx="10" fill="' + (here ? '#dfe9ff' : '#ffffff') + '" stroke="currentColor" stroke-width="' + (here ? 2.5 : 1.2) + '"/>' +
        '<text x="' + (p[0] + W / 2) + '" y="' + (p[1] + (here ? 22 : 30)) + '" text-anchor="middle" font-size="14" fill="#1d1d1f">' + esc(label) + '</text>' +
        (here ? '<text x="' + (p[0] + W / 2) + '" y="' + (p[1] + 39) + '" text-anchor="middle" font-size="12" fill="#1d1d1f">You are here</text>' : '');
    });
    return out + '</svg>';
  }
  function name(id) { return NODES.filter(function (n) { return n.id === id; })[0].kind; }
  return { NODES: NODES, LINKS: LINKS, svg: svg, name: name };
})(typeof PAGE !== 'undefined' ? PAGE.topology || {} : require('./topology.json'));
if (typeof module !== 'undefined') module.exports = Topology;
