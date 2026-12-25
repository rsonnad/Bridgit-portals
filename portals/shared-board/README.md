# Shared Board

One notice board for a household: notes with video and audio that anyone on the board can correct, remove and bring
back, the same on every device signed in to the account and for the people the owner invites.

## Parts

| Part | Where | What it is |
|---|---|---|
| Board page | `web/index.html` | The full board in any browser: Board, History and Setup |
| Package | `package/applet.json` | The Bridgit applet: tables, permissions, settings, flows, devices and a view-only card |
| Activity page | `agent/page.json` | A `bridgit-page/1` page the Android app draws |
| Agent API | `agent/board.mjs` | The same board as a Node module and a command line |

`node portals/shared-board/package/build.mjs` builds the first three from `package/src/`.

| Source | What it holds |
|---|---|
| `tables.json` | The three append-only tables |
| `flows.json`, `flows.js` | The flows, and the runner that executes them |
| `topology.json`, `topology.js` | The devices and connections, and their drawing |
| `settings.js` | Every setting, with its limits and default |
| `store.js` | The board: folding changes, clashes, and one handler for each flow step |
| `host-records.js` | The account's record journal, `/v1/records` |
| `app.js`, `boot.js`, `board.css`, `template.html` | The page |

## How it stores things

The record journal only accepts new rows, so the board never edits one. `board_notes` and `board_media` hold what was
added; `board_changes` holds every edit, move, removal, restore and setting. The board is the notes with the changes
applied in order, and the history is the same rows read as a list.

Each change says which change its writer had last seen. Two people who edit the same note apart both keep their
text: every device shows the same version and offers the other.

## For a managing agent

Ask the owner to invite the agent's own account as an editor, then:

```sh
export BOARD_SESSION=…            # that account's session token
node portals/shared-board/agent/board.mjs describe
node portals/shared-board/agent/board.mjs add --title "Load-in" --body "Truck at 4pm"
node portals/shared-board/agent/board.mjs set board_name="Crew board" refresh_s=60
node portals/shared-board/agent/board.mjs help
```

Every command prints JSON. The exit code is 1 when a change was refused and 2 when it is waiting to be sent.

## Tests

```sh
node --test portals/shared-board/package/flow.test.mjs
BOARD_CHROME=<chrome> node --test portals/shared-board/package/ui.test.mjs
BRIDGIT_CLOUD_DIR=<cloud service checkout> node --test portals/shared-board/package/e2e.test.mjs
```

The first needs nothing. The second runs the page in a real browser. The third runs the board against the real
service in Miniflare, with a linked device, a second person and a 30 MB video. Both skip when their variable is unset.
