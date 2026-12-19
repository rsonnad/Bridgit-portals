# Flora — Plant Care

## 0.3.0

Package 1.2.0.

- **Room on the card**: every card has a Room select (Unassigned + spaces in room order). Changing it writes the
  same `flora_location_history` move as the Space select and re-groups cards, dropdown and chips at once.
- Card titles read `<name> — <room>`; the Care notes "Which plant?" labels carry the room too.
- **Ongoing care "Completed"** tick: stamps the local day when ticked, stored by the card's Save as a new
  `ongoing_completed` care-log row (`details.completed_on`). Shown ticked until a newer photo / Ongoing care.
  Device SQLite accepts the action; the cloud action constraint still needs it (not migrated here).

## 0.2.0

Package 1.1.0.

- Plant lists grouped by room, in standard order, A–Z within a room. A person's last-interacted room leads,
  read back per person from the shared care log (`selected` / `note` / `photo` / `watered` rows).
- Prescription for Care split into **Ongoing care** (from the latest photo, reassessed on every new photo) and
  **General notes** (species care, changes only on edit or re-identification). Seed and cloud are migrated.
- **Last watered** comes from recorded waterings only (new 💧 Watered tick in Care notes). Otherwise the card
  shows "not known". Watering dates now use the local day, not the UTC day.

## 0.1.0

Initial catalog entry. Rewrite of the alpacaplayhouse.com Plant Care
prototype as a Bridgit portal: photo-first care notes, Prescription for Care
reassessed from new photos, timelapse, Learn More pages with botanical
diagrams, GLM Flash headlines, and append-only records (flora, flora_photos,
flora_care_log, flora_location_history).
