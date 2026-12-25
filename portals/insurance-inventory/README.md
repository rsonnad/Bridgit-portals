# Insurance inventory

Photograph your belongings, then have each photo read into a home-contents inventory with prices, grouped by category and
by room, and shared as a CSV. Built only from Bridgit's own card pieces, so the phone, the web portal and an
applet page all draw the same definition.

| Path | What |
|---|---|
| `package/src/design.mjs` | Source: settings, tables, the flow with its explanations, the device topology |
| `package/build.mjs` | The page, and the build: writes `package/applet.json` (`--check` only compares) |
| `package/flow.test.mjs` | Tests, run against `package/reference/flow-host.mjs`, a small model of the flow steps |

## Flow

`read` runs once per photo that isn't Done, when the owner taps Create inventory (up to 200 a tap).

| Step | Needs | Keeps | If it fails |
|---|---|---|---|
| `last`, `settings` | The settings | A `setup` row when a setting or the edition changed | The run ends; the photo stays New |
| `begin` | The photo's row | `tried_at` | As above |
| `look` | The saved photo, internet, a linked account, budget left | Nothing yet | The photo stays New with `tried_at`. `paid_cap`, `applet_budget` and `budget_reached` stop the whole batch; other errors go on to the next photo |
| `rec` or `rec_seen` | The items returned | One `items` row each, with the photo's room or else the room seen | The photo stays New |
| `mark` or `mark_seen` | The photo's row | `done`, item count, cost, model, room | The photo stays New and its items are already saved: the next reading adds them again, so delete the extras |

A failed paid call always ends its run on the phone, so a later step can't mark the photo as failed. That is why the try
is stamped first. `note_setup` writes a `setup` row on request.

## For a managing agent

`{id}` is the installed applet, from `GET /v1/applets/installed`.

| To | Call |
|---|---|
| Read settings, status and budget use | `GET /v1/applets/installed/{id}` |
| Change `room`, `items_per_photo`, `photo_reads_per_day` | `POST /v1/applets/installed/{id}/update` with the package source, `config` and `change`; it waits for approval |
| Change the spending limit | `GET` and `PUT /v1/applets/{id}/budget` |
| Read rows, history and batch outcomes | `GET /v1/applets/installed/{id}/data`, then each table's `rows_url` |
| Add, correct or delete a photo, item or setup row | `POST`, `PATCH`, `DELETE /v1/applets/installed/{id}/tables/{table}/rows[/{row}]` |
| Read a photo a second time | `PATCH` its `photos` row with `{"set":{"status":"new"}}` and delete its old items |
| Export everything with photos | `GET /v1/applets/installed/{id}/data/export?format=zip` |
| Run `note_setup`, or `read` for one photo | `workflow.run` through `POST /v2/call`, with the ids in the applet's `flows` |
| Pause, resume, remove | `POST …/pause`, `DELETE /v1/applets/installed/{id}` |

Photo size, lens, the room buttons and the 200-photo batch are fixed values in the package: the card format takes no
settings there. Change them with a new edition through the same update call. Taking photos and opening the
share sheet need the owner at the device.

## Limits

- Prices are per item and totals don't multiply by quantity: flows can't do arithmetic.
- Rooms are free text. "Kitchen" and "kitchen" are two groups; the room buttons use lower case, as the service does.
- 1000 photos and 1000 items, the most a portal table holds. After that the oldest go.

## Check

```sh
node portals/insurance-inventory/package/build.mjs --check
node --test portals/insurance-inventory/package/flow.test.mjs
node catalog.mjs
```
