# A Sorta Fairytale About Me

Film your surroundings, take a portrait, and hear a one-minute fairy tale about yourself, read aloud with an
illustration. Everything runs from one card on one Android phone or tablet; the model, voice, picture and place
services are reached through Bridgit Cloud.

## Files

- `package/src/definition.mjs`: the steps, device map, settings and agent functions. Change these here only.
- `package/src/settings.js`: checks a setting and decides which value applies.
- `package/src/engine.js`: runs the declared steps.
- `package/src/app.js`, `template.html`, `card.css`: the card.
- `package/build.mjs`: writes `card.html` and `applet.json`; fails over the platform's size limits.
- `package/fixture.mjs`: the test page and a device that keeps real table rows.

## Build and test

```sh
node portals/a-sorta-fairytale-about-me/package/build.mjs
node --test portals/a-sorta-fairytale-about-me/package/
```

## Settings for a managing agent

The `settings` table holds one row. An empty column uses the value approved at install, then the package default.

```
GET   /v1/applets/installed/{id}/tables/settings/rows
POST  /v1/applets/installed/{id}/tables/settings/rows        {"row":{"video_seconds":12}}   first time, or to replace all
PATCH /v1/applets/installed/{id}/tables/settings/rows/{row}  {"set":{"narrate":false}}      change some; null clears one
```

The table checks types and choices. Number ranges are checked by the card: an out-of-range value is ignored and
reported in Setup and `get_config`. `set_config`, available while the applet is open, checks everything first.
Settings apply to the next tale. `runs` and `stories` are read the same way.
