# Flora — Plant Care (portal)

People walking around the house with phones record what they see and do for
the houseplants: a photo and a note, in seconds, one-handed. The system
handles identification, the **Prescription for Care** and reminders.
Product rules: [PROMPT.md](PROMPT.md).

## Layout

| Path | What |
|---|---|
| `portal.json`, `CHANGELOG.md` | Catalog entry (portal version 0.1.0, package 1.0.0) |
| `package/applet.json` | bridgit-template/1 package, **built**: four append-only tables, permissions, card asset + SHA-256 |
| `package/card.html` | The Bridgit card, **built** (Bridgit host adapter) |
| `package/src/` | Source: `store.js` (records + fold), `prescription.js`, `diagrams.js`, `app.js` (UI), `host-bridgit.js`, `host-web.js`, `flora.css`, `template.html` |
| `package/build.mjs` | Builds card.html, applet.json, web/index.html; `--alpacapps <repo>` also updates the temporary web host |
| `package/flow.test.mjs` | Unit tests (`node --test portals/flora/package/flow.test.mjs`) |
| `package/web.test.mjs` | Browser tests: web build (gateway down / fake gateway) and Bridgit card (simulated phone). `CHROME=<headless chromium> node …` |
| `web/index.html` | Same UI with the web adapter (preview from the repo; photos from `../data/img/`) |
| `data/plants.json` | The 12 seed plants: photos, tentative IDs, prescriptions, light notes, GLM Flash headlines, Learn More content |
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
  `reassess_requested`, `checked`, `prescription` (`details.text` + `details.previous`), `identified`,
  `light_note`, `settings`, `camera_check`.
- `flora_location_history`: every space change.

On the device, current state is a fold over the seed and the ledger (`Flora.fold`).
The same rows arrive from any device in any order and give the same state.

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
