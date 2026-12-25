// Settings: one check for the screen and the agent, and one answer to "what applies and where did it come from".
// Order: the saved settings row, then the values approved at install, then the package default.
var Settings = (function () {
  'use strict';
  function problem(s, v) {
    if (s.type === 'boolean') return typeof v === 'boolean' ? null : s.label + ' must be on or off (true or false).';
    if (s.type === 'integer') return Number.isInteger(v) && v >= s.min && v <= s.max ? null : s.label + ' must be a whole number from ' + s.min + ' to ' + s.max + '.';
    return s.options.indexOf(v) >= 0 ? null : s.label + ' must be one of ' + s.options.join(', ') + '.';
  }
  function resolve(list, installed, row) {
    return list.map(function (s) {
      var out = { key: s.key, value: s.default, source: 'default' }, i = installed && installed[s.key], r = row && row[s.key];
      if (i !== undefined && i !== null && i !== s.default && !problem(s, i)) { out.value = i; out.source = 'install'; }
      out.inherited = out.value;
      if (r !== undefined && r !== null) {
        var bad = problem(s, r);
        if (bad) out.problem = 'Saved value ' + JSON.stringify(r) + ' is ignored. ' + bad;
        else { out.value = r; out.source = 'saved'; }
      }
      return out;
    });
  }
  function values(resolved) { var o = {}; resolved.forEach(function (r) { o[r.key] = r.value; }); return o; }
  // All or nothing: one bad change refuses the whole set. null returns a setting to its installed value.
  function check(list, changes) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) throw new Error('Send at least one setting to change.');
    Object.keys(changes).forEach(function (k) {
      var s = list.filter(function (x) { return x.key === k; })[0];
      if (!s) throw new Error('There is no setting ' + k + '. Settings: ' + list.map(function (x) { return x.key; }).join(', ') + '.');
      var bad = changes[k] === null ? null : problem(s, changes[k]);
      if (bad) throw new Error(bad);
    });
    return changes;
  }
  function on(item, config) { return !item.when || item.when.some(function (k) { return config[k]; }); }
  return { problem: problem, resolve: resolve, values: values, check: check, on: on };
})();
if (typeof module !== 'undefined') module.exports = Settings;
