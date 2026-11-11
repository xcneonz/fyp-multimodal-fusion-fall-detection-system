# Task: save when the movement happened in each Record page trial

I'm about to record **one trial of each activity** on the Record page (dev mode), with either heat sensor. I'll give those trials to ChatGPT, which will write a generator that makes many varied synthetic trials from them.

**The problem:** a trial saved by `edge/recorder.py` doesn't say **when the movement happened**. Without the timing, the generator can't tell the standing-still part from the movement, and `preprocessing/build_dataset.window_labels` labels the whole trial, including the 2 s of standing before a fall, as that activity. It already uses `action_start` / `action_end` / `end_upright` when a trial has them (external data does), so saving those keys fixes both.

**Tell me your plan and wait for my OK before writing code.**

## Rules

- This is dev-mode only (the Record page, `research` capability). Nothing a normal user sees may change.
- Don't run any git commands. Don't change `PHONE_URL`.
- Don't delete, move or change any existing recording, dataset or model. Don't run training.
- Old recordings without the new keys must still load and train exactly as before.
- Use only what the sensors give (heat frames, IMU). Nothing webcam-only.
- Follow the existing patterns. Use named constants with a short comment. Keep it small.

## What to add

**1. When the movement happened.** Each new trial saves `action_start`, `action_end` (same clock as `thermal_ts`) and `end_upright`.
- **Start:** after I press Record, show a 2-second "Stand still" countdown, then a clear "Go" cue. `action_start` is the time of "Go".
- **End:** detect it when the movement settles: the IMU movement and the body's position in the heat view stay calm for about a second. It can't be earlier than `action_start` + 0.5 s. If nothing settles before Stop, use Stop − 2 s. Reuse the existing movement measures (`edge/detector.py`, `edge/activity.py`) where they fit.
- **`end_upright`:** from the label, in one clear table.
  - Upright: `bend_pick_up`, `kneel`, `walking`, `running`, `stumble_recover`, `jump`, `standing`.
  - Not upright: the four falls, `lie_down_deliberate`, `sit_on_floor`, `sit_quickly`.
  - For `standing`, the whole trial is the action.

**2. Check and fix the times.** After each trial, show the accelerometer magnitude over time with the start and end marked. If they're clearly wrong, I can nudge them, and the change is saved into the trial.

## Testing

- Add tests in the existing style (`tests/`) for:
  - the new keys being saved;
  - `end_upright` per label;
  - the end detection on a synthetic trace (calm, movement, calm);
  - an old recording without the keys still building windows as before.
- Run `python tests/run_tests.py`.
- Live: `python -m dashboard.app --dev`, record one short trial with each heat sensor, and check the cue, the marked times, nudging, and the saved keys.

## When you're done, give me

1. What changed, by file.
2. The constants you picked and why.
3. Anything you weren't sure about.
