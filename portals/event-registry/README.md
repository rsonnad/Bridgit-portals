# Event Registry

Shows and manages what your applets and devices tell each other: event types, groups, endpoints (who sends and
receives), subscriptions (who hears what) and recent activity. An "event" here is a message such as
`door.opened@1`, not a party; there is no guest list.

## Layout

| Path | What |
|---|---|
| `package/src/registry.js` | Rules: checks an item, works out routes, problems and the effect of a change |
| `package/src/flow.js` | The flows and the device topology as data, and the runner that follows them |
| `package/src/applet.js` | The applet's API and settings |
| `package/src/host-web.js`, `host-bridgit.js` | Network: the owner's session, and the phone |
| `package/src/app.js`, `card.js`, `ui.js` | The web page and the phone card |
| `agent/registry.mjs` | The same API for the managing agent |
| `web/`, `package/card.html`, `package/orchestration.json`, `package/applet.json` | Built by `package/build.mjs` |
| `package/page.json` | A `bridgit-page/1` page of saved checks and changes |

## For the managing agent

```sh
export BRIDGIT_SESSION_FILE=~/.config/bridgit/session   # a session the owner authorized; never printed
node portals/event-registry/agent/registry.mjs status
node portals/event-registry/agent/registry.mjs plan put types door.opened@1 '{"fields":{"room":"string"},"example":{"room":"hall"}}'
node portals/event-registry/agent/registry.mjs propose put types door.opened@1 '{"fields":{"room":"string"},"example":{"room":"hall"}}' --reason "The door sensor"
node portals/event-registry/agent/registry.mjs show <uid>                  # show the owner this
node portals/event-registry/agent/registry.mjs approve <uid> --code <code> # only after the owner says yes
node portals/event-registry/agent/registry.mjs set refresh_seconds 300
```

`help` lists every command and `describe` prints the flows, topology, settings and limits. The code covers one change
and its effect. If either changes, it stops working and the owner looks again.

An ordinary agent key cannot read or change the registry. That is the account service's rule. In the page, the same
API is `window.EventRegistry`.

## Saved records

With shared mode on for this applet on one device, `registry_changes`, `registry_checks` and `registry_settings` are
kept in the account's shared backend. Without it, the registry still works, and the page says that settings and history
are not saved.

## Tests

```sh
node portals/event-registry/package/build.mjs
node --test portals/event-registry/package/flow.test.mjs
CHROME=<headless chromium> node --test portals/event-registry/package/web.test.mjs
TMPDIR=~/tmp BRIDGIT_CLOUD_DIR=<backend checkout with the shared applet backend> node --test portals/event-registry/package/e2e.test.mjs
```

The last one runs the real account service with signed devices. It also compares every planned result with what the
service does.
