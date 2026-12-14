// Botanical plates for Learn More: one labeled growth-habit diagram per kind,
// drawn as inline SVG in the style of a field-guide plate (ink lines, pale
// fills, leader lines to labels). Pure string building; no DOM.
var Diagrams = (function () {
  'use strict';
  var W = 360, H = 320;
  var INK = '#2b3a2e', LEAF = '#dfead2', LEAF2 = '#c6d9b4', SOIL = '#e9dfcf', POT = '#efe6da', ACC = '#e7b7c8';

  function f(n) { return Math.round(n * 10) / 10; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  // A pointed leaf from (x,y) along angle a (degrees), length l, width w.
  function leaf(x, y, a, l, w, fill) {
    var r = a * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    function p(u, v) { return f(x + u * c - v * s) + ' ' + f(y + u * s + v * c); }
    return '<path d="M' + p(0, 0) + ' Q' + p(l * 0.45, -w) + ' ' + p(l, 0) + ' Q' + p(l * 0.45, w) + ' ' + p(0, 0) + 'Z" fill="' + (fill || LEAF) + '" stroke="' + INK + '" stroke-width="1.2"/>' +
      '<path d="M' + p(0, 0) + ' L' + p(l * 0.92, 0) + '" stroke="' + INK + '" stroke-width=".6" fill="none"/>';
  }
  function heart(x, y, a, l, fill, holes) {
    var r = a * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    function p(u, v) { return f(x + u * c - v * s) + ' ' + f(y + u * s + v * c); }
    var out = '<path d="M' + p(0, 0) + ' C' + p(-l * 0.25, -l * 0.55) + ' ' + p(l * 0.6, -l * 0.7) + ' ' + p(l, 0) + ' C' + p(l * 0.6, l * 0.7) + ' ' + p(-l * 0.25, l * 0.55) + ' ' + p(0, 0) + 'Z" fill="' + (fill || LEAF) + '" stroke="' + INK + '" stroke-width="1.2"/>' +
      '<path d="M' + p(0, 0) + ' L' + p(l * 0.95, 0) + '" stroke="' + INK + '" stroke-width=".6"/>';
    if (holes) for (var i = 1; i <= holes; i++) {
      out += '<ellipse cx="' + f(x + (l * i / (holes + 1)) * c - (l * 0.22) * s) + '" cy="' + f(y + (l * i / (holes + 1)) * s + (l * 0.22) * c) + '" rx="' + f(l * 0.05) + '" ry="' + f(l * 0.09) + '" fill="#fff" stroke="' + INK + '" stroke-width=".8" transform="rotate(' + a + ' ' + f(x + (l * i / (holes + 1)) * c - (l * 0.22) * s) + ' ' + f(y + (l * i / (holes + 1)) * s + (l * 0.22) * c) + ')"/>';
      out += '<path d="M' + p(l * i / (holes + 1), -l * 0.52) + ' L' + p(l * i / (holes + 1) + l * 0.04, -l * 0.34) + '" stroke="' + INK + '" stroke-width="1.4"/>';
    }
    return out;
  }
  function stem(d, w) { return '<path d="' + d + '" stroke="' + INK + '" stroke-width="' + (w || 2) + '" fill="none" stroke-linecap="round"/>'; }
  function pot(cx, top, w, h) {
    return '<path d="M' + (cx - w / 2) + ' ' + top + ' L' + (cx + w / 2) + ' ' + top + ' L' + (cx + w * 0.38) + ' ' + (top + h) + ' L' + (cx - w * 0.38) + ' ' + (top + h) + 'Z" fill="' + POT + '" stroke="' + INK + '" stroke-width="1.2"/>' +
      '<rect x="' + (cx - w / 2 - 4) + '" y="' + (top - 8) + '" width="' + (w + 8) + '" height="10" rx="2" fill="' + POT + '" stroke="' + INK + '" stroke-width="1.2"/>' +
      '<path d="M' + (cx - w / 2 + 2) + ' ' + (top - 8) + ' Q' + cx + ' ' + (top - 16) + ' ' + (cx + w / 2 - 2) + ' ' + (top - 8) + '" fill="' + SOIL + '" stroke="' + INK + '" stroke-width=".8"/>';
  }
  // Leader line from a point on the plant to a label at the plate's edge.
  function label(px, py, text, side, ly) {
    var lx = side === 'l' ? 14 : W - 14, anchor = side === 'l' ? 'start' : 'end';
    var ex = side === 'l' ? lx + 4 + text.length * 5.6 : lx - 4 - text.length * 5.6;
    return '<path d="M' + px + ' ' + py + ' L' + f(ex + (side === 'l' ? 4 : -4)) + ' ' + ly + '" stroke="' + INK + '" stroke-width=".6" stroke-dasharray="2 2" fill="none"/>' +
      '<circle cx="' + px + '" cy="' + py + '" r="2" fill="' + INK + '"/>' +
      '<text x="' + lx + '" y="' + (ly + 4) + '" text-anchor="' + anchor + '" font-size="12" font-family="Georgia,serif" font-style="italic" fill="' + INK + '">' + esc(text) + '</text>';
  }

  var KINDS = {
    vine: function () {
      var o = pot(180, 230, 90, 60);
      o += stem('M170 222 C140 200 110 230 90 260 C70 290 60 300 50 312', 1.6) + stem('M190 222 C230 205 260 240 280 270 C295 292 300 305 306 314', 1.6) + stem('M180 222 C178 190 186 160 176 130', 1.6);
      o += heart(176, 132, -100, 34) + heart(176, 160, -40, 30) + heart(176, 176, -150, 30) + heart(150, 206, 200, 28) + heart(108, 236, 140, 28) + heart(78, 280, 160, 26) + heart(232, 214, -20, 28) + heart(266, 252, 40, 28) + heart(292, 290, 10, 24, LEAF2);
      o += '<path d="M120 236 l-3 10 M124 236 l1 10" stroke="#8a6b4a" stroke-width="1"/>';
      return o + label(200, 116, 'heart-shaped leaf', 'r', 40) + label(122, 240, 'aerial root at node', 'l', 300) + label(176, 176, 'node', 'l', 150) + label(285, 275, 'trailing vine', 'r', 240) + label(180, 260, 'pot', 'r', 300);
    },
    money_tree: function () {
      var o = pot(180, 250, 80, 56);
      o += stem('M172 244 C168 200 190 170 178 120', 4) + stem('M188 244 C192 200 168 170 182 120', 4) + stem('M180 244 C176 200 186 170 180 120', 3);
      [[180, 118, 0], [140, 140, -20], [222, 140, 20]].forEach(function (c) {
        o += stem('M180 120 L' + c[0] + ' ' + c[1], 1.4);
        for (var i = 0; i < 5; i++) o += leaf(c[0], c[1], -162 + i * 36 + c[2], 46, 11);
      });
      return o + label(180, 118, 'palmate leaf, 5 leaflets', 'r', 34) + label(180, 200, 'braided trunks', 'l', 200) + label(140, 140, 'petiole', 'l', 110) + label(176, 286, 'swollen caudex', 'r', 290);
    },
    spider: function () {
      var o = pot(180, 200, 100, 60);
      for (var i = 0; i < 13; i++) {
        var a = -170 + i * 13;
        var r = a * Math.PI / 180;
        o += '<path d="M180 194 q' + f(Math.cos(r) * 30) + ' ' + f(Math.sin(r) * 50 - 10) + ' ' + f(Math.cos(r) * 70) + ' ' + f(Math.sin(r) * 60 + 20) + ' t' + f(Math.cos(r) * 14) + ' 12" fill="none" stroke="' + INK + '" stroke-width="5" stroke-linecap="round"/>' +
          '<path d="M180 194 q' + f(Math.cos(r) * 30) + ' ' + f(Math.sin(r) * 50 - 10) + ' ' + f(Math.cos(r) * 70) + ' ' + f(Math.sin(r) * 60 + 20) + ' t' + f(Math.cos(r) * 14) + ' 12" fill="none" stroke="' + LEAF + '" stroke-width="3" stroke-linecap="round"/>';
      }
      o += stem('M230 200 C290 210 300 260 296 286', 1.2);
      for (var j = 0; j < 6; j++) o += leaf(296, 286, -150 + j * 22, 18, 3, LEAF2);
      o += '<path d="M292 290 l-4 10 M298 290 l2 10" stroke="#8a6b4a" stroke-width="1"/>';
      return o + label(120, 160, 'curled strap leaf', 'l', 40) + label(260, 214, 'stolon (runner)', 'r', 180) + label(296, 286, 'plantlet', 'r', 260) + label(292, 296, 'new roots', 'l', 300);
    },
    bromeliad: function () {
      var o = pot(180, 250, 90, 56);
      for (var i = 0; i < 9; i++) o += leaf(180, 242, -170 + i * 20, 110 - Math.abs(i - 4) * 8, 13);
      o += '<path d="M168 160 L180 92 L192 160 Z" fill="' + ACC + '" stroke="' + INK + '" stroke-width="1.2"/>';
      for (var k = 0; k < 5; k++) o += '<path d="M180 ' + (150 - k * 12) + ' l-14 6 M180 ' + (150 - k * 12) + ' l14 6" stroke="' + INK + '" stroke-width="1" fill="none"/>';
      o += '<circle cx="180" cy="104" r="3" fill="#fff6c4" stroke="' + INK + '"/>';
      return o + label(180, 120, 'colored bracts', 'r', 70) + label(180, 104, 'true flower', 'l', 60) + label(180, 220, 'central cup (tank)', 'l', 200) + label(110, 225, 'strap leaf in a rosette', 'l', 260) + label(205, 285, 'pup forms at base', 'r', 290);
    },
    cactus_segments: function () {
      var o = pot(180, 250, 90, 56);
      function chain(x, y, a, n) {
        var out = '';
        for (var i = 0; i < n; i++) {
          var r = a * Math.PI / 180, nx = x + Math.cos(r) * 26, ny = y + Math.sin(r) * 26;
          out += '<path d="M' + f(x) + ' ' + f(y) + ' L' + f(nx - 6 * Math.sin(r)) + ' ' + f(ny + 6 * Math.cos(r)) + ' l' + f(5 * Math.cos(r)) + ' ' + f(5 * Math.sin(r)) + ' L' + f(nx + 6 * Math.sin(r)) + ' ' + f(ny - 6 * Math.cos(r)) + ' Z" fill="' + LEAF + '" stroke="' + INK + '" stroke-width="1.1"/>';
          out += '<rect x="' + f(x - 13) + '" y="' + f(y - 5) + '" width="26" height="10" rx="5" fill="' + LEAF + '" stroke="' + INK + '" stroke-width="1.1" transform="rotate(' + (a + 90) + ' ' + f(x) + ' ' + f(y) + ')" opacity=".0"/>';
          x = nx; y = ny; a += (i % 2 ? 12 : -12);
        }
        return out + '<path d="M' + f(x) + ' ' + f(y) + ' l' + 0 + ' -18 l-8 -12 M' + f(x) + ' ' + f(y - 18) + ' l8 -12" stroke="' + INK + '" fill="' + ACC + '" stroke-width="1.2"/>';
      }
      o += chain(180, 240, -90, 4) + chain(180, 240, -130, 4) + chain(180, 240, -50, 4) + chain(180, 240, -165, 3) + chain(180, 240, -15, 3);
      return o + label(180, 165, 'flat stem segment (cladode)', 'r', 40) + label(118, 205, 'joint between segments', 'l', 150) + label(180, 128, 'hanging flower bud', 'l', 70) + label(240, 230, 'no true leaves', 'r', 220);
    },
    calathea: function () {
      var o = pot(180, 250, 90, 56);
      [[-130, 96], [-105, 110], [-80, 116], [-55, 104], [-35, 90], [-150, 80]].forEach(function (v) {
        var r = v[0] * Math.PI / 180, x = 180 + Math.cos(r) * v[1] * 0.55, y = 244 + Math.sin(r) * v[1] * 0.55;
        o += stem('M180 244 L' + f(x) + ' ' + f(y), 1.4) + leaf(x, y, v[0], v[1] * 0.6, 20);
        o += '<circle cx="' + f(x) + '" cy="' + f(y) + '" r="3" fill="#fff" stroke="' + INK + '"/>';
      });
      return o + label(160, 150, 'oval leaf, patterned', 'l', 50) + label(126, 158, 'pulvinus (hinge)', 'l', 200) + label(195, 200, 'long petiole', 'r', 220) + label(230, 120, 'leaves fold up at night', 'r', 60);
    },
    palm: function () {
      var o = pot(180, 260, 80, 50);
      [[-115, 150], [-95, 170], [-70, 160], [-50, 140]].forEach(function (v) {
        var r = v[0] * Math.PI / 180, ex = 180 + Math.cos(r) * v[1], ey = 254 + Math.sin(r) * v[1];
        var mx = 180 + Math.cos(r) * v[1] * 0.5, my = 254 + Math.sin(r) * v[1] * 0.5 - 10;
        o += stem('M180 254 Q' + f(mx) + ' ' + f(my) + ' ' + f(ex) + ' ' + f(ey), 1.6);
        for (var t = 0.25; t < 1; t += 0.11) {
          var px = (1 - t) * (1 - t) * 180 + 2 * (1 - t) * t * mx + t * t * ex, py = (1 - t) * (1 - t) * 254 + 2 * (1 - t) * t * my + t * t * ey;
          o += leaf(px, py, v[0] - 55, 30 * (1.1 - t * 0.5), 4) + leaf(px, py, v[0] + 55, 30 * (1.1 - t * 0.5), 4);
        }
      });
      o += stem('M176 256 L176 200 M184 256 L184 210', 3);
      return o + label(108, 140, 'pinnate frond', 'l', 50) + label(180, 230, 'single growing tip', 'r', 200) + label(150, 120, 'leaflet (pinna)', 'l', 110) + label(184, 230, 'cane-like stems', 'r', 250);
    },
    araucaria: function () {
      var o = pot(180, 260, 80, 50) + stem('M180 254 L180 50', 3);
      for (var i = 0; i < 5; i++) {
        var y = 230 - i * 40, w = 110 - i * 20;
        [-1, 1].forEach(function (s) {
          o += stem('M180 ' + y + ' Q' + (180 + s * w * 0.5) + ' ' + (y - 14) + ' ' + (180 + s * w) + ' ' + (y + 6), 1.6);
          for (var t = 0.2; t <= 1; t += 0.13) o += '<path d="M' + f(180 + s * w * t) + ' ' + f(y - 10 * Math.sin(Math.PI * t) + 6 * t) + ' l' + (s * 4) + ' -8 M' + f(180 + s * w * t) + ' ' + f(y - 10 * Math.sin(Math.PI * t) + 6 * t) + ' l' + (s * 4) + ' 8" stroke="' + INK + '" stroke-width=".9"/>';
        });
      }
      return o + label(180, 54, 'leader (top shoot)', 'r', 40) + label(270, 236, 'tier (whorl) of branches', 'r', 200) + label(120, 160, 'soft needle-like leaves', 'l', 120) + label(180, 240, 'straight trunk', 'l', 260);
    },
    monstera: function () {
      var o = pot(180, 260, 90, 50) + stem('M180 254 L176 80', 6).replace(INK, '#8a6b4a');
      o += stem('M178 200 C150 190 130 170 120 150', 1.6) + heart(120, 150, -150, 80, LEAF, 3);
      o += stem('M178 150 C210 140 230 120 240 100', 1.6) + heart(240, 100, -30, 80, LEAF, 3);
      o += stem('M178 236 C200 236 220 250 240 262', 1.6) + heart(240, 262, 20, 52, LEAF2, 0);
      o += '<path d="M172 214 C160 230 156 250 160 270 M176 170 C190 190 196 210 196 230" stroke="#8a6b4a" stroke-width="1.4" fill="none"/>';
      return o + label(90, 140, 'fenestration (hole)', 'l', 40) + label(255, 82, 'split leaf margin', 'r', 40) + label(176, 120, 'moss pole support', 'r', 160) + label(160, 260, 'aerial root', 'l', 270) + label(240, 262, 'young solid leaf', 'r', 300);
    },
    ficus: function () {
      var o = pot(180, 260, 80, 50) + stem('M180 254 L180 70', 3);
      [[220, -30], [200, 30], [180, -150], [160, 150], [140, -30], [120, 210], [100, -160]].forEach(function (v) {
        o += leaf(180, v[0], v[1], 62, 24);
      });
      o += '<path d="M176 76 L180 52 L184 76 Z" fill="#c9524a" stroke="' + INK + '" stroke-width="1"/>';
      return o + label(240, 200, 'thick glossy leaf', 'r', 230) + label(180, 54, 'red sheath (stipule)', 'r', 40) + label(180, 140, 'milky latex in stem', 'l', 60) + label(180, 220, 'alternate leaves', 'l', 260);
    },
    rosette: function () {
      var o = '<rect x="70" y="250" width="220" height="30" rx="6" fill="' + POT + '" stroke="' + INK + '" stroke-width="1.2"/>';
      [[130, 240, 34], [230, 238, 40], [180, 244, 26]].forEach(function (c) {
        for (var ring = 3; ring >= 1; ring--) for (var i = 0; i < 8; i++) {
          var a = i * 45 + ring * 22.5 - 90;
          o += leaf(c[0], c[1] - 6, a * 0.5 - 90, c[2] * ring / 3 + 6, c[2] * 0.18 + 2, ring === 1 ? LEAF2 : LEAF);
        }
      });
      o += leaf(270, 276, 160, 14, 4, LEAF2) + '<path d="M262 278 l-2 6" stroke="#8a6b4a"/>';
      return o + label(230, 200, 'fleshy leaf (water store)', 'r', 160) + label(130, 230, 'rosette in a spiral', 'l', 170) + label(180, 238, 'powdery farina', 'l', 220) + label(266, 278, 'leaf cutting rooting', 'r', 300);
    },
    pencil: function () {
      var o = pot(180, 260, 90, 50);
      function br(x, y, a, l, d) {
        if (d > 4 || l < 10) return '';
        var r = a * Math.PI / 180, nx = x + Math.cos(r) * l, ny = y + Math.sin(r) * l;
        return stem('M' + f(x) + ' ' + f(y) + ' L' + f(nx) + ' ' + f(ny), Math.max(2, 7 - d * 1.4)).replace(INK, '#5d8a4e') + br(nx, ny, a - 22, l * 0.72, d + 1) + br(nx, ny, a + 24, l * 0.7, d + 1);
      }
      o += br(180, 254, -90, 70, 0);
      return o + label(180, 184, 'pencil-thin green stems', 'r', 140) + label(150, 120, 'branches in pairs', 'l', 80) + label(185, 230, 'milky caustic sap', 'r', 250) + label(110, 70, 'tiny leaves drop early', 'l', 40);
    }
  };
  var kinds = Object.keys(KINDS);

  function plate(kind, title) {
    var draw = KINDS[kind] || KINDS.vine;
    return '<svg class="plate" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="' + esc((title || '') + ' diagram') + '">' +
      '<rect width="' + W + '" height="' + H + '" fill="#fbf8f0"/><rect x="4" y="4" width="' + (W - 8) + '" height="' + (H - 8) + '" fill="none" stroke="' + INK + '" stroke-width=".8"/>' +
      draw() +
      (title ? '<text x="' + (W / 2) + '" y="' + (H - 6) + '" text-anchor="middle" font-size="11" font-family="Georgia,serif" fill="' + INK + '">' + esc(title) + '</text>' : '') + '</svg>';
  }
  return { kinds: kinds, plate: plate };
})();
if (typeof module !== 'undefined') module.exports = Diagrams;
