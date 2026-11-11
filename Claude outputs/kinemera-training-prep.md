# Task: get Kinemera ready for seed recordings, a real test set, and hyperparameter tuning

You're working on Kinemera, my FYP fall detection system: a 32x24 thermal sensor (simulated from the webcam) plus a phone IMU, Flask dashboard, three models trained by `model/compare.py`. Read `README.md` (Training and comparing models, Recording training data) and the files named below before changing anything.

## My plan (why this is needed)

1. I record a few **seed** trials per activity on the Record page. They go to ChatGPT, which writes a generator that makes many varied synthetic trials from them (imported with `preprocessing.import_external --synthetic`).
2. I record a separate **test** set (me, and if possible a friend) that is **never trained on and never given to ChatGPT**. Only these give real numbers for my report.
3. I tune the hyperparameters on the validation people, then train and compare the three models.

Right now:
- a Record page trial has no participant ID and no purpose;
- it has no action start/end time, so `build_dataset.window_labels` labels the whole trial, including the standing before a fall, as that activity;
- `split_trials` splits my own trials randomly, so a seed could land in the test set;
- there's no hyperparameter tuning at all (fixed values in `model/models.py` and `model/compare.py`).

**Do the parts in order. For each part, read the relevant code fully, tell me your plan, and wait for my OK before writing code.** Test each part and show me it works before starting the next.

## Hard rules

- Don't run any git commands.
- Don't change `PHONE_URL` in `config.py`.
- Don't delete, move, regenerate or retrain on any existing data or model. Don't run the full training or tuning. A tiny smoke test on a small subset with an output folder outside `model/artifacts/` is fine, as long as you delete only what that test created.
- Old recordings and datasets (`data/raw`, `data/external/synth_v2`) must still load and work exactly as before.
- Nothing may use anything a real thermal sensor couldn't produce.
- Record page text is for me as the researcher, so plain and short. It's dev-only (`research` capability), so it never shows to normal users.
- Follow the existing patterns; named constants with a short comment; keep it small.

---

## Part 1: participant and purpose on each recording

On the Record page, before recording, two settings that stay as they were until changed (remembered between sessions):
- **Participant:** short ID, default `P01`, letters and digits only.
- **Purpose:** **Seed** (sent to ChatGPT and used for training) or **Test** (only for scoring, never trained on).

Each saved trial stores `participant` and `purpose` in its `.npz`. Show both in the recent trials table and the per-activity counts, so I can see e.g. "fall_forward: 3 seed, 3 test". Moving a trial between seed and test after recording should be possible, in case I picked the wrong one.

## Part 2: when the movement happened

Each new trial must store `action_start`, `action_end` (same clock as `thermal_ts`) and `end_upright`, the same keys `build_dataset.window_labels` already uses for external data.

- **Start:** after I press Record, show a 2-second "Stand still" countdown, then a clear "Go" cue. `action_start` is the time of "Go".
- **End:** detect it automatically when the movement settles: the IMU movement and the body's position in the heat view both stay calm for about a second. It can't be earlier than `action_start` + 0.5 s. If nothing settles before Stop, use Stop − 2 s. Use named constants, and reuse the existing helpers (`detector`/`activity` movement measures) where they fit.
- **`end_upright`:** from the label, in one clear table.
  - Upright: `bend_pick_up`, `kneel`, `walking`, `running`, `stumble_recover`, `jump`, `standing`.
  - Not upright: the four falls, `lie_down_deliberate`, `sit_on_floor`, `sit_quickly`.
  - For `standing`, the whole trial is the action.
- **Check view:** after each trial, show the detected start and end on a small motion trace (accelerometer magnitude over time). I should be able to nudge them if they're clearly wrong, and the change gets saved.

## Part 3: build the dataset with seeds and tests kept apart

In `preprocessing/build_dataset.py`:
- **Test trials:** only ever in the test set.
- **Seed trials:** only in train or validation, never test.
- **Generated data:** trials made from the seeds (synthetic, imported) stay out of test. That already happens once real recordings exist; keep it that way.
- **If there are test trials:** the test set is exactly the test-purpose recordings. Print the people in it, and whether it shares a person with training (if it's only me, say so plainly, because that's a limitation for my report).
- **Old trials without a purpose:** keep today's behaviour.
- **80x62 recordings:** if any trial was recorded at 80x62, make sure it's reduced to 32x24 the same way the live system does it.
- Print a short summary: trials and windows per split, per purpose, per label.

## Part 4: export the seeds

A dev-only button on the Record page, "Export seeds for ChatGPT", that writes one zip of only the **Seed** trials, 32x24 only, to `data/exports/seeds_<date>.zip`, and tells me where it is. It skips test trials, and warns about 80x62 seeds (or reduces them to 32x24, with a note).

## Part 5: hyperparameter tuning

Add `python -m model.tune`: a search on the **validation people only** (never the test set), using the same score `compare.py` uses to pick the best model (mean of fall F1 as recorded, phone off, and out of view, on validation).

**What to search:**
- **Random Forest:** grid of `n_estimators` {100, 200, 400} × `max_depth` {12, 18, None} × `min_samples_leaf` {1, 3, 5}.
- **CNN+LSTM and 3D-CNN:** random search, default **8 tries each**, over:
  - learning rate {1e-3, 5e-4, 2e-4};
  - dropout {0.3, 0.4, 0.5};
  - width (filters/units) {smaller, current, larger};
  - batch size {32, 64}.
  
  Use at most 30 epochs per try with the existing early stopping and learning-rate halving, and the same augmentation as `compare.py` (arch 2).

**How it runs:**
- Each try is saved as it finishes, and the run can be stopped and resumed, because the full run will take hours. Before starting, print an estimate of how long it will take.
- Results go to `model/artifacts/tuning/`:
  - `results.csv`: every try, its settings, its validation scores and its time;
  - `best.json`: the best settings per model;
  - `tuning.md`: a table for my report.
- `model/compare.py` then trains with the settings in `best.json` if it exists, and says so in its output and in each model's `meta.json`. Add `--defaults` to ignore it.
- Options: `--model`, `--tries`, `--quick` (tiny subset, for testing), `--out`.
- Fixed random seeds, so a run can be repeated.

## Testing

- Add tests in the existing style (`tests/`) for:
  - saving participant, purpose and action times;
  - `end_upright` per label;
  - seeds never reaching test, and tests never reaching train or validation;
  - old trials still loading;
  - the seed export containing seeds only;
  - `model.tune --quick` running end to end into a temporary folder.
- Run `python tests/run_tests.py` and fix anything you broke.
- Live: run `python -m dashboard.app --dev`, record one short seed trial and one test trial, and check the cue, the detected times, the table and the export.

## When you're done (after each part), give me

1. What changed, by file.
2. Any new commands and options.
3. The constants you picked and why.
4. Anything you weren't sure about.
