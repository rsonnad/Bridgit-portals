# Portal configuration

Generated from the portal definitions by `node catalog.mjs --write`.

## A Sorta Fairytale About Me

| Setting | Key | Default | Allowed |
|---|---|---|---|
| Story style | `default_style` | ask | ask, kind, wild |
| Camera for the surroundings | `scene_camera` | rear | rear, front |
| Video length, seconds | `video_seconds` | 20 | 5 to 30 |
| Pictures taken from the video | `frame_count` | 6 | 2 to 8 |
| Camera for the portrait | `portrait_camera` | front | front, rear |
| Portrait self-timer, seconds | `portrait_timer` | 0 | 0 to 10 |
| Use nearby places | `use_places` | On | On, Off |
| How far to look, metres | `places_radius_m` | 500 | 50 to 1000 |
| Places to look up | `places_limit` | 5 | 1 to 10 |
| Use air quality | `use_air` | On | On, Off |
| If location or place services fail | `if_place_fails` | stop | stop, continue |
| Play music while it is made | `intro_music` | On | On, Off |
| Read the story aloud | `narrate` | On | On, Off |
| Draw an illustration | `illustrate` | On | On, Off |
| Delete video and portrait after the tale | `delete_captures` | Off | On, Off |

| Fixed by the package | Value |
|---|---|
| My stories kept | 365 days, at most 200 rows |
| Runs kept | 90 days, at most 200 rows |
| Settings kept | 3650 days, at most 1 rows |
| Default budget a day | $2.00 |
| Default budget a month | $10.00 |

## Chef’s Helper

This definition declares no settings.

| Fixed by the package | Value |
|---|---|
| Flow queue | Every 30 seconds |
| Flow watch | Every 10 seconds |
| Flow close | Every minute |
| Kitchen photos kept | 30 days, at most 200 rows |
| Ingredients kept | 30 days, at most 200 rows |
| Cooking session kept | 7 days, at most 1000 rows |
| Default budget a day | $1.00 |
| Default budget a month | $10.00 |

## Pet monitor

This definition declares no settings.

## Dog Monitor

| Setting | Key | Default | Allowed |
|---|---|---|---|
| Monitoring camera | `monitor_camera` | rear | Up to 64 characters |
| Additional monitoring cameras | `additional_cameras` | None | Up to 7 |
| Bowl camera | `bowl_camera` | rear | Up to 64 characters |
| Foreground camera | `camera` | rear | rear, front |
| Camera watch waits for Start | `camera_starts_paused` | On | On, Off |
| Seconds between checks | `interval_s` | 10 | 10 to 3600 |
| Paid checks an hour, at most | `max_paid_per_hour` | 10 | 1 to 60 |
| Picture change sensitivity | `change_sensitivity` | high | low, normal, high |
| Least confidence to count | `min_confidence` | 0.8 | 0.5 to 1 |
| Check the bowl if no meal by | `meal_deadline` | 18:00 | Up to 5 characters |
| Sound watch waits for Start | `sound_starts_paused` | On | On, Off |
| Monitoring microphones | `microphones` | builtin | Up to 5 |
| Sound sensitivity | `sound_sensitivity` | normal | quiet, normal, loud |
| Paid sound checks an hour, at most | `sound_paid_per_hour` | 6 | 1 to 60 |
| Seconds between bowl checks after sounds | `bowl_cooldown_s` | 600 | 60 to 86400 |
| Paid checks a day, for each button | `checks_per_day` | 10 | 1 to 100 |
| Days of counts to keep | `history_days` | 30 | 1 to 30 |
| Keep the photo with each check | `keep_photos` | Off | On, Off |
| Moments through the day | `keep_moments` | Off | On, Off |
| Seconds between moments | `moment_every_s` | 1800 | 900 to 86400 |
| Meal notices | `meal_notices` | On | On, Off |
| Activity notices | `activity_notices` | On | On, Off |

| Fixed by the package | Value |
|---|---|
| Owner checks kept | 30 days, at most 500 rows |
| Moments kept | 30 days, at most 3000 rows |
| Kept photos kept | 30 days, at most 1000 rows |
| Camera photos kept | 30 days |
| Default budget a day | $1.00 |
| Default budget a month | $10.00 |

## Doggy Portrait Maker

| Setting | Key | Default | Allowed |
|---|---|---|---|
| Camera | `camera` | rear | Up to 64 characters |

| Fixed by the package | Value |
|---|---|
| Portraits kept | 365 days, at most 200 rows |
| Default budget a day | $0.50 |
| Default budget a month | $5.00 |

## Doorstep Greetings & Packages

| Setting | Key | Default | Allowed |
|---|---|---|---|
| Camera | `camera` | rear | Up to 64 characters |
| Seconds between checks | `interval_s` | 30 | 30 to 600 |
| Paid checks an hour, at most | `max_paid_per_hour` | 6 | 1 to 30 |
| What the doorstep says to a visitor | `greeting` | Hello, and welcome. The owner has been told you are here. | Up to 200 characters |
| Greet visitors | `greet_visitors` | On | On, Off |
| Keep visitor photos | `visitor_photos` | Off | On, Off |
| Package notices | `package_notices` | On | On, Off |
| Visitor notices | `visitor_notices` | On | On, Off |

| Fixed by the package | Value |
|---|---|
| Doorstep arrivals kept | 90 days, at most 500 rows |
| Default budget a day | $1.00 |
| Default budget a month | $10.00 |

## Event Registry

| Setting | Key | Default | Allowed |
|---|---|---|---|
| Refresh every | `refresh_seconds` | 60 | 0, 30, 60, 300, 900 |
| Activity rows | `activity_rows` | 50 | 10 to 100 |
| Call a type quiet after | `quiet_after_hours` | 72 | 1 to 168 |
| Keep a history of checks | `record_checks` | On | On, Off |
| Open on | `default_view` | overview | overview, registry, activity, devices, setup |

| Fixed by the package | Value |
|---|---|
| Changes kept | 3650 days, at most 5000 rows |
| Checks kept | 3650 days, at most 5000 rows |
| Settings kept | 3650 days, at most 50 rows |

## Exercise check

| Setting | Key | Default | Allowed |
|---|---|---|---|
| Camera | `camera` | front | front, rear |
| Default length of a set (seconds) | `seconds` | 45 | 20 to 60 |
| Weight in kg (for calories) | `weight_kg` | 70 | 30 to 200 |
| Spoken countdown | `voice` | On | On, Off |
| Second opinion | `judge` | On | On, Off |
| Body in view needed (%) | `min_visible_pct` | 60 | 20 to 95 |

| Fixed by the package | Value |
|---|---|
| Workouts kept | 365 days, at most 1000 rows |
| Checks kept | 365 days, at most 200 rows |
| Settings and routines kept | 3650 days, at most 40 rows |
| Default budget a day | $1.00 |
| Default budget a month | $10.00 |

## Front Door Monitor

| Setting | Key | Default | Allowed |
|---|---|---|---|
| Connection to the house monitor | `connection` | front-door-monitor | Up to 64 characters |
| Seconds between checks for news | `check_every_s` | 300 | 180 to 3600 |

## Insurance inventory

| Setting | Key | Default | Allowed |
|---|---|---|---|
| Room for Take photos | `room` |  | Up to 40 characters |
| Items to list per photo, at most | `items_per_photo` | 30 | 1 to 30 |
| Photos to read a day, at most | `photo_reads_per_day` | 300 | 1 to 500 |

| Fixed by the package | Value |
|---|---|
| Photos kept | 3650 days, at most 1000 rows |
| Items kept | 3650 days, at most 1000 rows |
| Setup kept | 3650 days, at most 200 rows |
| Default budget a day | $1.00 |
| Default budget a month | $10.00 |

## Kitchen cleanliness monitor

| Setting | Key | Default | Allowed |
|---|---|---|---|
| Camera | `camera` | rear | rear, front |
| Seconds between photos | `interval_s` | 600 | 60 to 3600 |
| Paid photo checks an hour, at most | `max_paid_per_hour` | 6 | 1 to 60 |
| Clean-up notices | `cleanup_notices` | On | On, Off |
| Bedtime notices | `bedtime_notices` | On | On, Off |

| Fixed by the package | Value |
|---|---|
| Rule not-clean-by-night | By 22:00 |
| Kitchen people spotting | Every 30 seconds |
| Camera photos kept | 3 days |
| Default budget a day | $1.00 |
| Default budget a month | $10.00 |

## Night Watchman for Plants

| Setting | Key | Default | Allowed |
|---|---|---|---|
| Camera | `camera` | rear | Up to 64 characters |
| Check plants from | `check_from` | 00:00 | 00:00, 00:30, 01:00, 01:30, 02:00, 02:30, 03:00, 03:30, 04:00, 04:30, 05:00, 05:30, 06:00, 06:30, 07:00, 07:30, 08:00, 08:30, 09:00, 09:30, 10:00, 10:30, 11:00, 11:30, 12:00, 12:30, 13:00, 13:30, 14:00, 14:30, 15:00, 15:30, 16:00, 16:30, 17:00, 17:30, 18:00, 18:30, 19:00, 19:30, 20:00, 20:30, 21:00, 21:30, 22:00, 22:30, 23:00, 23:30, 23:59 |
| Check plants until | `check_to` | 23:59 | 00:00, 00:30, 01:00, 01:30, 02:00, 02:30, 03:00, 03:30, 04:00, 04:30, 05:00, 05:30, 06:00, 06:30, 07:00, 07:30, 08:00, 08:30, 09:00, 09:30, 10:00, 10:30, 11:00, 11:30, 12:00, 12:30, 13:00, 13:30, 14:00, 14:30, 15:00, 15:30, 16:00, 16:30, 17:00, 17:30, 18:00, 18:30, 19:00, 19:30, 20:00, 20:30, 21:00, 21:30, 22:00, 22:30, 23:00, 23:30, 23:59 |
| Seconds between plant checks | `care_interval_s` | 1800 | 600 to 21600 |
| Paid plant checks a day, at most | `care_max_per_day` | 48 | 1 to 144 |
| Hours between plant notices | `notice_gap_h` | 6 | 1 to 72 |
| Seconds between animal checks | `interval_s` | 30 | 20 to 300 |
| Paid animal checks an hour, at most | `max_paid_per_hour` | 6 | 1 to 60 |
| Seconds the scare sound plays | `scare_seconds` | 10 | 1 to 30 |
| Plant notices | `plant_notices` | On | On, Off |
| Animal notices | `animal_notices` | On | On, Off |
| Trouble notices | `trouble_notices` | On | On, Off |

| Fixed by the package | Value |
|---|---|
| Plant care log kept | 60 days, at most 1000 rows |
| Threat events kept | 60 days, at most 500 rows |
| Live switches kept | 3650 days, at most 1 rows |
| Default budget a day | $1.00 |
| Default budget a month | $10.00 |

## Shared Board

This definition declares no settings.

| Fixed by the package | Value |
|---|---|
| Notes kept | 3650 days, at most 5000 rows |
| Files kept | 3650 days, at most 5000 rows |
| Changes kept | 3650 days, at most 10000 rows |

