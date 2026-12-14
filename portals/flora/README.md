# Plant Care (portal id `flora`)

People walking around the house with phones record what they see and do for
the houseplants: a photo and a note, in seconds, one-handed. The system does
identification, the **Prescription for Care** and (later) reminders.
Product rules: [PROMPT.md](PROMPT.md).

## Layout

| Path | What |
|---|---|
| `portal.json`, `CHANGELOG.md` | Catalog entry (portal 0.1.0, package 1.0.0) |
| `package/applet.json` | `bridgit-template/1` package, **built**: three append-only tables (Bridgit's limit), permissions, card asset + SHA-256 |
| `package/card.html` | The Bridgit card, **built** (Bridgit host adapter) |
| `package/page.json` | The portal page (`bridgit-page/1`): care log, newest photos, moves |
| `package/src/` | Source: `store.js` (records + fold), `prescription.js`, `diagrams.js`, `app.js` (UI), `host-bridgit.js`, `host-web.js`, `flora.css`, `template.html` |
| `package/build.mjs` | Builds card.html, applet.json and web/index.html; `--alpacapps <repo>` also updates the temporary web host |
| `package/flow.test.mjs` | Data-layer tests (fold, prescriptions, seed content) |
| `package/host.test.mjs` | Host adapter tests (read-back before "saved", insert-only, package/card hash) |
| `web/index.html` | The same UI with the web adapter (preview: serve `portals/flora/` and open `/web/`) |
| `data/plants.json` | The 12 seed plants: stable ids, photos, tentative IDs, prescriptions, light notes, GLM Flash headlines, Learn More content |
| `data/spaces.json` | The live `spaces` list + the room order |
| `data/img/` | Amber Coleman's photos 2665–2676 |
| `sql/flora-cloud.sql` | Cloud store (Supabase) changes: columns, triggers that keep `flora` current, insert-only policies, stable seed ids |
| `sql/flora-device.sql` | On-device SQLite shapes (same tables), append-only triggers, sync bookkeeping |

After any change:

```sh
node portals/flora/package/build.mjs
node --test portals/flora/package/*.test.mjs
node catalog.mjs --write && node catalog.mjs
```

To check the cloud records adapter against the real Feedback Worker (local D1 and R2 through Miniflare), run `portals/flora/package/cloud.integration.mjs` from a bridgit-cloud checkout that has the record journal; the file's first lines give the command.

## Records (append-only)

Clients only **insert**; every id is a UUID made on the device.

- `flora`: one creation row per plant. In the cloud it also holds current state, kept by triggers.
- `flora_photos`: every photo ever added. Timelapse source; ▶ appears at 3+ frames.
- `flora_care_log`: the ledger. `note`, `problem` (problem_flag + photo), `photo`, `watered`,
  `reassess_requested`, `checked` (photo-look labels and findings), `prescription`
  (`details.text`, `details.previous`), `identified`, `light_note`, `settings`, `camera_check`.
- `flora_location_history`: every room change. A move clears the light note (logged) and re-composes the prescription.
  On a Bridgit phone (3 tables per applet) a move is stored as a `flora_care_log` row with action `moved` and
  `details {from_space_id, to_space_id}`; `host-bridgit.js` translates both ways, so the data model is the same.

On the device, current state is a fold over the seed and the ledger (`Flora.fold`), so rows
from any device in any order give the same state.

## Host adapter (the only host-specific code)

`Host` = `{ load, insert, statusLine, capture | fromFile, src, assess, who }`.

- `host-bridgit.js`: storage in the declared tables (`/v1/applet/tables/<t>/rows`), photos with
  `/v1/camera/snapshot` and `/v1/captures/<id>`, photo look with `/v1/images/find` (cloud).
  "Saved" only after the row is read back from the phone's table.
- `host-web.js`: storage through the AlpacApps API gateway with a localStorage outbox.
  "Saved to the shared backend ✓" only after `create` and a read-back `get`; otherwise
  "Kept on this phone only — not saved to the shared backend (…)". No photo assessor on the
  web host, so "Reassessment requested" stays visible there.

The Bridgit API shapes above are taken from other portals' cards in this repo; none has been
tried on a phone for this applet yet.

## Sync design (device → cloud)

Insert-only by UUID: send unsynced rows in table order (`flora`, `flora_photos`,
`flora_location_history`, `flora_care_log`); the cloud does `INSERT … ON CONFLICT (id) DO NOTHING`;
the device reads each row back and records it in `flora_sync`; pulls merge newer rows by id.
Nothing is updated, so nothing conflicts. Bridgit needs a sync channel for this; the package is
`device_only` until then.

## Gateway registration needed (AlpacApps)

Run the FLORA sections of alpacapps `supabase-migrations.sql`, then `sql/flora-cloud.sql`
(checked on BlackbookPro16 against a local Postgres with that schema, run twice). Then register
`flora`, `flora_photos`, `flora_care_log` and `flora_location_history` in the API gateway:

- `list`/`get`: level 0.
- `create`: level 2 (staff), idempotent on `id`; accept `photo_data` (data URL), store it in
  Storage and set `photo_url`.
- No `update`/`delete`.

The web page sends auth headers from `window.FLORA_AUTH` when the hosting site has a staff session.

## Future hooks (designed, not built)

- **Reminder emails** to `flora.remind_email` for problems (`problem_flag`, `health_status = 'problem'`)
  and overdue watering (`next_water_due_on < today`). Needs a scheduled worker.
- **House cameras** file `camera_check` rows; the trigger updates `last_camera_check_at` and
  `last_camera_note`. Night Watchman for Plants' `ask_model` flow is the model for the job.
