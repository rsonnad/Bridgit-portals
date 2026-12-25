// Every setting of the board, once: the board page, the agent API and the package's ui.settings use this list.
// A setting belongs to the board, not to a device. Its value is the last "configure" change that set it (source
// "board"), else the default below (source "default").
var Settings = (function () {
  'use strict';
  var LIST = [
    { key: 'board_name', type: 'string', min: 1, max: 60, def: 'Shared Board', label: 'Board name', help: 'Shown at the top on every device.' },
    { key: 'sort', type: 'string', options: ['position', 'newest'], words: { position: 'The order you set', newest: 'Newest first' }, def: 'position', label: 'Note order' },
    { key: 'default_color', type: 'string', options: ['yellow', 'blue', 'green', 'pink'], words: { yellow: 'Yellow', blue: 'Blue', green: 'Green', pink: 'Pink' }, def: 'yellow', label: 'Colour of new notes' },
    { key: 'refresh_s', type: 'integer', min: 15, max: 3600, def: 30, label: 'Check for changes every (seconds)', help: '15 to 3600, while the board is open.' },
    { key: 'attachments', type: 'boolean', def: true, label: 'Allow video and audio' },
    { key: 'max_file_mb', type: 'integer', min: 1, max: 30, def: 30, label: 'Largest file (MB)', help: '1 to 30.' }
  ];
  var BY = {};
  LIST.forEach(function (s) { BY[s.key] = s; });
  // null when the value is allowed, else the reason in words
  function problem(key, v) {
    var s = BY[key];
    if (!s) return 'There is no setting called ' + key + '.';
    if (s.options) return s.options.indexOf(v) >= 0 ? null : s.label + ' must be one of ' + s.options.join(', ') + '.';
    if (s.type === 'boolean') return typeof v === 'boolean' ? null : s.label + ' must be true or false.';
    if (s.type === 'integer') return Number.isInteger(v) && v >= s.min && v <= s.max ? null : s.label + ' must be a whole number from ' + s.min + ' to ' + s.max + '.';
    return typeof v === 'string' && v.trim().length >= s.min && v.length <= s.max ? null : s.label + ' must be ' + s.min + ' to ' + s.max + ' characters.';
  }
  // [{key, value, source, default, ...}] from what the board's changes set
  function resolve(board) {
    return LIST.map(function (s) {
      var b = board && board[s.key], out = { key: s.key, label: s.label, type: s.type, default: s.def };
      ['help', 'options', 'words', 'min', 'max'].forEach(function (k) { if (s[k] != null) out[k] = s[k]; });
      if (b !== undefined && b !== null && !problem(s.key, b)) { out.value = b; out.source = 'board'; }
      else { out.value = s.def; out.source = 'default'; }
      return out;
    });
  }
  function values(list) { var o = {}; list.forEach(function (s) { o[s.key] = s.value; }); return o; }
  return { LIST: LIST, problem: problem, resolve: resolve, values: values };
})();
if (typeof module !== 'undefined') module.exports = Settings;
