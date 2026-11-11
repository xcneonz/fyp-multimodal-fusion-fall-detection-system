# Capture: sensors and recording

The dashboard reads the sensors and records training data itself (Record page), so there's
nothing to run here day to day. The phone stream can be checked on its own:

    python -m capture.phyphox_client

## Heat sensor
Picked live in the dashboard (heat view menu on Home, or Devices): **32×24** or **80×62**, both simulated from the
webcam (see `docs/thermal-simulation.md`). Every trial stores which one recorded it (`thermal_source`).

## Before every recording session
1. Phone on Do Not Disturb, screen on, Phyphox experiment with **Accelerometer and Gyroscope** running, remote access on.
2. Phone strapped in the SAME spot every time (waist or pocket, pick one and keep it).
3. Check `PHONE_URL` in config.py (the IP can change). The Devices page shows if gravity or the gyroscope is missing.
4. Camera across the room, whole body in view.

## Recording a trial (Record page)
- Pick the activity and press Record. After 3-2-1 the recording starts: **stand still** for 2 s, then do the movement on **Go**.
  Stay put (or down, for falls) for about a second afterwards so the end can be found. Stop is automatic (8 s by default).
- Each trial saves when the movement happened, on the same clock as `thermal_ts`: `action_start` (the Go cue),
  `action_end` (where phone movement and the body's position in the heat view stayed calm for 1 s, else Stop − 2 s) and
  `end_upright` (from the activity). `preprocessing/build_dataset.window_labels` uses them, so the standing still isn't
  labelled as the activity. For "Stand still" the whole trial is the action. Older trials without them train as before.
- Check the result: the chart shows phone movement with Start and End marked. Nudge them (0.1 s steps) if they're
  clearly wrong, change "What was this?" if you did something else, then Save changes. If a sensor shows 0, discard it.

## Safety
- Mattress or padded mat only. Backward falls: spotter or a mattress you trust.
- Stop when tired, tired falls make messy labels.

## After a session
Copy data/raw somewhere backed up right away.
