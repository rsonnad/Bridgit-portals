// The board page. boot.js makes `Host`; build.mjs fills in PAGE.
(function () {
  'use strict';
  var board = Board.create(Host);
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var tab = 'board', shown = 50, open = {}, timer = null, busy = 0, people = null, dirty = false;
  var NAMES = { yellow: 'Yellow', blue: 'Blue', green: 'Green', pink: 'Pink' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function when(t) {
    var d = new Date(t); if (isNaN(d)) return '';
    var same = d.toDateString() === new Date().toDateString();
    return d.toLocaleString([], same ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function who(a) { return !a ? 'this device' : /^bgi_/.test(a) ? 'a Bridgit device (' + a.slice(-4) + ')' : a; }
  function size(n) { return n == null ? '' : n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
  function many(n, one, more) { return n + ' ' + (n === 1 ? one : more); }
  function colors(v) { return Board.COLORS.map(function (c) { return '<option value="' + c + '"' + (c === v ? ' selected' : '') + '>' + NAMES[c] + '</option>'; }).join(''); }
  function say(el, message) { el.textContent = message || ''; el.hidden = !message; }

  // ---- status and notices ----
  function status(text) {
    var el = $('#status'), d = board.describe().status, bad = false, t = text;
    if (!t) {
      if (d.state === 'loading') t = 'Loading…';
      else if (d.state === 'unavailable' && { no_board: 1, signed_out: 1, access_ended: 1 }[d.error.code]) t = { no_board: 'No board yet.', signed_out: 'Signed out.', access_ended: 'This board is closed.' }[d.error.code];
      else if (d.state === 'unavailable') { bad = true; t = board.loaded ? 'Couldn’t check for changes. Showing the board as of ' + when(board.lastRead) + '.' : 'Couldn’t load the board.'; }
      else t = 'Up to date at ' + when(board.lastRead) + (d.role === 'viewer' ? '. You can view this board but not change it.' : '.');
      if (d.waiting) { bad = true; t += ' ' + many(d.waiting, 'change is', 'changes are') + ' waiting on this device.'; }
    }
    if (el.textContent !== t) el.textContent = t;
    el.className = bad ? 'bad' : '';
  }
  function notice(message, label, act) {
    var n = $('#notice'); n.innerHTML = '';
    if (!message) { n.hidden = true; return; }
    var p = document.createElement('span'); p.textContent = message; n.appendChild(p);
    var box = document.createElement('span'); box.className = 'acts'; n.appendChild(box);
    if (label) box.appendChild(button(label, act));
    box.appendChild(button('Close', function () { notice(); }));
    n.hidden = false;
  }
  function button(label, act) { var b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = act; return b; }
  function heldNotice() {
    var h = Host.held(); if (!h.length || !$('#notice').hidden) return;
    var why = {}; h.forEach(function (x) { why[x.message] = 1; });
    notice(many(h.length, 'change wasn’t saved. ', 'changes weren’t saved. ') + Object.keys(why).join(' '), 'Discard', function () { Host.discardHeld(); notice(); render(); });
  }

  // ---- the board ----
  function blocked() {
    var e = board.loadError, el = $('#blocked'), ended = !!e && e.code === 'access_ended', stop = !!e && (!board.loaded || ended);
    $('#new').hidden = !board.loaded || ended || Host.info().role === 'viewer';
    if (!stop) { el.hidden = true; return; }
    el.innerHTML = ''; el.hidden = false;
    var p = document.createElement('p'); el.appendChild(p);
    if (e.code === 'signed_out') { p.textContent = 'Sign in to see your board.'; var a = document.createElement('a'); a.href = '/login/?next=' + encodeURIComponent(location.pathname); a.textContent = 'Sign in'; el.appendChild(a); }
    else if (ended) { p.textContent = e.message; el.appendChild(button('Leave this board', function () { Host.choose(null); location.reload(); })); }
    else if (e.code === 'no_board') {
      p.textContent = 'This account has no shared board yet. Start one, or ask its owner to invite your email address. A board you start keeps its notes and files in your Bridgit account, where your signed-in devices can see them.';
      var b = button('Start a shared board', async function () { b.disabled = true; status('Starting the board…'); var r = await board.turnOn(); if (r.state !== 'done' && r.state !== 'saved') { b.disabled = false; p.textContent = r.message; } render(); });
      b.className = 'primary'; el.appendChild(b);
    } else { p.textContent = e.message; el.appendChild(button('Try again', function () { refresh('try again'); })); }
  }
  function mediaHtml(m) {
    var kind = /^audio\//.test(m.media_type || '') ? 'Audio' : /^video\//.test(m.media_type || '') ? 'Video' : 'File';
    var line = '<strong>' + esc(m.name) + '</strong> <span class="meta">' + kind + (m.size_bytes ? ', ' + size(m.size_bytes) : '') + '</span>';
    if (m.gone) return '<li data-media="' + m.uid + '">' + line + ' This file was removed.</li>';
    var may = Host.info().role !== 'viewer';
    return '<li data-media="' + m.uid + '">' + line + '<div class="acts">' + (!m.waiting ? '<button type="button" data-act="play">Play<span hidden> ' + esc(m.name) + '</span></button>' : '') +
      (may ? '<button type="button" data-act="ask-detach">Remove file</button>' : '') + '</div></li>';
  }
  function noteHtml(n, i, count) {
    var may = Host.info().role !== 'viewer', custom = board.value('sort') === 'position', f = Object.keys(n.conflicts);
    return (n.title ? '<h3>' + esc(n.title) + '</h3>' : '') + (n.body ? '<p class="body">' + esc(n.body) + '</p>' : '') +
      '<p class="meta">' + (n.waiting ? 'Waiting to be sent' : 'Added by ' + esc(who(n.author)) + ', ' + when(n.created_at) + (n.changed_at ? '. Changed by ' + esc(who(n.changed_by)) + ', ' + when(n.changed_at) : '')) + '</p>' +
      (f.length ? '<p class="error">Two people changed this at once. The other version said: ' + f.map(function (k) { var v = n.conflicts[k].other.value; return '“' + esc(k === 'color' ? NAMES[v] || 'no colour' : v) + '”'; }).join(', ') + '</p>' +
        (may ? '<div class="acts"><button type="button" data-act="other">Use the other version</button><button type="button" data-act="this">Keep this one</button></div>' : '') : '') +
      (n.media.length ? '<ul class="media">' + n.media.map(mediaHtml).join('') + '</ul>' : '') +
      (may ? '<div class="acts"><button type="button" data-act="edit">Edit</button>' +
        (board.value('attachments') ? '<label class="file">Add video or audio (up to ' + board.value('max_file_mb') + ' MB)<input type="file" accept="video/*,audio/*"></label>' : '') +
        (custom ? '<button type="button" data-act="up"' + (i ? '' : ' disabled') + '>Move up</button><button type="button" data-act="down"' + (i < count - 1 ? '' : ' disabled') + '>Move down</button>' : '') +
        '<button type="button" data-act="ask-remove">Remove</button></div>' : '') + '<p class="error" role="alert" hidden></p>';
  }
  function kept(li) { return li.dataset.mode || $('video, audio', li); } // someone is typing in it, answering it or playing it
  function drawNotes() {
    var list = board.state.notes.slice(), ul = $('#notes'), have = {};
    if (board.value('sort') === 'newest') list.sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
    Array.prototype.forEach.call(ul.children, function (li) { have[li.dataset.uid] = li; });
    var pinned = Object.keys(have).some(function (k) { return kept(have[k]); });
    list.forEach(function (n, i) {
      var li = have[n.uid], html = noteHtml(n, i, list.length); delete have[n.uid];
      if (!li) { li = document.createElement('li'); li.dataset.uid = n.uid; ul.appendChild(li); }
      if (!kept(li)) {
        li.className = 'note ' + (n.color || '');
        if (li.shown !== html) {
          var err = $('.error[role=alert]', li), keep = err && !err.hidden ? err.textContent : '', at = li.contains(document.activeElement) && document.activeElement.dataset.act;
          li.innerHTML = html; li.shown = html;
          if (keep) say($('.error[role=alert]', li), keep);
          if (at) { var b = $('[data-act="' + at + '"]', li); (b && !b.disabled ? b : $('[data-act=edit]', li)).focus(); }
        }
      }
      if (!pinned && ul.children[i] !== li) { var focus = li.contains(document.activeElement) && document.activeElement; ul.insertBefore(li, ul.children[i] || null); if (focus) focus.focus(); }
    });
    Object.keys(have).forEach(function (k) {
      if (!kept(have[k])) have[k].remove();
      else if (have[k].dataset.mode === 'edit') say($('.error[role=alert]', have[k]), 'Someone removed this note. Copy your text if you need it, then cancel.');
    });
    $('#empty').hidden = !board.loaded || list.length > 0;
    var loose = board.state.loose, lh = loose.length ? '<h2>Files not on a note</h2><ul class="media">' + loose.map(mediaHtml).join('') + '</ul><p class="error" role="alert" hidden></p>' : '', el = $('#loose');
    if (el.shown !== lh && !$('video, audio, [data-act=detach]', el)) { el.innerHTML = lh; el.shown = lh; }
  }
  function editing(li, n) {
    li.dataset.mode = 'edit'; li.base = n.last; li.shown = null;
    li.innerHTML = '<input class="e-title" aria-label="Title" maxlength="200"><textarea class="e-body" aria-label="Note" maxlength="2000"></textarea>' +
      '<div class="row"><label>Colour <select class="e-color"><option value="">None</option>' + colors(n.color) + '</select></label><span class="acts"><button type="button" data-act="cancel">Cancel</button><button type="button" class="primary" data-act="save">Save</button></span></div>' +
      '<p class="error" role="alert" hidden></p><div class="acts theirs"></div>';
    $('.e-title', li).value = n.title; $('.e-body', li).value = n.body; $('.e-title', li).focus();
  }
  function done(li) { if (li) { delete li.dataset.mode; li.shown = null; } }

  // Runs one action: the pressed control is off until it ends, and a failure is shown where it happened.
  async function act(from, text, fn, where) {
    if (from.disabled) return null;
    from.disabled = true; busy++; status(text); if (where) say(where, '');
    var r;
    try { r = await fn(); } catch (e) { r = { state: 'stopped', message: e.message, code: e.code, error: e }; }
    busy--; from.disabled = false;
    if (r.state === 'stopped' && where) say(where, r.message);
    render();
    if (r.state === 'saved' && !busy) status((r.run && r.run.partial ? r.message + '. ' : 'Saved at ' + when(Date.now()) + '.').replace('..', '.'));
    return r;
  }
  function alertOf(el) { var box = el.closest('.note, #loose'); return box && $('.error[role=alert]', box); }

  document.addEventListener('click', async function (ev) {
    var b = ev.target.closest('[data-act]'); if (!b) return;
    var a = b.dataset.act, li = b.closest('.note'), uid = li && li.dataset.uid, n = uid && board.state.byUid[uid], mi = b.closest('[data-media]'), m = mi && board.state.media[mi.dataset.media], r;
    if (a === 'edit') return editing(li, n);
    if (a === 'cancel') { done(li); render(); var e = $('[data-act=edit]', li); if (e) e.focus(); return; }
    if (a === 'save' || a === 'mine') {
      var set = {}, t = { title: $('.e-title', li).value, body: $('.e-body', li).value, color: $('.e-color', li).value };
      Object.keys(t).forEach(function (k) { if (t[k] !== (n[k] || '')) set[k] = t[k]; });
      if (!Object.keys(set).length) { done(li); return render(); }
      r = await act(b, 'Saving…', async function () { var x = await board.editNote(uid, set, { base: li.base, force: a === 'mine' }); if (x.state !== 'stopped') done(li); return x; }, alertOf(b));
      if (r && r.code === 'revision_conflict') {
        var box = $('.theirs', li), th = r.error.theirs;
        say(alertOf(li.firstChild), who(th.author) + ' changed this note while you were editing. It now says: “' + [th.title, th.body].filter(Boolean).join(': ') + '”');
        $('[data-act=save]', li).parentNode.hidden = true;
        box.innerHTML = '<button type="button" data-act="mine">Save mine</button><button type="button" data-act="cancel">Use theirs</button>';
      }
      return;
    }
    if (a === 'up' || a === 'down') return act(b, 'Moving…', function () { return board.moveNote(uid, a === 'up' ? -1 : 1); }, alertOf(b));
    if (a === 'other' || a === 'this') {
      var pick = {}; Object.keys(n.conflicts).forEach(function (k) { pick[k] = n.conflicts[k][a === 'other' ? 'other' : 'shown'].value; });
      return act(b, 'Saving…', function () { return board.editNote(uid, pick, { base: n.last }); }, alertOf(b));
    }
    if (a === 'ask-remove' || a === 'ask-detach') {
      var line = b.parentNode, file = a === 'ask-detach'; if (li) li.dataset.mode = 'ask';
      line.innerHTML = '<span>' + (file ? 'Remove this file for everyone? It can’t be brought back.' : 'Remove this note for everyone?') + '</span><button type="button" data-act="' + (file ? 'detach' : 'remove') + '">Remove</button><button type="button" data-act="' + (li ? 'cancel' : 'keep') + '">Keep</button>';
      return $('[data-act=' + (li ? 'cancel' : 'keep') + ']', line).focus();
    }
    if (a === 'keep') { $('#loose').innerHTML = ''; $('#loose').shown = null; return render(); }
    if (a === 'remove') {
      r = await act(b, 'Removing…', async function () { var x = await board.removeNote(uid); done(li); return x; }, alertOf(b));
      if (r && r.state !== 'stopped') notice('Removed “' + (n.title || n.body).slice(0, 60) + '”.', 'Undo', function () { act(this, 'Restoring…', async function () { var x = await board.restoreNote(uid); notice(x.state === 'stopped' ? x.message : ''); return x; }); });
      return;
    }
    if (a === 'detach') return act(b, 'Removing…', async function () { var x = await board.detach(m.uid); done(li); if (!li) { $('#loose').innerHTML = ''; $('#loose').shown = null; } return x; }, alertOf(b));
    if (a === 'play') {
      var p = document.createElement(/^audio\//.test(m.media_type || '') ? 'audio' : 'video'), where = alertOf(b);
      p.controls = true; p.src = Host.fileUrl(m.file); p.setAttribute('aria-label', m.name);
      p.onerror = function () { p.remove(); say(where, 'Couldn’t play ' + m.name + '.'); b.textContent = 'Play'; b.dataset.act = 'play'; };
      say(where, ''); mi.appendChild(p); b.textContent = 'Close'; b.dataset.act = 'close';
      p.play().catch(function () {}); return;
    }
    if (a === 'close') { var v = $('video, audio', mi); if (v) { v.pause(); v.remove(); } b.textContent = 'Play'; b.dataset.act = 'play'; return render(); }
    if (a === 'more') { shown += 50; return drawHistory(); }
    if (a === 'restore') return act(b, 'Restoring…', function () { return board.restoreNote(b.dataset.uid); }, $('#h-error'));
    if (a === 'version') {
      var note = board.state.byUid[b.dataset.uid], ver = note.versions.filter(function (x) { return x.uid === b.dataset.v; })[0];
      return act(b, 'Saving…', function () { return board.editNote(note.uid, { title: ver.title, body: ver.body, color: ver.color }, { base: note.last }); }, $('#h-error'));
    }
    if (a === 'reset') { var one = {}; one[b.dataset.key] = null; return configure(b, one); }
    if (a === 'uninvite') return act(b, 'Removing…', async function () { await Host.removeMember(b.dataset.email); await loadPeople(); return { state: 'saved' }; }, $('#s-people-error'));
  });
  document.addEventListener('change', async function (ev) {
    if (ev.target.id === 's-open') { Host.choose(ev.target.value); location.reload(); return; }
    if (ev.target.type !== 'file' || !ev.target.files[0]) return;
    var input = ev.target, li = input.closest('.note'), f = input.files[0], where = alertOf(input);
    li.dataset.mode = 'upload';
    await act(input, 'Uploading ' + f.name + '…', async function () {
      var x = await board.attach(li.dataset.uid, { name: f.name, media_type: f.type, size: f.size, blob: f }, function (p) { status('Uploading ' + f.name + ', ' + Math.round(p * 100) + '%'); });
      done(li); return x;
    }, where);
    input.value = '';
  });
  function ready() { $('#add').disabled = busy > 0 || !($('#new-title').value.trim() || $('#new-body').value.trim()); }
  $('#new').addEventListener('input', ready);
  $('#new').addEventListener('submit', async function (ev) {
    ev.preventDefault(); if ($('#add').disabled) return;
    var t = $('#new-title'), b = $('#new-body');
    var r = await act($('#add'), 'Saving…', function () { return board.addNote({ title: t.value, body: b.value, color: $('#new-color').value }); }, $('#new-error'));
    if (r && r.state !== 'stopped') { t.value = b.value = ''; t.focus(); }
    ready();
  });

  // ---- history ----
  var WORDS = { add: 'added', edit: 'changed', move: 'moved', remove: 'removed', restore: 'restored', attach: 'added the file', configure: 'changed settings' };
  function drawHistory() {
    var list = board.state.history, el = $('#history'), may = Host.info().role !== 'viewer';
    var html = '<p class="error" id="h-error" role="alert" hidden></p>' + (list.length ? '<ul class="list">' + list.slice(0, shown).map(function (h) {
      var n = h.target === 'note' && board.state.byUid[h.target_uid], v = n && n.versions.filter(function (x) { return x.uid === h.uid; })[0], detail = h.detail || '';
      if (h.op === 'edit') detail = [h.set.title, h.set.body, h.set.color ? NAMES[h.set.color] : ''].filter(Boolean).join(': ');
      if (h.op === 'configure') detail = board.settings.filter(function (s) { return s.key in h.set; }).map(function (s) { return s.label + ': ' + show(s, h.set[s.key]); }).join(', ');
      var b = '';
      if (may && n && n.removed) { if (h.op === 'remove') b = '<button type="button" data-act="restore" data-uid="' + n.uid + '">Restore note</button>'; }
      else if (may && v && (v.title !== n.title || v.body !== n.body)) b = '<button type="button" data-act="version" data-uid="' + n.uid + '" data-v="' + esc(v.uid) + '">Bring back this version</button>';
      return '<li><div>' + esc(who(h.author)) + ' ' + (h.target === 'media' && h.op === 'remove' ? 'removed the file' : WORDS[h.op] || esc(h.op)) + (h.op === 'configure' ? '' : ' <strong>' + esc(h.title || 'a note') + '</strong>') + '</div>' +
        (detail ? '<p class="body">' + esc(detail) + '</p>' : '') + '<p class="meta">' + (h.waiting ? 'Waiting to be sent' : when(h.at)) + '</p>' + b + '</li>';
    }).join('') + '</ul>' + (list.length > shown ? '<button type="button" data-act="more">Show more</button>' : '') : board.loaded ? '<p>Nothing has happened yet.</p>' : '<p>The history shows once the board has loaded.</p>');
    if (el.shown !== html) { el.innerHTML = html; el.shown = html; }
  }

  // ---- setup: what this is, how it is configured, where it runs and how ----
  function show(s, v) { return v === null ? 'back to default' : s.words ? s.words[v] || v : s.type === 'boolean' ? (v ? 'On' : 'Off') : v; }
  function control(s) {
    var id = 's-' + s.key;
    if (s.options) return '<select id="' + id + '" data-key="' + s.key + '">' + s.options.map(function (x) { return '<option value="' + x + '"' + (x === s.value ? ' selected' : '') + '>' + esc(s.words[x]) + '</option>'; }).join('') + '</select>';
    if (s.type === 'boolean') return '<input type="checkbox" id="' + id + '" data-key="' + s.key + '"' + (s.value ? ' checked' : '') + '>';
    if (s.type === 'integer') return '<input type="number" id="' + id + '" data-key="' + s.key + '" min="' + s.min + '" max="' + s.max + '" value="' + s.value + '">';
    return '<input id="' + id + '" data-key="' + s.key + '" maxlength="' + s.max + '" value="' + esc(s.value) + '">';
  }
  function row(a, b) { return '<dt>' + a + '</dt><dd>' + b + '</dd>'; }
  var STATE = { done: 'done', running: 'running', waiting: 'kept waiting', stopped: 'stopped', failed: 'failed', skipped: 'skipped', not_run: 'not reached', pending: 'next' }, FAIL = { stop: 'Stops and shows why', wait: 'Kept on this device and sent again', continue: 'Noted, then goes on' };
  function drawSetup(force) {
    var el = $('#setup'), d = board.describe(), may = board.loaded && d.status.role !== 'viewer';
    if (!force && (dirty || (el.contains(document.activeElement) && document.activeElement.tagName !== 'SUMMARY'))) return;
    var last = {}; d.runs.forEach(function (r) { last[r.flow] = last[r.flow] || r; });
    var html = '<h2 style="margin-top:0">This board</h2><dl>' +
      row('What it does', esc(PAGE.about || '')) + row('Status', d.status.error ? esc(d.status.error.message) : d.status.state === 'loading' ? 'Loading' : 'Up to date at ' + when(d.status.last_read_at)) +
      row('Your access', { owner: 'Owner', editor: 'Can edit', viewer: 'Can view' }[d.status.role] || 'Not connected') +
      (Host.info().boards.length > 1 ? row('<label for="s-open">Open board</label>', '<select id="s-open"' + (d.status.waiting ? ' disabled' : '') + '>' + Host.info().boards.map(function (b) { return '<option value="' + b.scope_id + '"' + (b.scope_id === d.status.scope ? ' selected' : '') + '>' + (b.role === 'owner' ? 'Your own board' : 'Shared with you (' + b.scope_id.slice(-4) + ')') + '</option>'; }).join('') + '</select>' + (d.status.waiting ? ' You can switch once your changes are sent.' : '')) : '') +
      row('On the board', many(d.counts.notes, 'note', 'notes') + ', ' + many(d.counts.files, 'file', 'files') + (d.counts.stored_bytes ? ' (' + size(d.counts.stored_bytes) + ')' : '')) +
      row('Waiting here', many(d.status.waiting, 'change', 'changes')) + row('Version', esc(PAGE.version || '')) + '</dl>' +
      '<h2>Settings</h2><form id="s-form"><ul class="list" style="width:100%">' + d.settings.map(function (s) {
        return '<li class="set"><label for="s-' + s.key + '">' + esc(s.label) + '</label>' + control(s) + '<p class="meta">' + (s.source === 'board' ? 'Set for the board' : 'Default') + (s.help ? '. ' + esc(s.help) : '') +
          (s.source === 'board' && may ? '</p><button type="button" data-act="reset" data-key="' + s.key + '">Back to default</button>' : '</p>') + '</li>';
      }).join('') + '</ul>' + (may ? '<button class="primary" id="s-save" disabled>Save settings</button>' : '') + '<p class="error" id="s-error" role="alert" hidden></p></form>' +
      (people ? '<h2>People</h2><p>' + (people.length ? '' : 'Only this account can open the board.') + '</p><ul class="list">' + people.map(function (p) { return '<li class="row"><span>' + esc(p.email) + ', ' + (p.role === 'editor' ? 'can edit' : 'can view') + '</span><button type="button" data-act="uninvite" data-email="' + esc(p.email) + '">Remove access</button></li>'; }).join('') + '</ul>' +
        '<form id="s-invite"><input type="email" id="s-email" placeholder="Email address" aria-label="Email address to invite" required><label>Access <select id="s-role"><option value="editor">Can edit</option><option value="viewer">Can view</option></select></label><button>Give access</button><p class="error" id="s-people-error" role="alert" hidden></p></form>' : '') +
      '<h2>Devices</h2>' + Topology.svg(d.here) + '<ul class="list">' + d.topology.nodes.map(function (n) {
        return '<li><strong>' + esc(n.kind) + '</strong>' + (n.id === d.here ? ' (you are here)' : '') + '<div>' + esc(n.role) + '. ' + esc(n.where) + '</div><p class="meta">' + n.runs.map(esc).join('. ') + '. ' + esc(n.ready) + '.</p></li>';
      }).join('') + '</ul><details id="d-links"><summary>How they connect</summary><ul class="list">' + d.topology.links.map(function (l) {
        return '<li><strong>' + esc(Topology.name(l.from)) + ' to ' + esc(Topology.name(l.to)) + '</strong><div>' + esc(l.carries) + '</div><p class="meta">' + esc(l.how) + '. Access: ' + esc(l.proves) + '.</p></li>'; }).join('') + '</ul></details>' +
      '<h2>How it runs</h2>' + d.orchestration.map(function (f) {
        var r = last[f.id];
        return '<details id="d-' + f.id + '"><summary>' + esc(f.label) + (r ? ': ' + STATE[r.state] + ' at ' + when(r.started_at) : f.runs === 'app' ? ': run by the Bridgit app' : ': not run yet') + '</summary><p>Starts when: ' + f.triggers.map(esc).join('; ') + '.</p><ol>' + f.steps.map(function (s, i) {
          var x = r && r.steps[i];
          return '<li>' + esc(s.does) + (x ? ' <strong>' + STATE[x.state] + '</strong>' + (x.why ? ': ' + esc(x.why) : '') : '') + '<div class="meta">Needs: ' + esc(s.needs) + '. If it fails: ' + FAIL[s.on_failure] + '.</div></li>';
        }).join('') + '</ol><p class="meta">Keeps: ' + esc(f.keeps) + '</p></details>';
      }).join('');
    if (el.shown === html && !force) return;
    el.innerHTML = html; el.shown = html; dirty = false;
    Object.keys(open).forEach(function (id) { var x = document.getElementById(id); if (x) x.open = open[id]; });
  }
  document.addEventListener('toggle', function (ev) { if (ev.target.id) open[ev.target.id] = ev.target.open; }, true);
  async function configure(from, set) { var r = await act(from, 'Saving…', function () { return board.configure(set); }, $('#s-error')); if (r && r.state !== 'stopped') drawSetup(true); schedule(); return r; }
  function read(el) { return el.type === 'checkbox' ? el.checked : el.type === 'number' ? (el.value === '' ? NaN : Number(el.value)) : el.value; }
  $('#setup').addEventListener('input', function (ev) { if (ev.target.dataset.key) { dirty = true; var b = $('#s-save'); if (b) b.disabled = false; } });
  $('#setup').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    if (ev.target.id === 's-form') {
      var set = {}; board.settings.forEach(function (s) { var v = read($('#s-' + s.key)); if (v !== s.value) set[s.key] = v; });
      if (!Object.keys(set).length) { dirty = false; return drawSetup(true); }
      return configure($('#s-save'), set);
    }
    await act($('button', ev.target), 'Giving access…', async function () { await Host.setMember($('#s-email').value.trim(), $('#s-role').value); await loadPeople(); return { state: 'saved' }; }, $('#s-people-error'));
  });
  async function loadPeople() { try { people = Host.info().role === 'owner' ? await Host.members() : null; } catch (e) { people = null; } drawSetup(true); }

  // ---- tabs, refresh ----
  function choose(t, focus) {
    tab = t;
    ['board', 'history', 'setup'].forEach(function (x) { var b = $('#tab-' + x), on = x === t; $('#' + x).hidden = !on; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    render(); if (t === 'setup') loadPeople();
  }
  $('nav').addEventListener('click', function (ev) { var b = ev.target.closest('[role=tab]'); if (b) choose(b.id.slice(4)); });
  $('nav').addEventListener('keydown', function (ev) { var all = ['board', 'history', 'setup'], d = { ArrowRight: 1, ArrowLeft: -1 }[ev.key]; if (d) choose(all[(all.indexOf(tab) + d + 3) % 3], true); });
  function render() {
    $('#name').textContent = document.title = board.value('board_name');
    var c = $('#new-color'); if (c.dataset.def !== board.value('default_color')) { c.innerHTML = colors(board.value('default_color')); c.dataset.def = board.value('default_color'); }
    blocked(); drawNotes(); if (tab === 'history') drawHistory(); if (tab === 'setup') drawSetup();
    if (!busy) status(); ready(); heldNotice();
  }
  async function refresh(why) { if (busy) return; busy++; try { await board.open(why); } finally { busy--; } render(); schedule(); }
  function schedule() { clearTimeout(timer); timer = setTimeout(function () { if (document.hidden) schedule(); else refresh('on schedule'); }, board.value('refresh_s') * 1000); }
  $('#refresh').onclick = async function () { var b = this; b.disabled = true; status('Checking for changes…'); await refresh('refresh tapped'); b.disabled = false; };
  addEventListener('online', function () { refresh('back online'); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh('shown again'); });
  addEventListener('pagehide', function () { document.querySelectorAll('video, audio').forEach(function (v) { v.pause(); }); clearTimeout(timer); });
  $('#new-color').innerHTML = colors(board.value('default_color'));
  refresh('opened');
})();
