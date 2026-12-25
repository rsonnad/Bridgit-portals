# Exercise check

Move for 20 to 60 seconds in front of an Android phone or tablet. It tracks 33
body points on the device, counts your moves and checks them against a routine.

| Path | What |
|---|---|
| `package/src/card.html` | Source of the card: a measuring engine (first script) and the page (second) |
| `package/card.html` | Built: the source, compacted to fit the size limit |
| `package/build.mjs` | Declares the flow, devices, verdicts, moves, tables and agent calls; writes `applet.json` |
| `package/applet.json` | The built `bridgit-template/1` package |
| `package/flow.test.mjs` | Engine, verdict and whole-flow tests against a simulated phone |
| `test/card.browser.mjs` | The built card in headless Chromium, at 320, 412 and 768 px |

```sh
node portals/exercise-check/package/build.mjs
node --test portals/exercise-check/package/flow.test.mjs
CHROME=/path/to/chrome-headless-shell node portals/exercise-check/test/card.browser.mjs
```

`package/` may hold only those four files: Bridgit's export check refuses others.

## Records

- `settings`: one `settings` row (empty columns use the package values) and one row per `routine`.
- `checks`: one row per check, with state, verdict, evidence and step log. An agent
  asks for a check by adding a row with state `requested`; only the owner's tap opens the camera.
- `workouts`: one summary per camera check, copied to the web portal if the owner turns it on.

The agent calls, with examples, are in the package at `ui.card.data.api` and in the card's Setup tab.

## Known limit

Bridgit for Android currently refuses `POST /v1/camera/pose/start` from a card
(`viewfinder_required`). Until that changes, a camera check ends at step 3 and
the card offers to log the workout without the camera, marked “You logged it”.
