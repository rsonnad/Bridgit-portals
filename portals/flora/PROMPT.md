# Prompt for Claude (Opus) — Flora / Plant Care as a Bridgit applet

You are reviewing and implementing **Flora — Plant Care** as a **Bridgit applet**.
Read this whole prompt, review the current prototype, then implement the applet
version. Commit checkpoints as you go and write a RESULT.md at the end.

## Where things stand

- Prototype (web, temporary host): https://alpacaplayhouse.com/flora/plantcare/
  Source: `flora/plantcare/index.html` in the `rsonnad/alpacapps` repo
  (local clone `~/workspace/alpacapps`). The Flora landing page is `flora/index.html`.
- Data model (already in the repo, `supabase-migrations.sql`, FLORA section):
  `flora` (one row per plant: name/species optional, photo, `space_id` → `spaces`,
  health_status, water_frequency, last/next watered, problem_notes, care_notes,
  `prescription`, `light_note`, remind_email, camera fields),
  `flora_location_history` (every space change), `flora_care_log`
  (watered / note / symptom-problem with photo / photo / camera_check entries;
  `problem_flag` drives problem reminders). API resource spec: `flora` in `API.md`.
- Seed content: 12 plants photographed by Amber Coleman at Alpaca Playhouse
  (photos `flora/plantcare/img/2665.jpg`–`2676.jpg`, tentative IDs + a
  Prescription for Care each, in `flora/plantcare/plants.json`).
- Known gap: the live AlpacApps API gateway does not yet know the `flora`
  resource ("Unknown resource: flora") — the migration must be run and the
  resource registered before server saves land. Do not present any save as
  working until you have read it back from the shared backend.
- Eventual home: **the Bridgit app** — this applet will run inside the new
  Bridgit 4.x client as a portal/applet. The web prototype at the URL above is
  the stand-in until that portal works. Design the applet so its UI and data
  layer port to Bridgit 4.x without a rewrite: keep the plant/care-log model
  exactly as above, and isolate host-specific code (photo capture, storage,
  notifications) behind one small adapter.

## The product, in one paragraph

People walking around a house with phones look after houseplants. The whole
design goal is to get them to record what they see and do, with near-zero
friction: a photo and a note, in seconds, one-handed. Everything else —
identification, the Prescription for Care, reminders — is done by the system
from those photos and notes.

## Non-negotiable UX rules

1. **Photo first. Nobody has to name a plant.** The main call to action is a
   big **"Add Plant Photo"** button (sticky, thumb-reachable). Taking the photo
   creates the plant. Identification (species, common name) is the system's
   job, from the photo — never a required field for the person.
2. **Mobile-first, walking-around use.** Single column, large touch targets
   (≥48px), 16px+ inputs, camera capture (`capture="environment"`), sticky
   bottom CTA, works one-handed, loads fast on house Wi-Fi. Desktop is the
   afterthought.
3. **Care notes at the top, stupidly easy.** A quick care-note box sits at the
   top of the page/applet (pick plant → type → save), and again at the top of
   each plant's card. Getting people to actually write care notes is the goal;
   any friction here is a defect.
4. **Adding a photo to an existing plant is always one tap away** on its card,
   and **a new photo triggers a reassessment of that plant's Prescription for
   Care** (re-identify if needed, re-check health/symptoms from the new photo,
   update the prescription, keep the old prescription's history in the care log).
5. **"Prescription for Care"** is the exact name of the care plan, shown
   directly under the plant's name/photo. It is specific to that plant and its
   space/light, not generic species text.
6. **Space** is a dropdown ordered by the rooms plants actually live in first:
   Dining Room, Living Room, Kitchen, Master (Master Pasture Suite),
   Master Bathroom, Skyloft, Skyloft Balcony — then all other spaces
   alphabetically. Space IDs come from the live `spaces` table. Changing the
   space moves the plant and writes a `flora_location_history` row. If the
   space can be identified from a photo's background, pre-fill it; otherwise
   leave it unassigned rather than guessing.
7. **Light is a one-time note, not a recurring field**: a free-text note of how
   close the plant is to a window and which way it faces (`flora.light_note`).
   Set it once when the plant is placed; it feeds the Prescription.
8. **Symptoms**: on each card, a person can note a symptom/problem in words
   and attach a symptom photo. That creates a `flora_care_log` entry with
   `action='problem'`, `problem_flag=true`, and the photo. Symptoms are shown
   on the card as a dated list.
9. Minimal text on surfaces. No instructional paragraphs; labels and buttons
   only.

## Behaviour to implement

- Plant list from the `flora` table / seed, grouped or filterable by space.
- Add plant by photo → create row, run identification + first Prescription
  for Care assessment (from the photo + space + light note), show the result
  on the card.
- Add photo to a plant → append to its photos, log `action='photo'`, mark the
  Prescription "reassessment requested", then perform the reassessment and
  replace the Prescription, logging the change.
- Care notes (top box and per-card) → `flora_care_log` `action='note'`.
- Symptom + photo → care-log problem entry (above).
- Watering: one-tap "Watered" sets `last_watered_on` and computes
  `next_water_due_on` from `water_frequency`.
- Future hooks (design for them, note in RESULT.md, do not fake them):
  automated reminder emails for problems and overdue watering
  (to `flora.remind_email`); house cameras periodically photograph plants and
  file `camera_check` care-log entries noting problems.

## Review first, then implement

1. Review the current prototype against every rule above; list where it
   falls short in RESULT.md.
2. Implement the applet version fixing those gaps, keeping the prototype
   hostable as static files under `flora/plantcare/` until the Bridgit 4.x
   portal is ready, and structuring the code so the same UI/data layer can
   be lifted into the Bridgit client.
3. Verify from the receiving side: any save you claim works, read back from
   the shared backend. If the backend still rejects `flora`, say so plainly
   in RESULT.md and on the page status line — never present local-only state
   as saved.
4. Commit checkpoints to a branch named `flora-applet` in the alpacapps repo
   (do not push to main without review), and finish RESULT.md in
   `~/workspace/coding-sessions/flora-bridgit-applet/` with: the review
   findings, what you implemented, the commit SHAs, what is verified live,
   and what is still blocked and on whom.

## Addendum (Rahul, 2026-12-13 21:54) — timelapse + records of everything

10. **Timelapse.** Every plant accumulates photos over time. Once a plant has
    **3 or more frames**, its card shows a **▶ play icon**; tapping it opens a
    full-screen, artistic timelapse player: slow crossfades with a gentle
    zoom (Ken Burns), a caption per frame (date), progress dots, close
    button. Frames play in date order. The prototype already implements this
    player client-side — port it, don't redesign it away.
11. **Records of all user additions — append-only, new database structure
    optimized for this.** Nothing a user adds is ever overwritten:
    - `flora_photos` — every photo ever added (plant, URL, who added it,
      source user/camera/system, taken_at, is_current). Timelapse source.
    - `flora_care_log` — the ledger of every addition: notes, symptoms
      (+photos), photo adds, waterings, prescription changes.
    - `flora_location_history` — every space change.
    - `flora` holds only current state.
    Storage: **SQLite on-device in the Bridgit applet** (same table shapes)
    with append-only sync up to the **cloud store (Supabase Postgres)**,
    which is the shared source of truth. Design the sync so rows are
    insert-only and conflict-free (UUID ids, created on device, synced when
    online). The web prototype talks to the cloud store through the
    AlpacApps API gateway (resource `flora_photos` joins `flora`,
    `flora_care_log`, `flora_location_history`).

## Addendum 2 (Rahul, 2026-12-13 23:13) — layout corrections
- **Adding a plant is rare** — it lives at the **bottom** of the page (or a
  separate tab), never as the top/sticky CTA.
- **Plants are sorted by room**, with a **quick room selector** (chips):
  All rooms, then Dining, Living, Kitchen, Master, Skyloft, then others.
- **The top CTA is "📷 Add Photo of Current Plant State"**, directly under
  the care-notes box at the top. The care-notes box itself also has a
  **📷 Photo button next to its Save button** (same action, for the plant
  selected in the box).
- **Save buttons stay greyed out (disabled) until text is entered** in the
  care-notes box — top box and every plant card alike.
- Care notes are not "add a note anytime": the prompt to the user is
  **"Describe all nurturing actions"** (watering, misting, rotating,
  feeding — everything done for the plant). Use that wording in labels and
  placeholders.
The prototype already implements all of this — port it as-is.

## Addendum 3 (Rahul, 2026-12-13 23:15) — Learn More, headlines, bridgit-cloud
12. **Learn More, to the right of the plant name** on every card. It opens a
    detailed plant page (full-screen view is fine on mobile) with:
    scientific classification, a **scientific-style diagram** of the plant
    (labeled botanical SVG in the style of plant portals — leaf/flower/
    growth-habit diagrams), **origin**, **interesting facts**, **biggest
    threats and problems with care**, plus the Prescription for Care.
    A starting content draft for all 12 plants is at
    `~/workspace/flora-build/flora_details.py` — review, correct, and use it.
13. **Headline description per plant: 5–8 words, fun and catchy, one line**,
    shown under the plant name. Generate these with **GLM (z-ai) Flash via
    OpenRouter** — helper: `python3 ~/workspace/custom-connectors/custom.openrouter/bin/openrouter.py chat <model>`,
    pick the current GLM Flash model from `... openrouter.py models glm`.
    Store the result in the plant data (and in `flora_details.py`).
14. **All of this lives in the bridgit-cloud repo.** Find or clone it
    (check `gh repo list rsonnad` / GitHub for `bridgit-cloud`); the applet
    code, the prompt, and the plant data belong there under a `flora/`
    folder. The alpacapps web prototype stays as the temporary host, kept
    in sync from the bridgit-cloud source. If the repo truly does not
    exist, say so in RESULT.md and keep everything in the alpacapps repo
    under `flora/` ready to move.
15. The layout corrections in Addendum 2 are already implemented in the
    live prototype — port them, don't regress them.

## Addendum 4 (Rahul, 2026-12-13 23:25) — full review, rewrite authorized
16. **Review ALL of the Flora code first** — the prototype page, the data
    files, the generator approach, the migration — and judge it against the
    goal: getting this into **Bridgit portals format**. If a **rewrite from
    scratch** is the better approach for that, do the rewrite. You are
    explicitly authorized to discard the existing implementation; keep only
    the data (12 plants, photos, prescriptions, details content) and the
    UX rules in this prompt. State your verdict and reasoning at the top of
    RESULT.md: keep-and-port, or rewrite, and why.

## Addendum 5 (Rahul, 2026-12-13 23:29) — the repo is Bridgit-portals
17. **The home repo is `rsonnad/Bridgit-portals`** — cloned on htch-runtime at
    `~/workspace/bridgit-portals`. (Not sponicgarden/bridgit-cloud — ignore
    that repo for this work.) Read its `PORTALS.md`, `README.md` and
    `catalog.json` first and build Flora as a portal that follows that
    repo's existing conventions (structure, versioning, catalog entry).
    The alpacapps web prototype remains only the temporary public host.

## Addendum 6 (Rahul, 2026-12-13 23:32) — the link target is the bridgit.cc URL
18. The Flora page on alpacaplayhouse.com/flora must end up linking to **the
    Claude-built URL on bridgit.cc** (a published applet page,
    bridgit.cc/p/{public_id}, per bridgit-cloud's applet-pages design).
    So: publish the Flora page through bridgit-cloud's pages API as part of
    this build, and put the resulting bridgit.cc URL at the top of
    RESULT.md. If publishing stops at the owner-approval gate
    (202 pending_owner), say so in RESULT.md with the public_id and what
    approval is needed — do not leave the URL unreported.

## Addendum 7 (Rahul, 2026-12-18) — room order, care plan split, last watered
19. **Plants sorted by room everywhere** (Care notes dropdown with room headings, the card list, the room
    chips): Dining, Living, Kitchen, Master, Skyloft, then other rooms A–Z, Unassigned last. Plants are A–Z
    within a room. Keep "— Which plant? —" as the dropdown's empty default.
    **Per person:** the room of the plant they last interacted with leads on their next visit. An
    interaction is picking a plant in Care notes, saving a care note, or adding a photo. The rest keep the
    standard order. Store this in the shared store, not only on the phone. With no history, use the standard
    order.
20. **The Prescription for Care becomes two sections, in this order:**
    **Ongoing care** is what to do now, from the latest photo. A new photo reassesses it, and only it.
    **General notes** is how this plant is cared for in general. A new photo does not change it; only a
    manual edit or a new identification does.
    These are two stored records. Learn More stays separate.
21. **Last watered** comes from recorded waterings only. Care notes get a **Watered** tick. Show
    "Last watered: [date]", or exactly "Last watered: not known" when there is no watering record. Never
    infer it from a photo, a note, the care plan or the seed date.

## Addendum 8 (Rahul, 2026-12-19) — room from the card, room after the name, Ongoing care "Completed"
22. **Room assignment on each card.** A visible room select on every card (spaces in room order + Unassigned,
    current room shown). Changing it writes the same `moved` location-history entry as the Space select and
    re-groups the card, the dropdown and the room chips at once. Works the same for Unassigned plants.
23. **Room after the plant name** on each card title ("Bromeliad — Unassigned", "Monstera — Living Room") and in
    the Care notes "Which plant?" labels (room optgroups kept).
24. **Ongoing care "Completed".** A Completed checkbox in Ongoing care. Ticking stamps the person's local date
    and shows it ("Completed: Dec 19, 2026"); unticking before saving clears it. Nothing is stored until the
    card's Save (no second save button; an empty note still records it): a care-log row `ongoing_completed`
    with the date. It shows ticked while it is newer than the latest photo / Ongoing care update; a newer photo
    resets it. Never inferred from notes, watering or anything else.
