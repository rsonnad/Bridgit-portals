# Shared Board

## 0.2.0

Package 2.0.0: a working board instead of a reference example.

- Runs on the record journal that Bridgit accounts have today. The backend the example called was never released.
- Every edit, move, removal, restore and setting is added as a change, so the board has a full history and earlier versions can be brought back.
- New: board name, note order, note colours, moving notes, six settings that are the same on every device, and inviting people to view or edit.
- New: Setup shows the settings and where each value comes from, the devices the board works on, and each flow with its last run.
- New: an API and command line for a managing agent (`agent/board.mjs`), and an activity page for the Android app.
- Fixed: a refresh no longer wipes text being typed or stops a playing file. A clash with someone else's change keeps both texts.
- Fixed: a file of the wrong type or size, a file that won't play, and a board that can't be loaded each say what happened.
- Fixed: removing asks first, and a removed note can be brought back. Loading, saving, uploading and waiting are shown.

## 0.1.0

Initial catalog entry. The reference portal for the shared applet backend:
notes shared by every phone of the account and the web portal
(data_policy.backend_default "shared"), corrected or removed by uid, with video
and audio attachments up to 30 MB stored in the account's shared storage.
