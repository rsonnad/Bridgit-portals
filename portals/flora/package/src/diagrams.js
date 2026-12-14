// Scientific-style botanical plates: labeled line drawings of each plant's
// leaf / growth habit, drawn as SVG (no external assets).
var Diagrams = (function () {
  'use strict';
  var INK = '#2f3b2c', FILL = '#dfe9cf', FILL2 = '#c8d9b0', ACC = '#b4473a', PAPER = '#fbf8ef';
  function f(n) { return Math.round(n * 10) / 10; }
  function path(d, fill, w, extra) { return '<path d="' + d + '" fill="' + (fill || 'none') + '" stroke="' + INK + '" stroke-width="' + (w || 1.2) + '" stroke-linejoin="round" stroke-linecap="round"' + (extra || '') + '/>'; }
  function line(x1, y1, x2, y2, w, dash) { return '<line x1="' + f(x1) + '" y1="' + f(y1) + '" x2="' + f(x2) + '" y2="' + f(y2) + '" stroke="' + INK + '" stroke-width="' + (w || 1) + '"' + (dash ? ' stroke-dasharray="' + dash + '"' : '') + ' stroke-linecap="round"/>'; }
  function circle(x, y, r, fill) { return '<circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + r + '" fill="' + (fill || 'none') + '" stroke="' + INK + '" stroke-width="1"/>'; }
  // leader line from a point on the drawing to a label at the margin
  function label(px, py, lx, ly, text) {
    var anchor = lx < px ? 'end' : 'start', tx = lx + (lx < px ? -4 : 4);
    return circle(px, py, 1.8, INK) + line(px, py, lx, ly, 0.6) +
      '<text x="' + f(tx) + '" y="' + f(ly + 3.5) + '" text-anchor="' + anchor + '" font-family="Georgia,serif" font-style="italic" font-size="12.5" fill="' + INK + '">' + text + '</text>';
  }
  // a simple ovate/cordate leaf with midrib, pointing along angle a (deg) from base (x,y)
  function leaf(x, y, len, wid, a, opts) {
    opts = opts || {};
    var r = a * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    function P(u, v) { return f(x + u * c - v * s) + ',' + f(y + u * s + v * c); }
    var cord = opts.cordate ? -len * 0.12 : 0;
    var d = 'M' + P(0, 0) + ' C' + P(len * 0.05 + cord, -wid * 0.9) + ' ' + P(len * 0.65, -wid * 0.75) + ' ' + P(len, 0) +
      ' C' + P(len * 0.65, wid * 0.75) + ' ' + P(len * 0.05 + cord, wid * 0.9) + ' ' + P(0, 0) + 'Z';
    var out = path(d, opts.fill || FILL, 1.1);
    out += line(x, y, x + len * 0.95 * c, y + len * 0.95 * s, 0.7);
    if (opts.veins !== false) for (var i = 1; i <= (opts.n || 4); i++) {
      var u = len * i / ((opts.n || 4) + 1), v = wid * 0.55 * (1 - Math.pow(u / len, 2) * 0.6);
      out += '<path d="M' + P(u, 0) + ' Q' + P(u + len * 0.08, -v * 0.6) + ' ' + P(u + len * 0.14, -v) + ' M' + P(u, 0) + ' Q' + P(u + len * 0.08, v * 0.6) + ' ' + P(u + len * 0.14, v) + '" fill="none" stroke="' + INK + '" stroke-width="0.5"/>';
    }
    return out;
  }
  function holes(x, y, len, a, n) { // monstera fenestrations along the leaf
    var r = a * Math.PI / 180, out = '';
    for (var i = 1; i <= n; i++) {
      var u = len * (0.25 + i * 0.12), side = i % 2 ? 1 : -1, v = 14 + (i % 3) * 3;
      var cx = x + u * Math.cos(r) - side * v * Math.sin(r), cy = y + u * Math.sin(r) + side * v * Math.cos(r);
      out += '<ellipse cx="' + f(cx) + '" cy="' + f(cy) + '" rx="9" ry="4" transform="rotate(' + (a + side * 40) + ' ' + f(cx) + ' ' + f(cy) + ')" fill="' + PAPER + '" stroke="' + INK + '" stroke-width="0.8"/>';
    }
    return out;
  }
  function pot(x, y, w, h) {
    return path('M' + (x - w / 2) + ',' + y + ' L' + (x + w / 2) + ',' + y + ' L' + (x + w * 0.4) + ',' + (y + h) + ' L' + (x - w * 0.4) + ',' + (y + h) + 'Z', '#e9dcc6', 1) +
      line(x - w / 2 - 3, y, x + w / 2 + 3, y, 2.2);
  }
  function scale(x, y, cm) {
    return line(x, y, x + 40, y, 1.4) + line(x, y - 3, x, y + 3, 1) + line(x + 40, y - 3, x + 40, y + 3, 1) +
      '<text x="' + (x + 20) + '" y="' + (y + 13) + '" text-anchor="middle" font-family="Georgia,serif" font-size="9" fill="' + INK + '">' + cm + '</text>';
  }

  var D = {
    vine: function () {
      var o = path('M70,40 C110,70 90,120 140,140 C190,160 170,215 230,235 C260,245 280,260 300,262', 'none', 1.6);
      var pts = [[95, 72, 30], [120, 132, 160], [165, 168, 20], [190, 214, 170], [240, 238, 30]];
      pts.forEach(function (p, i) { o += leaf(p[0], p[1], 46 - i * 2, 20, p[2], { cordate: true, fill: i % 2 ? FILL : FILL2 }); });
      o += path('M140,140 q-6,12 -16,16 M140,140 q2,13 -4,20', 'none', 0.8); // aerial roots
      o += label(118, 70, 40, 100, 'cordate leaf') + label(131, 152, 40, 175, 'aerial roots') + label(170, 160, 300, 140, 'node') +
        label(214, 170, 300, 190, 'variegation') + label(262, 250, 300, 230, 'trailing stem');
      return o + scale(30, 270, '5 cm');
    },
    money_tree: function () {
      var o = '';
      for (var k = 0; k < 3; k++) o += path('M' + (175 + k * 4) + ',250 C' + (165 + k * 12) + ',215 ' + (190 - k * 10) + ',185 ' + (176 + k * 5) + ',150 C' + (166 + k * 10) + ',125 ' + (186 - k * 8) + ',110 ' + (178 + k * 3) + ',95', 'none', 3 - k * 0.4);
      o += pot(180, 250, 70, 34);
      [[180, 95, -90], [150, 110, -140], [210, 108, -40]].forEach(function (c) {
        for (var i = 0; i < 5; i++) o += leaf(c[0], c[1], 44, 10, c[2] - 60 + i * 30, { n: 3, fill: i % 2 ? FILL : FILL2 });
      });
      o += label(180, 200, 70, 200, 'braided trunk') + label(205, 70, 300, 50, 'leaflet (×5)') + label(181, 96, 300, 95, 'petiole junction') + label(150, 258, 70, 262, 'swollen caudex');
      return o + scale(30, 284, '10 cm');
    },
    spider: function () {
      var o = '';
      for (var i = 0; i < 11; i++) {
        var a = -170 + i * 16;
        var r = a * Math.PI / 180, x2 = 150 + 80 * Math.cos(r), y2 = 150 + 70 * Math.sin(r);
        o += path('M150,150 Q' + f(150 + 40 * Math.cos(r) + 8 * (i % 2 ? 1 : -1)) + ',' + f(150 + 40 * Math.sin(r) - 6) + ' ' + f(x2) + ',' + f(y2) + ' q6,8 -2,12', 'none', 1.1);
      }
      o += pot(150, 152, 60, 30);
      o += path('M175,160 C230,170 250,200 270,230', 'none', 1);
      for (var j = 0; j < 6; j++) { var aa = -150 + j * 25, rr = aa * Math.PI / 180; o += path('M270,230 Q' + f(270 + 14 * Math.cos(rr)) + ',' + f(230 + 14 * Math.sin(rr) - 4) + ' ' + f(270 + 24 * Math.cos(rr)) + ',' + f(230 + 24 * Math.sin(rr)), 'none', 0.9); }
      o += path('M266,232 l-3,10 M270,233 l0,11 M274,232 l3,9', 'none', 0.7);
      o += label(95, 105, 40, 70, 'curled linear leaf') + label(230, 175, 300, 165, 'stolon (runner)') + label(270, 228, 300, 210, 'plantlet') + label(270, 240, 300, 262, 'adventitious roots') + label(150, 170, 60, 200, 'fleshy roots in pot');
      return o + scale(30, 280, '5 cm');
    },
    bromeliad: function () {
      var o = '';
      for (var i = 0; i < 9; i++) { var a = -165 + i * 18.5; o += leaf(170, 200, 95 - Math.abs(i - 4) * 6, 11, a, { veins: false, fill: i % 2 ? FILL : FILL2 }); }
      for (var k = 0; k < 7; k++) { var b = -150 + k * 20; o += leaf(170, 150, 34, 8, b, { veins: false, fill: '#e8a99f' }); }
      o += line(170, 200, 170, 150, 2) + '<ellipse cx="170" cy="196" rx="16" ry="5" fill="#cfe3ef" stroke="' + INK + '" stroke-width="0.8"/>';
      o += pot(170, 205, 70, 34);
      o += label(170, 130, 300, 60, 'coloured bracts') + label(176, 148, 300, 110, 'true flowers (small)') + label(184, 196, 300, 196, 'central tank (water cup)') + label(95, 170, 40, 150, 'strap leaf');
      return o + scale(30, 272, '5 cm');
    },
    cactus_segments: function () {
      var o = '';
      function seg(x, y, a) {
        var r = a * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), L = 30, W = 11;
        function P(u, v) { return f(x + u * c - v * s) + ',' + f(y + u * s + v * c); }
        o += path('M' + P(0, 0) + ' L' + P(4, -W) + ' L' + P(12, -W + 2) + ' L' + P(18, -W - 3) + ' L' + P(L, -W + 1) + ' L' + P(L + 2, 0) + ' L' + P(L, W - 1) + ' L' + P(18, W + 3) + ' L' + P(12, W - 2) + ' L' + P(4, W) + 'Z', FILL, 1);
        o += line(x, y, x + L * c, y + L * s, 0.5);
        return [x + (L + 2) * c, y + (L + 2) * s];
      }
      [[-120, -100, -80], [-60, -45, -30], [-150, -165]].forEach(function (chain, ci) {
        var p = [170, 230];
        chain.forEach(function (a) { p = seg(p[0], p[1], a); });
        if (ci === 1) { o += path('M' + f(p[0]) + ',' + f(p[1]) + ' c8,-4 18,-10 22,-24 c-6,6 -12,6 -16,2 c2,8 -2,14 -6,22Z', '#f2b6c8', 1); o += line(p[0] + 18, p[1] - 18, p[0] + 26, p[1] - 30, 0.7); }
      });
      o += pot(170, 232, 70, 30);
      o += label(150, 172, 40, 140, 'cladode (flat stem segment)') + label(176, 205, 40, 205, 'joint') + label(258, 135, 300, 110, 'tubular flower') + label(215, 160, 300, 170, 'notched margin');
      return o + scale(30, 280, '5 cm');
    },
    calathea: function () {
      var o = leaf(80, 200, 190, 55, -28, { n: 7 });
      o += path('M80,200 L60,260', 'none', 1.6);
      o += '<path d="M120,178 l14,-26 M150,160 l14,-24 M182,143 l12,-20 M210,128 l8,-16" stroke="' + INK + '" stroke-width="4" opacity=".25"/>';
      o += '<g transform="translate(282 230)">' + path('M0,0 L-20,-40 M0,0 L20,-40', 'none', 1.2) + leaf(-20, -40, 30, 8, -100, { veins: false }) + leaf(20, -40, 30, 8, -80, { veins: false }) + '</g>';
      o += label(76, 207, 40, 230, 'pulvinus (leaf hinge)') + label(160, 150, 120, 60, 'feathered pattern') + label(240, 120, 300, 70, 'acuminate tip') + label(262, 175, 300, 150, 'night position (folded)');
      return o + scale(30, 280, '5 cm');
    },
    palm: function () {
      var o = path('M180,280 C178,220 172,170 160,120', 'none', 2.4);
      o += path('M160,120 C140,90 100,70 50,70', 'none', 1.4);
      for (var i = 1; i < 12; i++) { var t = i / 12, x = 160 - 110 * t, y = 120 - 50 * t + 10 * t * t; o += leaf(x, y, 34 - i, 3, -110 + i * 2, { veins: false }) + leaf(x, y, 34 - i, 3, 60 + i * 4, { veins: false }); }
      o += path('M168,200 C200,170 250,150 300,150', 'none', 1.2);
      for (var j = 1; j < 9; j++) { var tt = j / 9, xx = 168 + 132 * tt, yy = 200 - 50 * tt; o += leaf(xx, yy, 26, 4, -70, { veins: false, fill: j === 8 ? '#e8d48a' : FILL }) + leaf(xx, yy, 26, 4, 70, { veins: false, fill: j === 8 ? '#e8d48a' : FILL }); }
      o += label(158, 118, 230, 60, 'growing tip (single)') + label(110, 92, 40, 110, 'pinnate frond') + label(290, 152, 300, 190, 'yellowing old frond') + label(178, 250, 100, 250, 'ringed stem, no branches');
      return o + scale(30, 284, '10 cm');
    },
    araucaria: function () {
      var o = line(170, 40, 170, 250, 2.2);
      for (var t = 0; t < 5; t++) {
        var y = 70 + t * 38, w = 30 + t * 22;
        [-1, 1].forEach(function (s) {
          o += path('M170,' + y + ' Q' + (170 + s * w * 0.6) + ',' + (y - 8) + ' ' + (170 + s * w) + ',' + (y + 6), 'none', 1.2);
          for (var k = 1; k < 7; k++) { var x = 170 + s * w * k / 7, yy = y - 4 + 10 * Math.pow(k / 7, 2); o += line(x, yy, x + s * 4, yy - 6, 0.6) + line(x, yy, x + s * 4, yy + 5, 0.6); }
        });
      }
      o += pot(170, 250, 60, 28);
      o += '<circle cx="120" cy="190" r="5" fill="' + ACC + '" opacity=".7"/>';
      o += label(170, 42, 300, 42, 'leader (top shoot)') + label(212, 112, 300, 100, 'tier / whorl (≈1 a year)') + label(110, 145, 40, 140, 'awl-shaped needles') + label(120, 190, 40, 200, 'holiday ornament');
      return o + scale(30, 284, '10 cm');
    },
    monstera: function () {
      var o = leaf(60, 210, 220, 85, -24, { cordate: true, n: 6 });
            o += holes(60, 210, 220, -24, 6);
      o += path('M60,210 C50,240 40,260 36,285', 'none', 2);
      o += path('M48,245 q-14,10 -18,30', 'none', 0.9);
      o += label(150, 150, 120, 50, 'fenestration (hole)') + label(230, 165, 300, 210, 'leathery blade') + label(47, 230, 20, 205, 'petiole') + label(38, 262, 100, 278, 'aerial root');
      return o + scale(250, 280, '10 cm');
    },
    ficus: function () {
      var o = path('M170,285 L170,60', 'none', 2.2);
      [[170, 230, -150], [170, 190, -30], [170, 150, -155], [170, 112, -25]].forEach(function (p, i) { o += leaf(p[0], p[1], 90 - i * 8, 30, p[2], { n: 8, fill: i % 2 ? FILL : FILL2 }); });
      o += path('M170,60 C164,46 166,34 172,22 C176,34 178,46 170,60Z', '#d8796b', 1);
      o += label(172, 30, 300, 30, 'stipule sheath (red)') + label(230, 160, 300, 140, 'glossy leathery leaf') + label(135, 207, 40, 190, 'pinnate venation') + label(170, 250, 300, 260, 'latex-bearing stem');
      return o + scale(30, 284, '10 cm');
    },
    rosette: function () {
      var o = '';
      for (var ring = 3; ring >= 1; ring--) for (var i = 0; i < 8 + ring * 3; i++) {
        var a = i * (360 / (8 + ring * 3)) + ring * 13;
        o += leaf(170, 150, ring * 28, 12 + ring * 2, a, { veins: false, fill: ring === 3 ? FILL2 : FILL });
      }
      o += circle(170, 150, 6, '#eef4e6');
      o += '<path d="M170,150 m0,-40 a40,40 0 0,1 38,28 a28,28 0 0,1 -20,30" fill="none" stroke="' + ACC + '" stroke-width="0.8" stroke-dasharray="3 3"/>';
      o += '<g transform="translate(278 236)">' + leaf(0, 0, 22, 8, -150, { veins: false }) + path('M-2,2 q-2,6 -6,8 M1,2 q2,6 0,9', 'none', 0.6) + circle(-14, -8, 3, FILL) + '</g>';
      o += label(170, 150, 40, 60, 'apical meristem') + label(205, 122, 300, 70, 'Fibonacci spiral') + label(230, 175, 300, 150, 'farina (powdery bloom)') + label(272, 238, 300, 270, 'leaf cutting rooting');
      return o + scale(30, 280, '2 cm');
    },
    pencil: function () {
      var o = '';
      function br(x, y, a, len, d) {
        var r = a * Math.PI / 180, x2 = x + len * Math.cos(r), y2 = y + len * Math.sin(r);
        o += line(x, y, x2, y2, Math.max(1, 3.2 - d * 0.7));
        if (d < 4) { br(x2, y2, a - 24, len * 0.74, d + 1); br(x2, y2, a + 22, len * 0.7, d + 1); }
      }
      br(170, 250, -90, 60, 0);
      o += pot(170, 250, 70, 30);
      o += circle(196, 120, 3.2, '#fff') + path('M196,123 q1,6 -1,10', 'none', 0.8);
      o += label(170, 220, 60, 225, 'succulent stem (no leaves)') + label(197, 128, 300, 140, 'milky latex — irritant') + label(140, 120, 40, 100, 'dichotomous branching') + label(225, 70, 300, 60, 'photosynthetic tip');
      return o + scale(30, 284, '10 cm');
    }
  };
  function plate(kind, title) {
    var body = (D[kind] || D.vine)();
    return '<svg class="plate" viewBox="-140 0 640 300" role="img" aria-label="Botanical diagram: ' + (title || kind) + '" xmlns="http://www.w3.org/2000/svg">' +
      '<rect x="-139" y="1" width="638" height="298" rx="6" fill="' + PAPER + '" stroke="#d9d0b8"/>' + body +
      '<text x="492" y="292" text-anchor="end" font-family="Georgia,serif" font-size="9.5" fill="#6b6650">' + (title || '') + '</text></svg>';
  }
  return { plate: plate, kinds: Object.keys(D) };
})();
if (typeof module !== 'undefined') module.exports = Diagrams;
