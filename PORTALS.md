# Bridgit portals

Installable packages. "Runs on" lists the Bridgit 4.x clients that run the package today; the note in its `portal.json` says why when none does.
"Hosted services" are the calls the package declares. "Cloud off" is what its main function does without them.

| Portal | ID | Portal version | Package version | Runs on | Hosted services | Cloud off | Budget |
|---|---|---|---|---|---|---|---|
| [A Sorta Fairytale About Me](portals/a-sorta-fairytale-about-me/package/applet.json) | a-sorta-fairytale-about-me | [0.3.0](portals/a-sorta-fairytale-about-me/CHANGELOG.md) | 1.4.0 | None yet | Story model (GLM 5.3 Flash through OpenRouter); Nearby Places and Air Quality (coordinates); Narration (Cloudflare Aura 2); Illustration (Azure GPT Image 2.5 Sunburst) | No. The story, narration, picture and place context come from hosted services. | $2 a day, $10 a month |
| [Chef’s Helper](portals/chef-helper/package/applet.json) | chef-helper | [0.3.0](portals/chef-helper/CHANGELOG.md) | 1.1.0 | None yet | Kitchen analysis (GLM 5.3 Flash through OpenRouter) | No. Kitchen analysis is a hosted call. | $1 a day, $10 a month |
| [Dog Monitor](portals/dog-monitor/package/applet.json) | dog-monitor | [0.3.0](portals/dog-monitor/CHANGELOG.md) | 2.1.0 | None yet | Photo and sound checks (Clef) | No. Photo and sound checks are hosted calls. | $1 a day, $10 a month |
| [Doggy Portrait Maker](portals/doggy-portrait-maker/package/applet.json) | doggy-portrait-maker | [0.3.0](portals/doggy-portrait-maker/CHANGELOG.md) | 1.1.0 | None yet | Dog-visible check on each tap (Clef) | No. Each tap needs the hosted check. | $0.50 a day, $5 a month |
| [Doorstep Greetings & Packages](portals/doorstep-greetings-packages/package/applet.json) | doorstep-greetings-packages | [0.3.1](portals/doorstep-greetings-packages/CHANGELOG.md) | 1.1.1 | None yet | Package and visitor check when the picture changes (Clef); Visitor photos on the portal page, kept 90 days, only with Keep visitor photos on (off by default) | No. Telling a package or a visitor apart is a hosted check. | $1 a day, $10 a month |
| [Event Registry](portals/event-registry/package/applet.json) | event-registry | [0.3.0](portals/event-registry/CHANGELOG.md) | 1.1.0 | None yet | Account event registry (reads, and changes the owner approves); Shared backend for proposals, checks and settings | No. The registry lives in the account service. Devices keep their own event queues while offline. | none declared |
| [Exercise check](portals/exercise-check/package/applet.json) | exercise-check | [0.3.0](portals/exercise-check/CHANGELOG.md) | 1.3.0 | None yet | Judge's second opinion (hosted text judgment, summary numbers only); Optional private web portal (scores kept 30 days) | Partly. Body tracking and the workout table are on the device; the judge's opinion and the web portal need the cloud. | $1 a day, $10 a month |
| [Front Door Monitor](portals/front-door-monitor/package/applet.json) | front-door-monitor | [0.1.0](portals/front-door-monitor/CHANGELOG.md) | 1.0.0 | None yet | Optional: a look at a changed camera picture (Clef), sent by the house service and off until the owner sets it up | Partly. UniFi Protect detections, live view, history, greeting and phone notices stay in the house. Counting vehicles, and packages where the camera can't recognise them, need the vision service. | none declared |
| [Insurance inventory](portals/insurance-inventory/package/applet.json) | insurance-inventory | [0.3.0](portals/insurance-inventory/CHANGELOG.md) | 3.1.0 | None yet | Appraisal (Gemini 3.8 Flash through OpenRouter) | No. Appraisal is a hosted call. Saved photos and item records stay on the device. | $1 a day, $10 a month |
| [Kitchen cleanliness monitor](portals/kitchen-cleanliness/package/applet.json) | kitchen-cleanliness | [0.2.2](portals/kitchen-cleanliness/CHANGELOG.md) | 1.3.6 | None yet | Cleanliness rating (Clef); Finding items left out (Gemini 3.1 Flash-Lite through OpenRouter); Optional private web portal (face photos, face fingerprints and sighting times, kept 30 days) | No. The cleanliness rating is a hosted check. | $1 a day, $10 a month |
| [Night Watchman for Plants](portals/night-watchman-for-plants/package/applet.json) | night-watchman-for-plants | [0.4.0](portals/night-watchman-for-plants/CHANGELOG.md) | 2.0.0 | None yet | Plant and animal check (Clef) | No. Plant and animal checks are hosted calls. | $1 a day, $10 a month |
| [Shared Board](portals/shared-board/package/applet.json) | shared-board | [0.2.0](portals/shared-board/CHANGELOG.md) | 2.0.0 | None yet | Shared notes, changes, video and audio in the owner's Bridgit account (record journal) | Partly. A change made offline is kept in the browser and sent later. Devices can't see each other's changes until then. | none declared |

## Layout entries

These are website layout entries, not installable packages.

| Entry | ID | Portal version | Version | What it is |
|---|---|---|---|---|
| [Pet monitor](portals/dog/definition.json) | dog | [0.2.1](portals/dog/CHANGELOG.md) | Unversioned | Website layout entry for the earlier Pet monitor, not an installable package. |
