# Kitchen Cleaning Monitor

Watches the kitchen with a Tapo camera, rates the counters, sink, stove and floor, says what needs cleaning, and keeps a history of checks with pictures.

| Part | Where | What it does |
|---|---|---|
| House service (`service/`) | An always-on Linux computer on the home network | Connects to the camera, runs the checks, keeps the history, serves the page and the REST API |
| Portal page (`web/index.html`) | Served by the house service | Now, History and Setup |
| Bridgit package (`package/`) | A phone | The same portal as a card, and notices when the kitchen needs cleaning |

Until a camera is added everything runs, the page says "No camera yet", and the service looks for a Tapo camera on the network every five minutes. Adding the camera is then the only step: checks start by themselves.

## Install

Needs Node.js 22.13 or newer and ffmpeg.

```sh
sudo service/deploy/install.sh 127.0.0.1:8788 <this computer's home address>:8788
sudo kitchen-monitor access add "<your name>" --configure    # shown once
sudo kitchen-monitor set vision.url '"https://…"'            # a service that speaks the Clef decision format
sudo kitchen-monitor secret set vision_token                 # paste the token, then Ctrl-D
sudo kitchen-monitor check                                   # tries every part, also without a camera
```

The page is plain HTTP, for the home network or a VPN. Don't publish it on the internet.
Run the installer again to update, or with `--rollback` to go back. The service starts at boot and restarts after a failure.
Searching for the camera sends broadcast questions from random UDP ports. If a firewall drops the answers, add the camera by its address.

## Add the camera

1. Add it in the Tapo app, on the house Wi-Fi. Give it a fixed address in the router if you can.
2. In the Tapo app: the camera's settings, Advanced settings, **Camera Account**. Make a user name and password. This is not the TP-Link sign-in.
3. On the page: **Setup, Camera, Find cameras**, enter the Camera Account, **Test and add**. Or `sudo kitchen-monitor camera add <address> <user>`, or `PUT /v1/camera`.

Any Tapo model that offers RTSP works, fixed or pan and tilt: the service uses the standard `stream1` on port 554, and ONVIF on port 2020 only to read the model. Most battery cameras can't stream. If a dual-lens model needs another stream, set `stream`.

## How a check works

schedule → picture → compare with the last one (free) → ask the vision service (only if it changed or the answer is old, at most the hourly limit) → verdict → history → notice

- The kitchen is as clean as its worst area. An area out of view, or an answer the model isn't sure of, doesn't count.
- Someone in view means the kitchen is in use: no verdict, and the picture isn't kept.
- A notice follows when it stays dirty (10 minutes by default), then at most every 3 hours, and in the evening if it was never clean that day.

`GET /v1/how` and the end of Setup show the devices, the steps and how the last check went.

## For agents

`GET /v1` with a key lists every operation, parameter and setting. Everything the portal can change goes through these same operations.
Passwords and tokens can be set but never read. `kitchen-monitor access add <name>` makes a key that can only look.

## Phone

Add a connection of the type "Any JSON webhook" to `http://<house computer>:8788/v1/bridge` with a view or configure key as its bearer token, then install `package/applet.json` and choose that connection.
Version 1, which used a phone's own camera and could spot people, is kept in `package/editions/1.3.5`.

## Develop

```sh
node portals/kitchen-cleanliness/package/build.mjs                 # after any change in package/src or service/lib/ops.mjs
node --test portals/kitchen-cleanliness/package/*.test.mjs portals/kitchen-cleanliness/service/test/*.test.mjs
node portals/kitchen-cleanliness/service/test/demo.mjs             # the whole monitor with a stand-in camera
```

The tests use a stand-in Tapo camera (H.264 over RTSP, ONVIF, discovery). The browser test runs when Playwright is there; see `service/test/portal.test.mjs`.
