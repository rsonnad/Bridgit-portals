# Flora — Plant Care (portal)

People walking around the house with phones record what they see and do for
the houseplants: a photo and a note, in seconds, one-handed. The system
handles identification, the care plan (**Ongoing care** + **General notes**) and reminders.
Product rules: [PROMPT.md](PROMPT.md).

## Layout

| Path | What |
|---|---|
| `portal.json`, `CHANGELOG.md` | Catalog entry (portal version 0.3.0, package 1.2.0) |
| `package/applet.json` | bridgit-template/1 package, **built**: four append-only tables, permissions, card asset + SHA-256 |
| `package/card.html` | The Bridgit card, **built** (Bridgit host adapter) |
| `package/src/` | Source: `store.js` (records + fold), `prescription.js`, `diagrams.js`, `app.js` (UI), `host-bridgit.js`, `host-web.js`, `flora.css`, `template.html` |
| `package/build.mjs` | Builds card.html, applet.json, web/index.html; `--alpacapps <repo>` also updates the temporary web host |
| `package/flow.test.mjs` | Unit tests (`node --test portals/flora/package/flow.test.mjs`) |
| `package/web.test.mjs` | Browser tests: web build (gateway down / fake gateway) and Bridgit card (simulated phone). `CHROME=<headless chromium> node …` |
| `web/index.html` | Same UI with the web adapter (preview from the repo; photos from `../data/img/`) |
| `data/plants.json` | The 12 seed plants: photos, tentative IDs, `general_notes` + `ongoing_care`, light notes, GLM Flash headlines, Learn More content |
| `data/spaces.json` | Live `spaces` list + the room order (Dining, Living, Kitchen, Master, Master Bathroom, Skyloft, Skyloft Balcony, then A–Z) |
| `data/img/` | Amber Coleman's photos 2665–2676 |
| `sql/flora-cloud.sql` | Cloud store (Supabase) changes: missing columns, triggers keeping `flora` current, insert-only policies, seed with stable ids |
| `sql/flora-device.sql` | On-device SQLite shapes (same tables) + sync bookkeeping |

Build after any change: `node portals/flora/package/build.mjs && node catalog.mjs`.

## Records (append-only)

Clients only **insert**. Every id is a UUID made on the device.

- `flora`: one creation row per plant. In the cloud it also holds current state, maintained by triggers.
- `flora_photos`: every photo ever added. This is the timelapse source; the ▶ appears at 3+ frames.
- `flora_care_log`: the ledger. Actions are `note`, `problem` (problem_flag + photo), `photo`, `watered`,
  `reassess_requested`, `checked`, `ongoing_care` and `general_notes` (`details.text` + `details.previous`),
  `prescription` (legacy single care plan, read as history only), `identified`, `light_note`, `settings`,
  `camera_check`, `selected` (a person picked the plant in Care notes; `details.space_id`),
  `ongoing_completed` (the Ongoing care **Completed** tick, saved; `details.completed_on` = the local day it was ticked).
- `flora_location_history`: every space change.

On the device, current state is a fold over the seed and the ledger (`Flora.fold`).
The same rows arrive from any device in any order and give the same state.

### Care plan: two records
- **Ongoing care** — what to do now, from the latest photo look (`checked` findings) plus where the plant stands
  (space, light note). Every new photo writes `checked` then `ongoing_care`. Moves and light-note changes also
  re-tune it. Until a plant's first photo look, seed plants show `ongoing_care` from `plants.json`.
- **General notes** — species care. Changes only through a `general_notes` row: the card's **Edit**, or a new
  identification. A reassessment never writes it.
- Cloud: `flora.ongoing_care` and `flora.general_notes` columns, kept current by the care-log trigger.
  `flora.prescription` is legacy.

### Room on every card
Each card's title reads `<name> — <room>` ("Bromeliad — Unassigned", "Monstera — Living Room"), and the Care notes
dropdown labels carry the room too (inside the room optgroups). Under the title, a **Room** select (Unassigned + the
spaces in room order) changes the plant's room directly. It is the same field as the Space select under
"Space · light · watering · history": both write a `flora_location_history` row (from/to), clear the light note,
re-tune Ongoing care, and re-group the cards, the dropdown and the room chips at once.

### Ongoing care "Completed"
The Ongoing care section has a **Completed** tick. Ticking it stamps the local day on screen
("Completed: Dec 19, 2026"; an evening tick stays on that day); unticking before saving clears it. Nothing is
written until the card's Care notes **Save** (a note is not needed). Save writes an `ongoing_completed` row.
The fold (`p.ongoing_done`) shows it ticked while that row is newer than the latest photo and the latest
`ongoing_care` row; a newer photo or Ongoing care (new care to do) clears it. Notes, waterings and anything else
never set or clear it. A saved completion cannot be unticked by hand (the ledger is append-only); it resets
with the next Ongoing care.
Cloud: `sql/flora-cloud.sql`'s `flora_care_log_action_check` does not list `ongoing_completed` yet, so the cloud
rejects those rows until that constraint is migrated (the device SQLite shape already accepts them).

### Last watered
`last_watered_on` comes only from `watered` rows: the **💧 Watered** tick in either Care notes box. It is never
taken from a photo, a note's words, the care plan or the seed date. With no watering row the card shows
**Last watered: not known**. The cloud migration clears `last_watered_on` where no `watered` row exists.

### Room order, last room first
Plant lists (cards, the Care notes dropdown, room chips) are grouped by room in this order: Dining, Living,
Kitchen, Master…, Skyloft…, other rooms A–Z, Unassigned. Plants are A–Z within a room.
A person's **last room** is the room of the plant in their newest `selected` / `note` / `photo` / `watered`
row (`created_by` = them), read back from the shared care log at page load (`Flora.lastRoom`; cloud view
`flora_user_last_room`). That group leads for the visit, and the rest keep the standard order.
With no history, everything stays in the standard order.
`created_by` is the host's signed-in name (`Host.who()`). Otherwise it is a per-device id `device:<uuid>`.
Only that id is kept on the device. The interactions are shared rows.

## Host adapter (the only host-specific code)

`Host` = `{ load, insert, statusLine, capture | fromFile, src, assess, who }`.

- `host-bridgit.js`
  - Storage: `/v1/applet/tables/<t>/rows` (the declared tables).
  - Photos: `/v1/camera/snapshot` + `/v1/captures/<id>`.
  - Photo look: `/v1/images/find` (cloud) returns problem labels, or the common name for a new plant.
  - Reports "saved" only after reading the row back from the phone's table.
- `host-web.js`
  - Storage: the AlpacApps API gateway, with a localStorage outbox.
  - Reports "saved" only after `get` returns the row from the shared store. Otherwise it shows
    "Kept on this phone only — not saved to the shared backend (…)" and the page status line says why.
  - It has no photo assessor, so "Reassessment requested" stays visible.

## Sync design (device → cloud)

Insert-only, by UUID:

1. Send unsynced rows in table order: `flora`, `flora_photos`, `flora_location_history`, `flora_care_log`.
2. The cloud does `INSERT … ON CONFLICT (id) DO NOTHING`.
3. The device reads the row back and marks it synced.
4. Pull: `list` rows newer than the last watermark and merge them by id.

Nothing is updated, so there are no conflicts. The web host already works this way (its outbox).
Bridgit needs a sync channel. Its package is `device_only` until that exists.

## Gateway registration needed (AlpacApps)

Register the resources `flora`, `flora_photos`, `flora_care_log` and `flora_location_history`:

- `list`/`get`: level 0.
- `create`: level 2 (staff). Idempotent on `id`. Accept `photo_data` (data URL), store it in
  Storage, and set `photo_url`.
- No `update`/`delete` for the three ledgers.

The page sends auth headers from `window.FLORA_AUTH` when the hosting site provides a staff session.

## Future hooks (designed, not built)

- **Reminder emails** to `flora.remind_email`:
  - problems: `flora_care_log.problem_flag`, or `flora.health_status = 'problem'`;
  - overdue watering: `next_water_due_on < today`.
  Needs a scheduled worker.
- **House cameras** file `camera_check` rows with `details.health`. The trigger updates
  `last_camera_check_at` and `last_camera_note`. Needs a camera job (cf. the
  Night Watchman for Plants portal's `ask_model` flow).
