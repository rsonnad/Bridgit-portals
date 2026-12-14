// Flora data layer — host-agnostic. Append-only records:
//   flora                  one creation row per plant (cloud keeps current state via triggers)
//   flora_photos           every photo ever added (timelapse source)
//   flora_care_log         every note, symptom, photo add, watering, prescription change
//   flora_location_history every space change
// Rows are never updated or deleted by the client. Ids are UUIDs made on the
// device, so rows from any device merge without conflicts. Current plant state
// is a fold over the seed + the ledger (see fold()).
var Flora = (function () {
  'use strict';
  var TABLES = ['flora', 'flora_photos', 'flora_care_log', 'flora_location_history'];
  var WATER_DAYS = { daily: 1, every_2_3_days: 2, weekly: 7, every_2_weeks: 14, when_dry: 7 };
  var WATER_WORDS = { daily: 'Daily', every_2_3_days: 'Every 2–3 days', weekly: 'Weekly', every_2_weeks: 'Every 2 weeks', when_dry: 'When dry' };

  function uuid() {
    var c = (typeof crypto !== 'undefined') && crypto;
    if (c && c.randomUUID) return c.randomUUID();
    var b = new Uint8Array(16);
    if (c && c.getRandomValues) c.getRandomValues(b); else for (var i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function now() { return new Date().toISOString(); }
  function day(iso) { return iso ? String(iso).slice(0, 10) : null; }
  function addDays(isoDay, n) { var d = new Date(isoDay + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function byTime(k) { return function (a, b) { return String(a[k] || '').localeCompare(String(b[k] || '')); }; }

  // ---- spaces ---------------------------------------------------------------
  function orderSpaces(spacesDoc) {
    var first = spacesDoc.first, all = spacesDoc.spaces;
    var head = first.map(function (n) { return all.filter(function (s) { return s.name === n; })[0]; }).filter(Boolean);
    var rest = all.filter(function (s) { return first.indexOf(s.name) < 0; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    return head.concat(rest);
  }

  // ---- fold seed + ledger into current plant state --------------------------
  function fold(seed, rows, spacesDoc) {
    rows = rows || {};
    var plants = {}, order = [];
    function plant(id) { return plants[id]; }
    seed.plants.forEach(function (s) {
      plants[s.id] = {
        id: s.id, seed: s, source_photo: s.source_photo, name: s.name, species: s.species, headline: s.headline,
        space_id: s.space_id, light_note: s.light_note, water_frequency: s.water_frequency, remind_email: null,
        health_status: s.health_status, prescription: null, rx_pending: false, rx_history: [],
        photos: [{ id: 'seed-' + s.id, photo_url: s.photo_url, taken_at: s.photographed_at, source: 'user', added_by_name: s.photographed_by }],
        symptoms: s.symptoms.map(function (x) { return { note: x.note, at: x.at, photo_url: null }; }),
        notes: [], log: [], last_watered_on: null, next_water_due_on: null, created_at: s.photographed_at, identified: true
      };
      order.push(s.id);
    });
    var bySource = {};
    seed.plants.forEach(function (s) { bySource[s.source_photo] = plants[s.id]; });
    (rows.flora || []).slice().sort(byTime('created_at')).forEach(function (r) {
      if (plants[r.id]) return; // seed plant already present (cloud copy of the seed)
      if (r.source_photo && bySource[r.source_photo]) { plants[r.id] = bySource[r.source_photo]; return; } // cloud seed row with an older id
      plants[r.id] = {
        id: r.id, seed: null, source_photo: r.source_photo || null, name: r.name || null, species: r.species || null, headline: r.headline || null,
        space_id: r.space_id || null, light_note: r.light_note || '', water_frequency: r.water_frequency || null, remind_email: r.remind_email || null,
        health_status: 'unknown', prescription: null, rx_pending: true, rx_history: [], photos: [], symptoms: [], notes: [], log: [],
        last_watered_on: null, next_water_due_on: null, created_at: r.created_at, identified: !!r.name
      };
      order.push(r.id);
    });
    (rows.flora_photos || []).slice().sort(byTime('taken_at')).forEach(function (r) {
      var p = plant(r.flora_id); if (!p) return;
      if (p.photos.some(function (x) { return x.id === r.id; })) return;
      if (p.seed && /\/img\/[^/]+$/.test(r.photo_url || '') && r.photo_url.split('/').pop() === p.source_photo) return; // cloud copy of the seed photo
      p.photos.push(r);
    });
    (rows.flora_location_history || []).slice().sort(byTime('moved_at')).forEach(function (r) {
      var p = plant(r.flora_id); if (!p) return;
      p.space_id = r.to_space_id || null;
      p.log.push({ at: r.moved_at, action: 'moved', note: r.note, to: r.to_space_id, from: r.from_space_id, by: r.moved_by });
    });
    (rows.flora_care_log || []).slice().sort(byTime('created_at')).forEach(function (r) {
      var p = plant(r.flora_id); if (!p) return;
      var d = r.details || {};
      p.log.push({ at: r.created_at, action: r.action, note: r.note, photo_url: r.photo_url || null, details: d, by: r.created_by });
      switch (r.action) {
        case 'note': p.notes.push({ note: r.note, at: r.created_at, by: r.created_by }); break;
        case 'problem':
          if (p.seed && p.seed.symptoms.some(function (x) { return x.note === r.note; })) break; // cloud copy of a seed symptom
          p.symptoms.push({ note: r.note, at: r.created_at, photo_url: r.photo_url || null }); if (p.health_status !== 'problem') p.health_status = 'watch'; break;
        case 'watered':
          p.last_watered_on = day(r.created_at); break;
        case 'reassess_requested': p.rx_pending = true; break;
        case 'prescription':
          if (p.prescription || d.previous) p.rx_history.push({ text: p.prescription || d.previous, until: r.created_at });
          p.prescription = d.text || r.note; p.rx_pending = false; break;
        case 'checked': case 'camera_check':
          if (d.health) p.health_status = d.health; break;
        case 'identified':
          if (d.name) p.name = d.name; if (d.species) p.species = d.species; if (d.headline) p.headline = d.headline; p.identified = true; break;
        case 'light_note': p.light_note = d.light_note != null ? d.light_note : (r.note || ''); break;
        case 'settings':
          if ('water_frequency' in d) p.water_frequency = d.water_frequency || null;
          if ('remind_email' in d) p.remind_email = d.remind_email || null; break;
      }
    });
    order.forEach(function (id) {
      var p = plants[id];
      if (p.last_watered_on && p.water_frequency) p.next_water_due_on = addDays(p.last_watered_on, WATER_DAYS[p.water_frequency] || 7);
      p.photos.sort(byTime('taken_at'));
    });
    var spaces = orderSpaces(spacesDoc), rank = {};
    spaces.forEach(function (s, i) { rank[s.id] = i; });
    var list = order.map(function (id) { return plants[id]; });
    list.sort(function (a, b) {
      var ra = a.space_id in rank ? rank[a.space_id] : 1e6, rb = b.space_id in rank ? rank[b.space_id] : 1e6;
      return ra - rb || String(a.created_at).localeCompare(String(b.created_at));
    });
    return { plants: list, byId: plants, spaces: spaces };
  }

  // ---- row builders (the only way the UI makes records) ---------------------
  function who(ctx) { return (ctx && ctx.by) || null; }
  var make = {
    plant: function (o, ctx) {
      return { table: 'flora', row: { id: uuid(), name: null, species: null, headline: null, photo_url: o.photo_url || null, source_photo: null,
        space_id: o.space_id || null, light_note: o.light_note || null, water_frequency: null, remind_email: null, created_by: who(ctx), created_at: now() } };
    },
    photo: function (p, photo_url, source, ctx) {
      return { table: 'flora_photos', row: { id: uuid(), flora_id: p.id, photo_url: photo_url, source: source || 'user', added_by_name: who(ctx), taken_at: now(), is_current: true, note: null, created_at: now() } };
    },
    log: function (p, action, note, extra, ctx) {
      extra = extra || {};
      return { table: 'flora_care_log', row: { id: uuid(), flora_id: p.id, action: action, note: note || null, problem_flag: !!extra.problem_flag,
        photo_url: extra.photo_url || null, details: extra.details || null, created_by: who(ctx), created_at: now() } };
    },
    move: function (p, to, ctx) {
      return { table: 'flora_location_history', row: { id: uuid(), flora_id: p.id, from_space_id: p.space_id || null, to_space_id: to || null, moved_by: who(ctx), note: null, moved_at: now() } };
    }
  };

  return { TABLES: TABLES, WATER_DAYS: WATER_DAYS, WATER_WORDS: WATER_WORDS, uuid: uuid, now: now, day: day, addDays: addDays,
    orderSpaces: orderSpaces, fold: fold, make: make };
})();
if (typeof module !== 'undefined') module.exports = Flora;
