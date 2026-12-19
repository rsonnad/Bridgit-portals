// Flora data layer — host-agnostic. Append-only records:
//   flora                  one creation row per plant (cloud keeps current state via triggers)
//   flora_photos           every photo ever added (timelapse source)
//   flora_care_log         every note, symptom, photo add, watering, care-plan change,
//                          'ongoing_completed' (the Ongoing care "Completed" tick, saved),
//                          and 'selected' (a person picked a plant in Care notes)
//   flora_location_history every space change
// Rows are never updated or deleted by the client. Ids are UUIDs made on the
// device, so rows from any device merge without conflicts. Current plant state
// is a fold over the seed + the ledger (see fold()).
var Flora = (function () {
  'use strict';
  var TABLES = ['flora', 'flora_photos', 'flora_care_log', 'flora_location_history'];
  // care-log actions that count as "this person interacted with this plant" (last-room ordering)
  var INTERACTIONS = ['selected', 'note', 'photo', 'watered'];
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
  // calendar day where the record was made (the house's local time), not the UTC day
  function localDay(iso) {
    if (!iso) return null; var d = new Date(iso); if (isNaN(d)) return day(iso);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function addDays(isoDay, n) { var d = new Date(isoDay + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  // local calendar day of "now" — the day a person ticks something (an evening tick stays on that day)
  function today() { return localDay(api.now()); } // api.now: replaceable in tests
  function byTime(k) { return function (a, b) { return String(a[k] || '').localeCompare(String(b[k] || '')); }; }

  // ---- spaces ---------------------------------------------------------------
  function orderSpaces(spacesDoc) {
    var first = spacesDoc.first, all = spacesDoc.spaces;
    var head = first.map(function (n) { return all.filter(function (s) { return s.name === n; })[0]; }).filter(Boolean);
    var rest = all.filter(function (s) { return first.indexOf(s.name) < 0; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    return head.concat(rest);
  }

  // ---- fold seed + ledger into current plant state --------------------------
  // opts.firstRoom: a space id (or '' for Unassigned) whose group sorts first —
  // the person's last-interacted room, fixed by the app for the visit (see lastRoom()).
  function fold(seed, rows, spacesDoc, opts) {
    opts = opts || {};
    rows = rows || {};
    var plants = {}, order = [];
    function plant(id) { return plants[id]; }
    seed.plants.forEach(function (s) {
      plants[s.id] = {
        id: s.id, seed: s, source_photo: s.source_photo, name: s.name, species: s.species, headline: s.headline,
        space_id: s.space_id, light_note: s.light_note, water_frequency: s.water_frequency, remind_email: null,
        health_status: s.health_status, rx_pending: false,
        general_notes: s.general_notes || null, ongoing_care: null, ongoing_recorded: false, // ongoing_care null = composed (Rx.ongoing)
        gn_history: [], oc_history: [], last_findings: [], checked: false, ongoing_done: null, oc_at: null,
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
        health_status: 'unknown', rx_pending: true, general_notes: null, ongoing_care: null, ongoing_recorded: false,
        gn_history: [], oc_history: [], last_findings: [], checked: false, ongoing_done: null, oc_at: null, photos: [], symptoms: [], notes: [], log: [],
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
          p.last_watered_on = localDay(r.created_at); break; // only recorded waterings set this
        case 'reassess_requested': p.rx_pending = true; break;
        // Care plan = two separate records. Ongoing care (what to do now, from the latest
        // photo) is reassessed on every new photo; General notes (species care) change only
        // on a manual edit or a change of identification.
        case 'ongoing_care':
          if (p.ongoing_care || d.previous) p.oc_history.push({ text: p.ongoing_care || d.previous, until: r.created_at });
          p.ongoing_care = d.text || r.note; p.ongoing_recorded = true; p.rx_pending = false; p.oc_at = r.created_at; break;
        // The Ongoing care "Completed" tick, saved. details.completed_on = the local day it was ticked.
        case 'ongoing_completed':
          p.ongoing_done = { on: d.completed_on || localDay(r.created_at), at: r.created_at, by: r.created_by }; break;
        case 'general_notes':
          if (p.general_notes || d.previous) p.gn_history.push({ text: p.general_notes || d.previous, until: r.created_at });
          p.general_notes = d.text || r.note; break;
        case 'prescription': // legacy single-text care plan (before the split): history only
          p.oc_history.push({ text: d.text || r.note, until: r.created_at, legacy: true }); p.rx_pending = false; break;
        case 'checked': case 'camera_check':
          if (d.health) p.health_status = d.health;
          if (r.action === 'checked') { p.checked = true; p.last_findings = d.findings || []; }
          break;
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
      // A completion counts only for the Ongoing care it was ticked against: a newer photo or a newer
      // Ongoing care record (new care to do) clears it. Nothing else (notes, waterings…) sets or clears it.
      var lastPhoto = p.photos.length ? p.photos[p.photos.length - 1].taken_at : null;
      var careAt = [lastPhoto, p.oc_at].filter(Boolean).sort().pop() || null;
      if (p.ongoing_done && careAt && String(p.ongoing_done.at) <= String(careAt)) p.ongoing_done = null;
    });
    var spaces = orderSpaces(spacesDoc);
    var list = sortPlants(order.map(function (id) { return plants[id]; }), spaces, opts.firstRoom);
    return { plants: list, byId: plants, spaces: spaces, firstRoom: opts.firstRoom == null ? null : opts.firstRoom };
  }

  // ---- room order -----------------------------------------------------------
  // Standard: Dining, Living, Kitchen, Master…, Skyloft…, other rooms A–Z, Unassigned last;
  // plants A–Z by name within a room (unnamed new plants after, oldest first).
  // firstRoom (space id, or '' = Unassigned) moves that one room's group to the front.
  function roomKey(p) { return p.space_id || ''; }
  function sortPlants(list, spaces, firstRoom) {
    var rank = {};
    spaces.forEach(function (s, i) { rank[s.id] = i; });
    function r(p) {
      var k = roomKey(p);
      if (firstRoom != null && k === firstRoom) return -1;
      return k in rank ? rank[k] : 1e6;
    }
    return list.slice().sort(function (a, b) {
      return r(a) - r(b) ||
        (a.name ? 0 : 1) - (b.name ? 0 : 1) ||
        String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base' }) ||
        String(a.created_at).localeCompare(String(b.created_at));
    });
  }
  // [{ key, plants }] in list order — one group per room
  function groups(list) {
    var out = [], at = {};
    list.forEach(function (p) {
      var k = roomKey(p);
      if (!(k in at)) { at[k] = out.length; out.push({ key: k, plants: [] }); }
      out[at[k]].plants.push(p);
    });
    return out;
  }
  // The person's last-interacted room, read back from the shared care log: the newest
  // 'selected' / 'note' / 'photo' / 'watered' row they wrote, and the room that plant is in
  // now. null = no history for this person (the app then uses the standard order).
  function lastRoom(rows, user, state) {
    if (!user) return null;
    var mine = ((rows && rows.flora_care_log) || []).filter(function (r) {
      return r.created_by === user && INTERACTIONS.indexOf(r.action) >= 0 && state.byId[r.flora_id];
    }).sort(byTime('created_at'));
    var last = mine[mine.length - 1];
    if (!last) return null;
    return { space_id: roomKey(state.byId[last.flora_id]), plant_id: last.flora_id, at: last.created_at, action: last.action };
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
    completed: function (p, on, ctx) {
      return make.log(p, 'ongoing_completed', 'Ongoing care completed', { details: { completed_on: on } }, ctx);
    },
    move: function (p, to, ctx) {
      return { table: 'flora_location_history', row: { id: uuid(), flora_id: p.id, from_space_id: p.space_id || null, to_space_id: to || null, moved_by: who(ctx), note: null, moved_at: now() } };
    }
  };

  var api = { TABLES: TABLES, INTERACTIONS: INTERACTIONS, WATER_DAYS: WATER_DAYS, WATER_WORDS: WATER_WORDS, uuid: uuid, now: now, today: today, day: day, localDay: localDay, addDays: addDays,
    orderSpaces: orderSpaces, fold: fold, sortPlants: sortPlants, groups: groups, roomKey: roomKey, lastRoom: lastRoom, make: make };
  return api;
})();
if (typeof module !== 'undefined') module.exports = Flora;
