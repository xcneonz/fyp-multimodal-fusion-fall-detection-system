# Task: cover falls that happen out of the heat sensor's view

You're working on Kinemera, my FYP: a fall detection system for older people that fuses a 32x24 thermal sensor (MLX90640, simulated from the webcam until the real one is used) with a worn motion sensor (phone IMU via Phyphox). Flask dashboard, roles Admin / Caregiver / Family.

## The problem

When the person is out of the heat sensor's view, the only thing watching is the motion sensor. That is the same idea as an Apple Watch: it only catches hard impacts, and only if the sensor is worn. Right now:

- `edge/detector.py` `_check_pending` / `_fell` already handle a hard impact out of view (trigger `"motion sensor"`). Keep that as it is.
- `edge/wellbeing.py` "out of bed" at night already works out of view (it only checks whether they're back in a marked bed). Keep that.
- **Gap:** in the daytime, being out of view counts as "moving" (`wellbeing.tick`, `not present`), so a fall out of view with no hard impact, or with the sensor not worn, raises nothing.

Add the three features below. **Read the relevant code fully before changing anything, then tell me your plan (files, settings keys, thresholds) and wait for my OK before you write code.**

## Hard rules

- Everything must work with what a **real 32x24 thermal sensor** produces: presence, the body centroid, posture, and the marked zones from `edge/thermal_features.py`. **Never use anything only the webcam has** (colour, faces, fine detail, skin detection beyond what the simulation already turns into a heat grid). If a feature would only work because the source is a webcam, stop and tell me.
- Don't run any git commands.
- Don't change `PHONE_URL` in `config.py`.
- Don't touch, retrain, or regenerate the model or any dataset, and don't run training.
- Don't change the existing fall logic (`_check_pending`, `_fell`, `_read_now`, `tick`) except where feature 2 says to add information to it.
- **User-facing text is written for the end user** (caregiver or family member), in plain sentence case, never developer words like "IMU", "centroid", "zone", "webcam". Match the tone of the existing notices and alerts.
- Follow the existing patterns. Settings live in `edge/db.py` defaults and are validated in `dashboard/app.py`. Per-home settings are listed in `edge/homes.py` `OWN`. Notices go through `_raise_notice` / `_end_notice` and the `wellbeing` instance. Thresholds go in as named constants with a short comment, like the ones at the top of `detector.py` and `wellbeing.py`.
- Keep it small. No refactors that aren't needed for these features.

## Feature 1: mark doorways, and notice when someone is away too long

**Doorways on the Devices page.** Add them next to beds and sofas: the user drags over the doorway on the heat view and names it (e.g. "Bathroom door", "Front door"). Each doorway also has a choice of where it leads:

- **"They go out through here"** (front door, corridor): leaving this way is normal, so no notice.
- **"They come back through here"** (bathroom, toilet, balcony): they're expected back.

**Storage.** Store doorways in a new settings key (e.g. `doorways: [{"name", "leads": "out"|"back", "r0","c0","r1","c1"}]`, in sensor cells like `rest_zones`).
- Keep them separate from `rest_zones`, because a doorway must never count as a bed or sofa.
- Validate them like `_clean_zones`, add the key to `homes.py` `OWN`, and update the settings handling in `app.py`.

**Working out which way they went.** Keep the last few seconds of the body's position while they're in view. When they've been out of view for a few seconds in a row (ignore short flickers, use a named constant), check whether their last position was inside or right next to a doorway. That gives the doorway they left through, or "unknown" if they weren't near one.

**The notice (new wellbeing kind, e.g. `"away"`).**
- **When it's raised:** they left through a "come back" doorway and haven't reappeared after `away_alert_min` minutes. Add it to the alert rules like `bed_alert_min`, with allowed values such as 0/15/20/30/45/60. Use 0 to switch it off, and a sensible default. It does nothing until at least one "come back" doorway is marked.
- **When it ends by itself:** they're back in view for a couple of seconds. Marking it as checked also ends it, the same way the other notices work.
- **When it's not raised:** after leaving through a "go out" doorway, or an unknown exit.
- **At night:** if an "out of bed" notice is already open, don't raise a second notice. Add the "last seen" info from feature 2 to the existing one instead.
- **Wording:** something like "Hasn't come back from the bathroom", with "Went in 25 min ago", using the doorway's name.
- **Database:** update the `kind` comment in `edge/db.py` and anything that lists the notice kinds.

## Feature 2: "last seen" in out-of-view alerts

- **What to add:** when a fall is confirmed while the person is out of view, the alert and the saved incident say where and when they were last seen. This applies to the `"motion sensor"` trigger and to any confirmation where `out_of_view` is true. Examples: "Last seen going to the Bathroom door, 40 s before the fall", or "Last seen in the room, 3 min before the fall" if no doorway applies.
- **Where it shows:** wherever the out-of-view text already shows (the alert screen and the incident record). Also add it to the night "out of bed" notice when it's raised.
- **Logic:** this is information only. It must not change whether a fall is confirmed.

## Feature 3: notice when the motion sensor isn't being worn

A watch can't tell anyone it's been taken off. Kinemera can, because it has a second sensor to compare against.

- **Not moving with them (new notice kind, e.g. `"sensor"`):** raise it when the heat sensor sees them clearly walking, i.e. body position moving at walking speed. The existing speed in `edge/activity.py` can be reused. They must have been walking for a good part of the last minute or two (named constants), while the motion sensor is sending data but staying flat the whole time. Wording like "Their motion sensor isn't moving with them. It may have been taken off."
  - It ends by itself once the sensor moves with them again.
  - Don't raise it during a test alert, while they're on a marked bed or sofa, or while a fall check is running.
- **No data at all:** first check whether the dashboard already tells people when the motion sensor stops sending (see `imu_fresh` / `STALE_AFTER_SEC` and the Devices page). If it doesn't, raise a notice when someone is in view but there's been no motion data for several minutes (named constant), e.g. "No data from their motion sensor".
- **Who sees it:** both notices go to the same people as the other wellbeing notices.

## Testing and checking

- **Unit tests:** add them in `tests/` in the same style as the existing ones. Cover:
  - leaving through a "back" doorway → notice after the time; coming back → it ends;
  - leaving through a "go out" doorway → no notice;
  - a short flicker out of view → nothing;
  - night with an open bed notice → no second notice;
  - walking in view with a flat motion sensor → "sensor" notice; the sensor moving again → it ends;
  - "last seen" text on an out-of-view fall.
- **Existing checks:** run `python selfcheck.py` and the whole test suite, and fix anything you broke.
- **Live check:** run the dashboard in dev mode with the webcam source, walk out of view past a marked doorway, and check that the notices appear and end as described.

## When you're done, give me

1. A short list of what changed, by file.
2. The new settings keys, their defaults and allowed values.
3. The exact user-facing text you added.
4. The thresholds you picked and why.
5. Anything you weren't sure about or left out.

I need this to update my use case diagram ("Mark beds and sofas" becomes "Mark beds, sofas and doorways"), the wellbeing activity diagram and the flowcharts, so be precise.
