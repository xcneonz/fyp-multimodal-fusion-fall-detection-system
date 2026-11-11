# Task: an 80x62 heat sensor option, cover falls out of view, and fix who sees the live heat view

You're working on Kinemera, my FYP: a fall detection system for older people. It fuses a 32x24 thermal sensor (MLX90640, simulated from the laptop webcam) with a worn motion sensor (phone IMU via Phyphox). It has a Flask dashboard and three roles: Admin, Caregiver and Family.

This has three parts. **Do them one at a time, test each and show me it works before starting the next.** Part 3 is small and independent, so it can go first if that's easier. For each part, read the relevant code fully, then tell me your plan (files, settings keys, thresholds) and wait for my OK before writing code.

## Hard rules (all parts)

- **Everything must be something a real thermal sensor could produce.** I'm not buying any hardware; both sensors are simulated from the webcam. I have to state in my report exactly what was simulated and how, so the simulation must follow the real sensor's specs (resolution, frame rate) and must never use anything only a webcam has: colour, faces, fine detail, or skin detection beyond what the simulation already turns into a heat grid. If something would only work because the source is a webcam, stop and tell me.
- Don't run any git commands.
- Don't change `PHONE_URL` in `config.py`.
- Don't retrain or regenerate the model or any dataset, and don't run training.
- Don't change the existing fall logic (`_check_pending`, `_fell`, `_read_now`, `tick` in `edge/detector.py`) except where Part 2, feature 2 says to add information to it.
- **User-facing text is written for the end user** (caregiver or family member), in plain sentence case, never developer words like "IMU", "centroid", "zone", "webcam". Match the tone of the existing notices and alerts.
- Follow the existing patterns. Settings live in `edge/db.py` defaults and are validated in `dashboard/app.py`. Per-home settings are listed in `edge/homes.py` `OWN`. Thresholds go in as named constants with a short comment, like the ones at the top of `detector.py` and `wellbeing.py`.
- Keep it small. No refactors that aren't needed.

---

# Part 1: switchable 80x62 heat sensor (simulated)

## Goal

Keep the current 32x24 MLX90640 simulation exactly as it is. Add a second simulated sensor I can switch to: the **Waveshare long-wave IR thermal camera module, 80x62 pixels, wide-angle version (90° x 68° field of view), up to 25 fps**. Sources for those specs:
- https://www.cnx-software.com/2024/05/14/waveshare-thermal-imaging-camera-module-raspberry-pi-hat-or-usb-c-model-80x62-resolution-dual-fov-options-45-90/
- Waveshare product page "Long-wave IR Thermal Imaging Camera Module, 80x62 Pixels"

The point is a clearer live heat view (a body shape with head and limbs, still no faces) while the model and detection keep working unchanged.

## How it should work

- **The switch.** Add the 80x62 sensor as a new choice next to the existing ones in `capture/thermal_capture.py` `CHOICES` (today: webcam / synthetic / mlx90640, switched on the Devices page in dev mode, see `_thermal_source()` / `wanted_source()` in `dashboard/app.py`).
  - Label the dev-mode choices clearly, e.g. "Webcam as MLX90640 (32x24)" and "Webcam as Waveshare 80x62".
  - Switching back to 32x24 must give exactly today's behaviour.
  - The real-hardware source (`PicoThermal`) stays 32x24 and untouched.
- **The simulation.** Reuse `WebcamThermal`'s approach (body mask → temperature map → resize to sensor grid → slight blur → fixed pattern noise + per-frame noise), parameterised by the sensor's grid instead of hard-coded 32x24. Specifically:
  - The body mask's working size scales with it (today `WORK_W, WORK_H = 64, 48`, i.e. 2x the grid).
  - Keep the same temperature model and the same noise levels as today. I haven't verified the 80x62 sensor's noise (NETD) figure, so don't invent one. Put the noise values in named constants with a comment saying they're the same as the 32x24 simulation, so I can state that in the report.
  - Keep **8 fps** for both sensors. That's within both sensors' real limits, and the model expects it (`THERMAL_HZ`, `WINDOW_FRAMES`).
  - Note the honest limitation in a comment: the webcam's own field of view sets what's in the frame, so the simulation copies the sensor's resolution, frame rate and blur/noise, not its exact field of view.
- **The model and detection still see 32x24.** When the source is 80x62, downsample each frame to 32x24 with area averaging (`cv2.INTER_AREA`) before it goes to:
  - the model (`edge/model_runtime.py`);
  - `edge/thermal_features.py`;
  - the detector and the wellbeing checks.
  
  This is a legitimate reduction (a coarser grid of the same scene), so the trained model, the existing dataset and all the pixel-based thresholds keep working with no retraining. Do it in one place, so there's one "model frame" and one "display frame".
- **What uses the full 80x62 frame:**
  - the live heat view;
  - the fall replay clips (`edge/clips.py`);
  - recordings on the Record page (`edge/recorder.py`);
  - drawing/marking beds, sofas (and in Part 2, doorways).
  
  Several places hard-code `reshape(-1, 24, 32)` (`edge/clips.py`, `edge/recorder.py`). Store the frame size with each clip/recording so old 32x24 files still load and play, and so training code can downsample 80x62 recordings to 32x24 when it loads them. Check `preprocessing/` and `model/` for loaders that assume 24x32 and make them accept both, without changing how existing data is processed.
- **Marked areas must survive switching.** `rest_zones` are stored in 32x24 sensor cells today. Either keep storing them in 32x24 cells and scale them for drawing on the 80x62 view, or move to fractions of the frame with a migration for existing zones. Pick one, tell me which and why. Whatever you pick, a bed marked in one mode must sit on the same spot in the other.
- **Colours stay the same.** The live view uses the inferno palette in `dashboard/static/app.js`. Colours are only for display and mean nothing to the model; keep them. The 80x62 view should just look sharper, with the same smoothing style as now.
- **Docs for my report.** Write `docs/thermal-simulation.md` explaining both simulated sensors for my report:
  - each sensor's real specs (with the sources above, and the Melexis MLX90640 datasheet for the 32x24 one);
  - what the simulation copies and what it can't (the field of view);
  - the noise values used;
  - that the model and detection run on 32x24 in both modes, and why.

## Part 1 testing

- Unit tests for:
  - the downsampling (80x62 → 32x24 shape, and that it averages rather than skips pixels);
  - old 32x24 clips/recordings still loading;
  - new 80x62 ones loading;
  - zones staying in place across the switch.
- Run `python selfcheck.py` and the full test suite.
- Run the dashboard in dev mode, switch between both sources, and check:
  - the live view, a test alert's replay, and a short recording work in both modes;
  - nothing else changes when on 32x24.

---

# Part 2: cover falls out of the heat sensor's view

Everything in Part 2 runs on the 32x24 "model frame", so it works the same with either sensor. Doorways are drawn on whichever view is showing, the same way beds and sofas are.

## The problem

When the person is out of the heat sensor's view, the only thing watching is the motion sensor. That is the same idea as an Apple Watch: it only catches hard impacts, and only if the sensor is worn. Right now:

- `edge/detector.py` `_check_pending` / `_fell` already handle a hard impact out of view (trigger `"motion sensor"`). Keep that as it is.
- `edge/wellbeing.py` "out of bed" at night already works out of view (it only checks whether they're back in a marked bed). Keep that.
- **Gap:** in the daytime, being out of view counts as "moving" (`wellbeing.tick`, `not present`), so a fall out of view with no hard impact, or with the sensor not worn, raises nothing.

Add the three features below.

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

## Part 2 testing

- **Unit tests:** add them in `tests/` in the same style as the existing ones. Cover:
  - leaving through a "back" doorway → notice after the time; coming back → it ends;
  - leaving through a "go out" doorway → no notice;
  - a short flicker out of view → nothing;
  - night with an open bed notice → no second notice;
  - walking in view with a flat motion sensor → "sensor" notice; the sensor moving again → it ends;
  - "last seen" text on an out-of-view fall.
- **Existing checks:** run `python selfcheck.py` and the whole test suite, and fix anything you broke.
- **Live check:** run the dashboard in dev mode with the webcam source, walk out of view past a marked doorway, and check that the notices appear and end as described.

---

# Part 3: who can see the live heat view

Right now only `admin` and `caregiver` have the `monitor` permission (`CAPS` in `edge/users.py`), so a family member who set Kinemera up in their own home can't see the live heat view of their own home. That's wrong. Change it to:

- **`family_home` and `family_home_primary`: add `monitor`.** At home there's no care staff, the family is the one watching, so they need the live heat view.
- **`family_centre`: no change, no live view.** Watching residents is the care centre staff's job; these family members already get the care log, check-in replies, and the replay when an alert is escalated to them.
- **`admin`: remove `monitor`.** The admin doesn't respond to falls. They must still see the heat view on the Devices page to set up the sensor and mark beds, sofas and doorways (that page is gated by `devices`, see `dashboard/app.py` around the `can(u, "monitor") or can(u, "devices")` checks). Check that nothing the admin needs breaks, and tell me what their Home page shows after the change.

Things to check before changing:
- `monitor` also switches the whole Home layout between "live" and "calm" (`data-layout` in `dashboard/templates/index.html`, `LIVE` in `dashboard/static/app.js`, and the `data-cap="monitor"` elements like the Sensors chip and Focus view button). The live layout was built for caregivers and has developer-ish detail (motion traces, raw signals). For home family members, propose what fits them best: either the calm Home with the live heat view added, or the live layout with the technical parts hidden. Tell me which and why before building it. Whatever you pick, wording stays end-user friendly.
- The new home family members' view must work on a phone screen.
- Update anything else that assumes family never has `monitor`, and any tests that check the permission sets.

Testing: sign in as each role (admin, caregiver, care centre family, home family, home owner) in dev mode and confirm who sees the live heat view, and that the admin can still set up the sensor on the Devices page. Run `python selfcheck.py` and the full test suite.

---

## When you're done (after each part), give me

1. A short list of what changed, by file.
2. The new settings keys, their defaults and allowed values.
3. The exact user-facing text you added.
4. The thresholds and noise values you picked and why.
5. Anything you weren't sure about or left out.

I need this to update my use case diagram ("Mark beds and sofas" becomes "Mark beds, sofas and doorways"), the wellbeing activity diagram and the flowcharts, so be precise.
