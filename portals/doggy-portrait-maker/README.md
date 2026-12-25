# Doggy Portrait Maker

Takes a photo of the dog, checks that the dog is in it, and paints a portrait in a chosen style.

| Part | Runs on | Does |
|---|---|---|
| `package/applet.json` | The camera phone (Bridgit) | Style buttons, photo, dog check, list of photos waiting |
| `package/page.json` | Web, portal or Muse Space | Photos and progress, read only |
| `service/` | A home computer that stays on | Runs the flow, paints, keeps the portraits, serves the page and the agent API |

Nothing starts by itself, and the camera stream is never read.

## Run the studio

Needs Node 24 or newer, and ffmpeg for crops, small copies and photo effects. There are no packages to install.

```sh
node service/main.mjs access add "My laptop" --manage   # prints an access key once
node service/main.mjs serve --port 8790                  # add --host <address> to reach it from other devices
```

Open the address, enter the key, and follow **To do**. The phone needs an agent key with these permissions: Camera, Decisions (Jev), Find and crop in photos, and Install applets. House cameras also need the local camera permission (`lan_camera`). Portraits, settings and keys are kept in `~/.local/share/doggy-portrait-maker` (or `DOGGY_PORTRAITS_DIR`).

The studio speaks plain HTTP. Keep it on your own network or tailnet.

## Painters

| Painter | Gets the photo | Costs |
|---|---|---|
| `bridgit` (default) | No. It paints from the dog's description and what the phone's check saw | The Bridgit account's image allowance, 40 a month |
| `service` | Yes | What your OpenAI-compatible image service charges |
| `effects` | Yes, on the studio computer only | Nothing. These are photo effects, not paintings |

## For agents

`GET /v1` with `Authorization: Bearer <access key>` lists every operation, its parameters and the errors. `GET /v1/config` returns every setting with its label, default, limits and current value; `PATCH /v1/config` changes any of them. Phone settings, spending limits and data are on the phone's own API (`/v1/applets/installed/...`).

```sh
curl -H "Authorization: Bearer $KEY" -d '{"style":"pencil"}' http://localhost:8790/v1/portraits
```

## Tests

```sh
node --test portals/doggy-portrait-maker/package/flow.test.mjs
node --test 'portals/doggy-portrait-maker/service/test/*.test.mjs'
```
