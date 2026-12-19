// Care plan for one plant, in two separate parts:
//   General notes — how this plant/species is cared for (light, watering cadence, soil,
//     humidity, feeding, pruning, threats). Not tied to any photo; changes only on a
//     manual edit or a change of identification.
//   Ongoing care — what to do NOW, from the latest photo look (findings) and where the
//     plant stands (space + one-time light note). Reassessed on every new photo.
// Deterministic: the same inputs give the same text.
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
  function lc(s) { return s.charAt(0).toLowerCase() + s.slice(1); }
  function lightLine(note) {
    if (!note) return '';
    var n = note.toLowerCase();
    if (/direct sun|windowsill|south|west/.test(n)) return 'Here (' + lc(note) + '): watch for scorched leaves in strong afternoon sun.';
    if (/north|far from|dark|corner|hall/.test(n)) return 'Here (' + lc(note) + '): light is low — rotate weekly and water less often.';
    if (/window|bright/.test(n)) return 'Here (' + lc(note) + '): good light — rotate a quarter turn weekly so it grows evenly.';
    return 'Here: ' + lc(note) + '.';
  }
  var WAITING = 'Waiting for identification from the photo.';
  function general(plant) {
    var g = plant.general_notes || (plant.seed && plant.seed.general_notes) || plant.base_general || '';
    if (!g && !plant.identified) return WAITING;
    return g || 'No general notes yet.';
  }
  // findings: from the latest photo look; checked: whether any photo look has happened.
  function ongoing(plant, spaceName, findings, checked) {
    var parts = [];
    if (checked) {
      (findings || []).forEach(function (f) { if (FINDINGS[f]) parts.push(FINDINGS[f]); });
      if (!parts.length) parts.push('Latest photo: nothing wrong seen — no action needed now beyond the general routine.');
    } else if (plant.seed && plant.seed.ongoing_care) {
      parts.push(plant.seed.ongoing_care);
    } else {
      parts.push(plant.identified ? 'Waiting for the first photo look.' : WAITING);
    }
    var ll = lightLine(plant.light_note);
    if (ll) parts.push(ll);
    else if (spaceName) parts.push('Here: ' + spaceName + ' — add a light note (window distance and direction) to tune this.');
    return parts.filter(Boolean).join(' ');
  }
  return { general: general, ongoing: ongoing, findingsFromLabels: findingsFromLabels, FINDINGS: FINDINGS };
})();
if (typeof module !== 'undefined') module.exports = Rx;
