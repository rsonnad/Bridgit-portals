# Chef’s Helper

Photograph your fridge, cupboards and spices, choose your cooking goals, and prop the phone
facing the worktop. While you cook, it checks the worktop every 10 seconds and now and then
says a useful tip. Sessions end after an hour. Cooking frames are never saved, and no
microphone is used.

## How it works

Four flows run in Bridgit’s workflow engine on the cooking phone, with the page open or closed.

| Flow | Starts | Does |
|---|---|---|
| `read` | You tap Read kitchen photos | Lists the ingredients in each unread photo |
| `queue` | Every 30 s, while a photo is queued | The same, for photos asked for from another device or by an agent |
| `watch` | Every 10 s, during a session | Takes a frame, has it looked at, writes down what it saw and may say a tip |
| `close` | Every 60 s, while an expired session is open | Ends a session nobody stopped |

| Device | Needed | Part |
|---|---|---|
| Cooking phone | Yes | Flows, camera, tables. Speaker is optional: tips are also written |
| Kitchen analysis (hosted) | Yes | Looks at photos and frames |
| Portal copy (your account) | No | Lets your other devices see and change things |
| Another device | No | Any signed-in browser |
| Your agent | No | Sets up, reads and steers |

`package/orchestration.json` and `package/topology.json` hold the full declarations: every step,
where it runs, what it needs, what a failure does, and how the devices connect. They are written
from the same source as the package’s flows, and the page draws them live.

## Files

- `package/src/orchestration.js`, `topology.js`: the two declarations, and the check of what is available now.
- `package/src/session.js`: reads the tables and says where the work stands.
- `package/src/store.js`: the actions (configure, start, stop, mute, read, correct).
- `package/src/host-bridgit.js`, `host-web.js`: the cooking phone, and any other signed-in device.
- `package/src/app.js`, `template.html`, `chef.css`: the page.
- `package/src/package.base.json`: the rest of the package definition.
- `package/build.mjs`: writes `applet.json`, the two declarations and `web/index.html`. Edit the sources, not these.
- `package/agent/chef-agent.mjs`: the agent client and command line.
- `package/reference/phone.mjs`: a reference of the phone’s engine and APIs, for the tests.

## For agents

```sh
BRIDGIT_URL=… BRIDGIT_KEY=… node portals/chef-helper/package/agent/chef-agent.mjs state
… chef-agent.mjs configure '{"goals":["more protein"],"camera":"rear"}'
… chef-agent.mjs start
```

Run it without a command for the list. The key needs `applet_install`. Pausing works for an applet
the same agent installed.

## Tests

```sh
node portals/chef-helper/package/build.mjs
node --test portals/chef-helper/package/*.test.mjs
```

The page test needs a browser: set `PLAYWRIGHT_MODULE` and `CHROME_EXECUTABLE`, or it skips.
