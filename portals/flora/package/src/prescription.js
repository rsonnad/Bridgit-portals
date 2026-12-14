// Prescription for Care — composed for one plant from its base care (species),
// where it lives (space + one-time light note) and what the latest look at its
// photo found. Deterministic: the same inputs give the same prescription.
var Rx = (function () {
  'use strict';
  var FINDINGS = {
    yellowing: 'Yellowing leaves seen: check the soil before watering — water only once the top inch is dry.',
    drooping: 'Drooping seen: feel the soil now; if dry, water deeply and let it drain.',
    brown_tips: 'Brown tips seen: raise humidity and switch to filtered or rain water.',
    leaf_drop: 'Leaf drop seen: keep it where it is, away from drafts and heaters.',
    pests: 'Possible pests seen: check leaf undersides and stems; wipe or isolate it.',
    spots: 'Leaf spots seen: water the soil, not the leaves, and remove badly spotted leaves.',
    leggy: 'Stretching toward the light: move it closer to a window.',
    dry_soil: 'Soil looks dry: water today.',
    wet_soil: 'Soil looks wet: hold off watering and empty the saucer.'
  };
  var LABEL_TO_FINDING = [
    [/yellow/i, 'yellowing'], [/droop|wilt|limp/i, 'drooping'], [/brown (leaf )?tip|crisp|burn/i, 'brown_tips'],
    [/fallen|leaf drop|dropped/i, 'leaf_drop'], [/mite|mealy|scale|thrip|aphid|pest|web/i, 'pests'],
    [/spot|blotch|mold|mould/i, 'spots'], [/leggy|stretch|etiolat/i, 'leggy'], [/dry soil|soil.*dry|cracked/i, 'dry_soil'],
    [/wet soil|soggy|standing water/i, 'wet_soil']
  ];
  function findingsFromLabels(labels) {
    var out = [];
    (labels || []).forEach(function (l) {
      LABEL_TO_FINDING.forEach(function (m) { if (m[0].test(l) && out.indexOf(m[1]) < 0) out.push(m[1]); });
    });
    return out;
  }
  // Base care for an identified plant that is not one of the seed plants.
  var GENERAL = 'Bright indirect light. Water when the top inch of soil is dry, then let it drain; empty the saucer.';
  function lc(s) { return s.charAt(0).toLowerCase() + s.slice(1); }
  function lightLine(note) {
    if (!note) return '';
    var n = note.toLowerCase();
    if (/direct sun|windowsill|south|west/.test(n)) return 'Here (' + lc(note) + '): watch for scorched leaves in strong afternoon sun.';
    if (/north|far from|dark|corner|hall/.test(n)) return 'Here (' + lc(note) + '): light is low — rotate weekly and water less often.';
    if (/window|bright/.test(n)) return 'Here (' + lc(note) + '): good light — rotate a quarter turn weekly so it grows evenly.';
    return 'Here: ' + lc(note) + '.';
  }
  function compose(plant, spaceName, findings) {
    var base = (plant.seed && plant.seed.prescription) || plant.base_prescription || '';
    if (!base && !plant.identified) return 'Waiting for identification from the photo.';
    if (!base) base = GENERAL;
    var parts = [base];
    var ll = lightLine(plant.light_note);
    if (ll) parts.push(ll);
    else if (spaceName) parts.push('Here: ' + spaceName + ' — add a light note (window distance and direction) to tune this.');
    (findings || []).forEach(function (f) { if (FINDINGS[f]) parts.push(FINDINGS[f]); });
    return parts.filter(Boolean).join(' ');
  }
  return { compose: compose, findingsFromLabels: findingsFromLabels, FINDINGS: FINDINGS };
})();
if (typeof module !== 'undefined') module.exports = Rx;
