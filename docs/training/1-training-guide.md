# Kinemera: from recording to a trained model

Your step-by-step plan. Every step says where things go and what to check before moving on.

| Step | What | Who | Time |
|---|---|---|---|
| 0 | Get the code ready for seeds and test recordings | Claude Code (`docs/prompts/kinemera-training-prep.md`) | one session |
| 1 | Record the seed set | you | ~45 min |
| 2 | Record the test set | you (plus a friend if possible) | ~45 min |
| 3 | Generate more data from the seeds | ChatGPT (`2-gpt-generator-brief.md`) | one chat |
| 4 | Check the generator before using it | send it to Claude | short |
| 5 | Make the full dataset | your laptop | minutes |
| 6 | Build, tune and train | your laptop | hours, run overnight |
| 7 | Pick the model and take the numbers for the report | you | short |

---

## Why not just one clip per activity

One recording is one way of doing that movement, in one spot, at one speed. Everything generated from it is a variation of that single clip, so the model learns that clip and not the activity. With 3 seeds per activity (different spot in the room, different direction, a bit faster or slower), the generated data has real variety to start from. It's only about 30 seconds more per activity.

The **test set** has to be separate. If the model is tested on clips it was generated from, the scores are fake. That's why step 2 records clips that never go to ChatGPT and are never trained on. Those are the numbers that go in your report.

Short on time? The minimum is 2 seeds plus 2 test recordings per activity.

---

## Step 0: get the code ready (Claude Code, before recording)

Give Claude Code `docs/prompts/kinemera-training-prep.md`. It adds three things to the Record page and the dataset builder:
- **Who:** a participant ID on each recording (P01 for you, P02 for a friend).
- **What it's for:** "Seed" (goes to ChatGPT, used for training) or "Test" (never trained on, only scored).
- **When the movement happened:** a start and end time saved with each recording, so the second or two of standing before a fall isn't labelled as the fall.

Don't record before this is done. Older recordings don't have this information.

## Step 1: record the seed set

1. Start the dashboard in developer mode:
   ```
   python -m dashboard.app --dev
   ```
2. Sign in as the **admin** (only the admin sees the Record page).
3. **Heat sensor: choose 32×24** (heat view menu on Home, or Devices). The generator and the model work at 32×24. You can still look at 80×62 for fun, just not while recording.
4. Phone: Phyphox **Acceleration (with g)** and gyroscope running, remote access on, Do Not Disturb, clipped at the front of the waist, screen out, top up. **Same spot every time.** Check the Devices page shows the phone sending, with gravity.
5. Laptop: across the room, about 2.5–3 m away, so your whole body is in view standing, sitting and lying.
6. Open **Record**. Set participant **P01** and purpose **Seed**.
7. For each activity, record **3 trials**, each a bit different (another spot in the room, another direction, a bit faster or slower):
   - pick the activity, press Record (or space);
   - stand still for 2 seconds;
   - do the movement;
   - stay still for 3 seconds (for falls, stay down);
   - press Stop.
8. After each trial, check the frames/s and samples/s it shows. If a sensor shows 0, or something went wrong (you walked out of view, the phone slipped), discard it and record it again.

The activities (14): `fall_forward`, `fall_backward`, `fall_side`, `fall_slow_collapse`, `sit_quickly`, `bend_pick_up`, `kneel`, `lie_down_deliberate`, `walking`, `running`, `stumble_recover`, `jump`, `sit_on_floor`, `standing`.

**Safety:** falls only onto a mattress or thick mat. Have someone nearby for backward falls. Stop when you're tired, because tired falls make messy data.

**Where it's saved:** `data/raw/`, one file per trial, named like `fall_forward_001_<time>.npz`.

## Step 2: record the test set

Same as step 1, but with purpose **Test**, and **3 trials per activity**.

If a friend or family member can do it (participant **P02**), that's much better. The test then shows how the model does on someone it has never seen, which is what a real system faces. If it's only you, that's fine, but write it in the report as a limitation: tested on the same person who recorded the training seeds.

**Never give the test recordings to ChatGPT.**

## Step 3: generate more data (ChatGPT)

1. Collect the **seed** files only. After step 0, the Record page can export them as one zip (`seeds.zip`).
2. Open a new ChatGPT chat with file analysis (code) turned on.
3. Upload `2-gpt-generator-brief.md` and `seeds.zip`, then send:
   > Read the brief and follow it exactly. Start with Part 1 (inspect the seeds) and show me the report before writing the generator.
4. Go through its parts one at a time. It'll give you:
   - a seed report (what it found in each seed, and the movement times);
   - `generate.py` (the generator);
   - `GENERATOR.md` (what it does, for your report);
   - `sample.zip` (a small sample: 2 trials per activity);
   - `check_report.md` (its own checks).

It writes a generator script instead of handing over hundreds of files, so it's repeatable, has no download limits, and you can describe exactly how the data was made.

## Step 4: check before using it

Send me (Claude) `generate.py`, `GENERATOR.md`, `sample.zip` and `check_report.md`. I check that:
- the format loads;
- temperatures and gravity look right;
- each label still shows the right movement;
- nothing a real 32×24 sensor couldn't produce has crept in;
- the test recordings weren't used.

**Don't train until this is done.**

## Step 5: make the full dataset

Put `generate.py` in a new folder, for example `tools/seedgen/`, and the seeds next to it. Then run it the way `GENERATOR.md` says, e.g.:
```
python tools/seedgen/generate.py --seeds tools/seedgen/seeds --out data/incoming/seedgen_v1 --subjects 20 --reps 4
```
Convert it into the training format:
```
python -m preprocessing.import_external data/incoming/seedgen_v1 --name seedgen_v1 --synthetic --check
python -m preprocessing.import_external data/incoming/seedgen_v1 --name seedgen_v1 --synthetic
```
The first command only checks. If it lists warnings (wrong units, frame rate, temperatures), stop and send them to me.

## Step 6: build, tune and train

1. Build the dataset (your real recordings + the generated data):
   ```
   python -m preprocessing.build_dataset --external seedgen_v1
   ```
   Check the printout. It should say the **test set is real recordings**, not synthetic.
2. Tune the hyperparameters (added in step 0). It runs for hours, so start it before bed:
   ```
   python -m model.tune
   ```
3. Train and compare the three models with the tuned settings:
   ```
   python -m model.compare
   ```

**Optional experiment for the report:** also build with your friend's dataset (`--external seedgen_v1,synth_v2`). Train into another folder (`python -m model.compare --out model/artifacts_with_synth`) and compare. Does the extra generic data help or hurt on your real test set?

## Step 7: results for the report

- `model/artifacts/comparison/comparison.md`: the table of the three models (accuracy, fall sensitivity, specificity, F1, phone off, out of view, speed, size).
- `model/artifacts/comparison/confusion_*.png`: a confusion matrix per model.
- `model/artifacts/tuning/`: the tuning results (what was tried, what won).
- The dashboard loads the best model by itself. Check the **AI model** page, then do a few real falls on the mattress to see it work live.

Back up `data/raw/` (the recordings) and `tools/seedgen/` right after each session.
