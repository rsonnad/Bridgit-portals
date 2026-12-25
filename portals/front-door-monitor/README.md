# Front Door Monitor

Watches the front porch and the driveway with the house's own cameras. It records packages, people at the door and
vehicles arriving and leaving, greets visitors aloud, sends notices and keeps a history with photos. It is a working
version of the [Doorstep Greetings & Packages](../doorstep-greetings-packages/package/applet.json) example that runs
on a computer in the house instead of on a phone.

| Part | Where | What it is |
|---|---|---|
| House service | `service/` | Node.js, no packages to install. Cameras, detection, history, greeting, notifications, REST API |
| Web page | `web/index.html` | Now, History and Setup, served by the house service |
| Bridgit applet | `package/applet.json` | The same screens as a card, plus phone notices, through a connection to the house service |

Both screens are built from `package/src/` with `node portals/front-door-monitor/package/build.mjs`.

## Cameras

Each camera has a job. The **front porch** camera watches packages and people. The **driveway** camera watches
vehicles. Until there is a driveway camera, the porch camera reports the vehicles it can see, marked "partial view".
When a driveway camera is added in Setup it takes over vehicles, without a restart. If it is switched off, the porch
camera covers for it again.

A picture comes from a [go2rtc](https://github.com/AlexxIT/go2rtc) stream or straight from the camera over RTSP.

## Detection

1. **UniFi Protect** (optional): what the cameras recognise themselves. Stays in the house.
2. **Vision service** (optional): a Clef decision endpoint. A free check in the house compares pictures; only a changed
   one is sent, at most 30 an hour unless changed in Setup.

Either is enough. With both, a Protect detection triggers an immediate look. A package or vehicle count changes only
when two looks agree.

## Install

Needs Linux with systemd, Node.js 22.13 or newer and ffmpeg.

```sh
sudo portals/front-door-monitor/service/deploy/install.sh    # also updates; undoes itself if the new version doesn't start
front-door-monitor import site.json                          # optional: see service/deploy/site.example.json
front-door-monitor access add "My phone" --configure         # prints an access key once
front-door-monitor check                                     # tries every camera and detector
```

Open `http://<address>:8787`. The service listens on the machine itself and, when Tailscale is running, on its VPN
address. To change that, edit `/etc/front-door-monitor.env`. The page is plain http, so keep it on the VPN.

`install.sh rollback` goes back one version. Settings, history and photos are in `/var/lib/front-door-monitor`.

### On the phone

1. In Bridgit, add a connection of type "Any JSON webhook" to `http://<VPN address>:8787/v1/bridge`, allow the private
   network, and set the header `Authorization: Bearer <access key>`.
2. Install `package/applet.json` and give it that connection's id.

The phone allows 60 requests an hour to a connection. The check for notices uses 12 of them by default.

## For agents

`GET /v1` with an access key lists every operation, parameter, setting and default. The main ones:

| Request | What it does |
|---|---|
| `GET /v1/status` | Cameras, what covers each job, packages waiting, detector health, what is left to set up |
| `GET /v1/events?kind=&camera=&waiting=&since=&until=&limit=&cursor=` | Event history |
| `GET /v1/cameras/{id}/frame.jpeg`, `GET /v1/events/{id}/photo.jpeg` | Current picture, event photo |
| `GET /v1/config`, `PATCH /v1/config` | Settings. Send `{"set": {…}, "if_revision": n}` |
| `POST`, `PATCH`, `DELETE /v1/cameras…` | Add, assign and remove cameras |
| `PUT /v1/secrets/{name}` | Set a credential. Credentials are never returned |

A key made without `--configure` can look but not change anything.

## Privacy

Visitor photos are off by default. Events are kept 90 days, at most 5,000. Pictures leave the house only when the vision
service is set up. A JSON notification contains the event but no picture.

## Tests

```sh
node --test portals/front-door-monitor/service/test/ portals/front-door-monitor/package/flow.test.mjs
CHROME=/path/to/chrome-headless-shell node --test portals/front-door-monitor/package/web.test.mjs
sudo portals/front-door-monitor/service/test/install.sh      # the installer, in a private mount namespace
```
