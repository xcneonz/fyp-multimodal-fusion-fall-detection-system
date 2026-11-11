# Brief: generate training data for Kinemera from seed recordings

You're helping with a university final year project. Kinemera detects falls of older people by combining two sensors:

- **A low-resolution thermal sensor**, one of two (each seed says which): **32 × 24** pixels (modelled on the Melexis MLX90640) or **80 × 62** pixels (modelled on the Waveshare 80×62 thermal camera). It is wall-mounted, sees the room from about 2.5–3 m, and gives 8 frames per second. Each frame is a grid of **temperatures in °C**, not an image. Background is roughly 20–26 °C and the person roughly 28–34 °C. A person covers only tens of pixels at 32 × 24 (a few hundred at 80 × 62) and has no visible face or detail.
- **A phone worn at the front of the waist:** accelerometer **with gravity** in m/s² (standing still reads about 9.81), and gyroscope in rad/s, at about 50–100 samples per second, on the same clock as the thermal frames.

I've uploaded `seeds.zip`: a few **real** recordings of each activity (the seeds). Your job is to write a generator that makes many **realistic variations** of them, so a small fall detection model can be trained. The data must stay physically plausible for these two real sensors. Don't add anything a real low-resolution thermal sensor or a waist-worn phone couldn't produce.

Work in the parts below, **one at a time**, and wait for me after each part.

---

## The seed files

One `.npz` per trial. The keys:

| key | shape | meaning |
|---|---|---|
| `label` | () | the activity (list below) |
| `thermal_ts` | (N,) | thermal frame times, seconds (Unix time) |
| `thermal_data` | (N, 24, 32) or (N, 62, 80) | frames, °C, row 0 = top |
| `thermal_source` | () | which sensor: `webcam` = 32 × 24, `webcam80` = 80 × 62 |
| `acc_ts`, `acc_data` | (M,), (M, 3) | accelerometer time, x/y/z in m/s² with gravity |
| `gyr_ts`, `gyr_data` | (K,), (K, 3) | gyroscope time, x/y/z in rad/s |
| `action_start`, `action_end` | () | when the movement starts and ends, same clock as `thermal_ts` |
| `end_upright` | () | True if they end standing |

Each trial is about 2 s standing still, then the movement, then about 3 s still (for falls: lying on the floor).

The 14 labels:

| label | what it is |
|---|---|
| `fall_forward` | falls forward onto a mat, stays down |
| `fall_backward` | falls backwards, stays down |
| `fall_side` | falls sideways onto hip and shoulder, stays down |
| `fall_slow_collapse` | sinks slowly to the floor as if fainting, no hard impact, stays down |
| `sit_quickly` | drops into a chair fast |
| `bend_pick_up` | bends to pick something up, stands back up |
| `kneel` | kneels for a moment, stands up |
| `lie_down_deliberate` | lies down slowly on purpose |
| `walking` | walks across the view and back |
| `running` | runs or jogs across the view |
| `stumble_recover` | trips, catches themselves, stays standing |
| `jump` | jumps on the spot |
| `sit_on_floor` | sits down on the floor on purpose |
| `standing` | just standing, small natural movements |

---

## Part 1: inspect the seeds (report only, no generator yet)

For every seed file, report:
- label, heat sensor (32 × 24 or 80 × 62), duration, thermal frame rate, IMU sample rates;
- thermal range (min / median / max °C);
- median accelerometer magnitude while still (should be about 9.8);
- `action_start` and `action_end`, and whether they match what the data shows (the IMU and the warm area changing). If a time looks wrong, say so and say what you'd use instead;
- the **noise level** you measure: the thermal background noise (std of background pixels while the person is still), and the IMU noise while standing still. **The generator must use these measured values, not invented ones.**

Also show, for one fall seed and one non-fall seed:
- one thermal frame before, during and after the movement, as a heat map;
- the accelerometer magnitude over time, with the action times marked.

Then stop and wait for my OK.

## Part 2: the generator (`generate.py`)

Python 3, **numpy only** (plus the standard library), deterministic with `--random-seed`.

Command line:
```
python generate.py --seeds <folder of seed .npz> --out <folder> --subjects 20 --reps 4 --random-seed 1
```

### Simulated people

Make `--subjects` simulated people (`sim01`, `sim02`, ...). Each one has **fixed** traits used for all their trials:
- body size (scale 0.85–1.15);
- body temperature offset (−1.0 to +1.0 °C);
- movement speed (0.85–1.2);
- how the phone sits on the waist (a fixed rotation up to 20° about a random axis).

**Keep each seed's resolution:** a 32 × 24 seed gives 32 × 24 trials, an 80 × 62 seed gives 80 × 62 trials. Don't convert between them. I'll compare the two sensors later.

Different simulated people must differ, so the model is tested on "people" it hasn't trained on. For each simulated person, label and rep, pick a seed of that label at random and apply the variations below.

### Allowed variations (keep them in these ranges)

**Thermal:**
- **Background and person.** Separate the person from the room in the seed: estimate the background per pixel from frames where the person isn't covering that pixel, and fill gaps with nearby background.
- **Position.** Move the person to another spot: shift by up to ±20% of the width and ±12% of the height (±6 columns and ±3 rows at 32 × 24), and keep the whole body in view, unless the seed itself leaves the view. Scale the person by the subject's size times a distance factor of 0.9–1.1 (smaller when moved toward the top of the frame, i.e. further away). Use area-based resampling, not sharpening.
- **Mirror.** Flip left and right with probability 0.5.
- **Temperatures.** Shift the room by −2 to +2 °C. Add the subject's body offset to the person pixels only.
- **Noise.** Add noise at the level measured in Part 1, plus a small fixed per-pixel pattern for each simulated person, as a real sensor has.

**Timing:**
- **Speed.** Scale the speed of the movement only (from `action_start` to `action_end`) by the subject's speed. For falls (except slow collapse), keep it within 0.85–1.15, because a fall can't happen much slower.
- **Stillness.** Change the still time before the movement to 1.5–3 s and after it to 3–5 s. Do this by repeating or trimming still frames, with fresh noise.
- **Rates.** Resample the thermal frames to 8 fps with ±3% timing jitter, and the IMU to 100 Hz.

**IMU:**
- Apply the subject's phone rotation to both the accelerometer and the gyroscope, the same rotation for both.
- Scale the movement part (not gravity) by 0.9–1.1. For falls, scale the impact peak by 0.8–1.2.
- Add noise at the level measured in Part 1.
- Shift the IMU against the thermal frames by up to ±30 ms.

**Keep:**
- Thermal and IMU stay in sync after every change (same time warp on both).
- `action_start` and `action_end` must be recalculated for the new trial.

### Not allowed

- Changing what the movement is. A fall stays a fall: it keeps its impact, and the person ends on the floor. `stumble_recover` keeps the person upright.
- Mixing two seeds of different labels into one trial.
- Smoothing away the impact spike, or removing gravity from the accelerometer.
- Anything the seed's sensor can't have: more detail or sharper edges than the seeds show, faces, values outside about 15–40 °C.
- Adding "phone disconnected" or "person out of view" trials. The training code already does this itself, so don't do it twice.
- Copying a seed unchanged as a generated trial.
- Using anything except the seed files.

### Output: one folder per trial

```
<out>/
  manifest.csv              folder,label,subject,seed_file
  fall_forward_sim01_001/
    thermal.npz             thermal_ts (N,), thermal_data (N,24,32) or (N,62,80) float32 °C
    acc.csv                 t,x,y,z     (m/s², with gravity)
    gyr.csv                 t,x,y,z     (rad/s)
    metadata.json
```

- **Timestamps:** start at 0.0 for both streams, in seconds, on the same clock.
- **`metadata.json`** (exact key names):

```json
{
  "label": "fall_forward",
  "subject": "sim01",
  "is_synthetic": true,
  "generator": "kinemera-seedgen v1",
  "seed_file": "fall_forward_002_1793140000.npz",
  "sensor": "32x24",
  "action_onset_s": 2.10,
  "action_end_s": 3.05,
  "fall_onset_s": 2.10,
  "end_posture": "lying"
}
```

- `end_posture` is `"standing"` for activities that end upright, and `"lying"` or `"sitting"` otherwise.
- `fall_onset_s` is only for the four fall labels.

## Part 3: `GENERATOR.md`

A short plain-language description for my report:
- what the generator does, step by step;
- every variation and its range;
- which values come from the seeds and which were chosen;
- how simulated people work;
- what it doesn't do, and its limitations (for example, the background separation is approximate, and every simulated person is a variation of the real ones).

## Part 4: sample and self-check

Run the generator with `--subjects 2 --reps 1` and give me `sample.zip`. Then write `check_report.md`, confirming each of these for **every** trial:

- [ ] thermal shape matches the seed it came from ((N, 24, 32) or (N, 62, 80)), values roughly 15–40 °C, background around room temperature, person warmer;
- [ ] thermal at about 8 fps; IMU at about 100 Hz; both start at 0 and cover the same time span;
- [ ] median accelerometer magnitude while still is 9.3–10.3 m/s²;
- [ ] falls have a clear impact peak and end with gravity on a different axis than at the start (the body is horizontal); `fall_slow_collapse` ends horizontal without a big peak;
- [ ] non-fall activities that end upright end with gravity on the same axis as at the start;
- [ ] `action_onset_s` < `action_end_s`, both inside the trial;
- [ ] no two generated trials are identical; no generated trial equals a seed;
- [ ] the counts per label, per sensor and per simulated person.

Include the same plots as in Part 1 for two generated trials next to their seeds.

## When you're done, give me

`generate.py`, `GENERATOR.md`, `sample.zip`, `check_report.md`.
