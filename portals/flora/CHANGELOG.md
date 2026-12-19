# Flora — Plant Care

## Unreleased (branch flora-room-sort-prescription-watered)

- Plant lists grouped by room, in standard order, A–Z within a room. A person's last-interacted room leads,
  read back per person from the shared care log (`selected` / `note` / `photo` / `watered` rows).
- Prescription for Care split into **Ongoing care** (from the latest photo, reassessed on every new photo) and
  **General notes** (species care, changes only on edit or re-identification). Seed and cloud are migrated.
- **Last watered** comes from recorded waterings only (new 💧 Watered tick in Care notes). Otherwise the card
  shows "not known". Watering dates now use the local day, not the UTC day.
- Needs a version bump (portal 0.2.0 / package 1.1.0) and a regenerated catalog at merge.

## 0.1.0

Initial catalog entry. Rewrite of the alpacaplayhouse.com Plant Care
prototype as a Bridgit portal: photo-first care notes, Prescription for Care
reassessed from new photos, timelapse, Learn More pages with botanical
diagrams, GLM Flash headlines, and append-only records (flora, flora_photos,
flora_care_log, flora_location_history).
