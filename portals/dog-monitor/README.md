# Dog Monitor

Watches a dog through a phone, tablet or home cameras: what it is doing, meals and drinks, barking, and the
bowl. It reports samples, not continuous coverage, and says when it does not know.

## Layout

| Path | What it is |
|---|---|
| `package/applet.json` | The installable package (generated) |
| `package/page.json` | Its page at the default settings (generated) |
| `package/src/settings.mjs` | Every setting, once: schema, default, label, and which counts restart when it changes |
| `package/src/definition.mjs` | Watches, flows, tables, permissions, privacy |
| `package/src/topology.mjs` | The devices, worked out from the settings, and their diagram |
| `package/src/orchestration.mjs` | Each path: what starts it, steps, needs, failure, what is kept |
| `package/src/card.mjs`, `page.mjs` | The card on the device, and the page |
| `package/agent/dog-monitor.mjs` | The managing agent's client and command line |
| `package/editions/` | Earlier packages |

Edit `src/`, then:

```sh
node portals/dog-monitor/package/build.mjs
node --test portals/dog-monitor/package/*.test.mjs
java -jar validate-applet.jar portals/dog-monitor/package/applet.json
```

`page.test.mjs` needs `BRIDGIT_CLOUD_DIR` (a backend checkout) and skips without it. The validator is in the
authoring kit at `site-content/public/applets/authoring/` in the client repository.

## Managing agent

```sh
export BRIDGIT_URL=http://<host>:<port> BRIDGIT_KEY=<your key>
node package/agent/dog-monitor.mjs status
node package/agent/dog-monitor.mjs set '{"meal_deadline":"19:00"}'     # shows the effect, sends nothing
node package/agent/dog-monitor.mjs set '{"meal_deadline":"19:00"}' --intent "Later dinner" --review review.json --send
```

| Need | Command | API |
|---|---|---|
| Status, settings | `status`, `settings` | `GET /v1/applets/installed`, `…/{id}/data` |
| Devices, steps | `topology`, `how` | The same, with names from `GET /v1/lan-cameras` |
| Checks, moments, kept photos | `checks`, `moments`, `photos` | `GET …/{id}/tables/{checks\|moments\|photos}/rows` |
| Counted episodes | `episodes main`, `episodes audio` | `GET …/{id}/data/tallies/{watch}` |
| Change settings | `set … --send` | `GET …/{id}/development`, `POST …/{id}/update` |
| Pause, resume everything | `pause`, `resume` | `POST …/{id}/pause` |
| The page | `page --send` | `PUT /v1/applets/installed/pkg.dog-monitor/pages/dog-monitor` (cloud) |
| Older Pet monitor's readings | `native-history` | `GET /v1/applets/dog-monitor/history` |

A settings change and a page both wait for the owner; `awaiting_owner` is not done. The two watches are started and
stopped by the owner on the card.
