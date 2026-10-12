# FallGuard: thermal + IMU fall detection

Final Year Project. A wall-mounted low-resolution thermal camera (MLX90640, 32x24)
and a phone worn at the waist (Phyphox, accelerometer + gyroscope) are fused to
detect falls. Everything runs on the laptop; nothing is uploaded.

## Run the dashboard

    pip install -r requirements.txt
    python -m dashboard.app

Open http://127.0.0.1:5000. The first time, it asks you to create the **admin account**.
Then add caregivers and family members on the **People** page. Have Phyphox open on the phone with remote access on,
and `PHONE_URL` in `config.py` set to the address it shows.

Until the thermal camera arrives, the **webcam** stands in for it: each webcam
image is used to find the body, turned into a 32x24 heat map, then discarded.
Point the laptop at the room (not your face at the desk) so it sees you standing,
sitting and lying down, like the real ceiling-corner sensor would.

Switch the thermal source on the **Devices** page (admin): Webcam / Thermal camera / Test pattern.
It changes straight away, no restart. The real camera runs through a Raspberry Pi Pico:
see `firmware/README.md` (ready-made `.uf2` files for Pico, Pico W, Pico 2, Pico 2 W).
`THERMAL_SOURCE` in `config.py` (or `set THERMAL_SOURCE=...`) only sets the starting choice.
To test without the phone: `set MOCK_IMU=1` (Windows) before running.

## Accounts and roles
Everyone signs in. What each role gets:

| | Admin | Caregiver | Family member |
|---|---|---|---|
| Home | live heat view, motion graphs | live heat view, motion graphs | calm view: how they're doing, care team, last check-in (no live heat view) |
| Fall alert | full screen at once | full screen at once, responds or marks a false alarm | told the care team is on it; full screen only when **escalated** |
| Care log | read, check-ins, notes | check-ins, notes, answers check-in requests | reads, **asks for a check-in** |
| Events | replay, notes, teach the model, export | replay, notes, teach the model, export | replay and notes (read only) |
| On duty switch | | yes | |
| Settings | everything, incl. escalation | alert sensitivity, wait time, sound | own account and notifications |
| People + activity log, Record | yes | | |

**Escalation chain:** fall confirmed -> on-duty caregivers alerted -> no response within
2 min (Settings, 30 s to 15 min) -> family alerted too, with the caregivers' phone numbers.
If no caregiver is on duty, the family is alerted straight away (can be turned off).
Every response is saved on the event (who responded, how fast, whether the family was alerted).

Security: passwords are stored as salted hashes (scrypt), 5 wrong passwords locks an account for
5 minutes, new accounts get a temporary password that must be changed at first sign-in,
turning an account off signs it out at once, changing a password signs out other devices,
and every request that changes something is checked against cross-site requests.
Forgot the admin password? `python -m edge.users reset <username>` prints a temporary one.

**Phones on the same Wi-Fi** (family, caregivers): start with `set DASHBOARD_HOST=0.0.0.0`
(Windows) before `python -m dashboard.app`; it prints the link to open on the phone.

## Pages
- **Home**: status, live thermal view (heat or 3D), rewind the last 60 s, motion traces, today's activity, latest events
- **Events**: every possible fall with a replay of its clip (heat + phone motion, slow motion), what happened step by step,
  and "Teach the model": save the clip as a labelled training example. Filter, export CSV.
- **Record**: record labelled training trials, synced, in the training format
- **Devices**: what each sensor is sending, with fixes when something is wrong
- **Care log**: check-ins, notes, family check-in requests and alerts on one timeline
- **People** (admin): add people, set roles, reset passwords, turn accounts off; activity log
- **Settings**: room, person's name, wait before alerting, sensitivity, who gets alerted, sound, test alert, your account

## Event clips
Every possible fall saves `data/clips/event_<id>.npz`: 10 s before it started and 6 s after
(same keys as a recording: thermal_ts, thermal_data, acc_ts, acc_data, gyr_ts, gyr_data).
Saving a clip from the Events page writes a normal trial into `data/raw/`, so real false
alarms become training data for the model.

## How detection works
1. **Trigger**: the trained model is confident it's a fall for about a second **and** the sensors agree
   (a phone jolt, or the camera sees the person low or on the floor, and not clearly standing).
   With no trained model, simple rules take over: a hard impact on the phone, a quick drop from upright
   to lying, or lying still on the floor for 30 s. Posture must hold ~1 s to count, and there's a 15 s
   pause after each check, so one odd frame can't start alarms.
2. **Verify** for 25 s (configurable): if the camera sees them back on their feet, or they get up and
   move, no alert.
3. **Confirmed**: red alert, repeating sound, desktop notification, until someone responds.
If the phone goes silent after an impact, the fall is confirmed anyway. Missing
data never cancels an alert.

## Project layout
    config.py           all settings in one place
    capture/            sensors: thermal sources, Phyphox client
    preprocessing/      align, window, normalise, split -> data/processed
    model/              the three models (models.py), training + comparison (compare.py), first version in legacy/
    edge/               detector, activity tracker, event clips, recorder, thermal posture features, SQLite storage,
                        users.py (accounts, care log, activity log)
    dashboard/          Flask + Socket.IO web dashboard, auth.py (sign-in and role checks)
    data/               recordings, processed sets, events.db (created when you run things)

## Training and comparing models
    python -m preprocessing.import_external <folder> --name friend_v1   # convert someone else's dataset (once)
    python -m preprocessing.build_dataset --external all                 # windows + train/val/test split
    python -m model.compare                                              # train + test all three models

- `import_external` reads folder-per-trial datasets (the format in `docs/fall-dataset-spec.html`, or the
  first synthetic sample), maps their labels to ours and warns about wrong units, frame rates or clocks.
  Converted trials go to `data/external/<name>/`.
- `build_dataset` splits by **person** whenever trials have participant IDs, so the test set is people the
  model never trained on. Synthetic data never goes into the test set once real recordings exist.
- `compare` trains a Random Forest (hand-made features), the CNN+LSTM fusion model and a 3D-CNN fusion model
  on the same split and writes `model/artifacts/comparison/`: a results table (`comparison.md/.csv`),
  a chart and a confusion matrix per model. Fall vs not-a-fall is scored the way the dashboard will
  use it: fall probability = sum of the four fall activities, alert above 0.5.
- **Phone off.** Each model is also tested with the phone signal removed (the phone disconnects in real
  life). Training adds copies of 30% of the windows with the phone blanked, so the models learn to cope.
  Without that, the Random Forest called every still window a fall whenever the phone was off.
  The model the dashboard picks is the one with the best fall F1 averaged over "with phone" and "phone off".

## The AI model in the dashboard
After `python -m model.compare`, the dashboard loads the best model by itself (or the one picked on the
**AI model** page) and runs it every half second on the last second of heat frames + IMU.

- **Home** shows what the AI sees (13 activities plus standing) and its fall probability.
- **A fall check starts** when the AI is above the threshold (default 60%, set on the AI model page) for
  about a second **and** the sensors agree: the phone felt a real jolt, or the thermal view shows the
  person low or on the floor. The AI alone can't raise an alarm. Then the usual "did they get up?"
  verification runs before anyone is alerted.
- **AI model page** (admin, caregiver): live fall probability and per-activity bars, the threshold,
  AI vs the old rules, the three trained models with their test scores, confusion matrices,
  and per-activity results. Admin can switch the active model.
- No trained model on the laptop yet? The dashboard falls back to the old rules automatically.

Labelling: datasets that come with action start/end times are labelled second by second (before the
action = "standing", during = the activity, after = the activity if the person stays down, else standing).
Thermal frames have the room temperature subtracted before the model sees them, so it works the same in
warm and cold rooms.

## Recording training data
Use the **Record** page in the dashboard (protocol and safety notes in `capture/README.md`).
Trials recorded with the webcam are marked simulated and left out of training
by default (`ALLOW_SIMULATED=1` includes them, for pipeline testing only).

Third-party: MediaPipe selfie segmentation model (Apache 2.0) in `capture/models/`,
Socket.IO client and Mona Sans font (OFL) in `dashboard/static/`.
