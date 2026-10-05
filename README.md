# FallGuard: thermal + IMU fall detection

Final Year Project. A wall-mounted low-resolution thermal camera (MLX90640, 32x24)
and a phone worn at the waist (Phyphox, accelerometer + gyroscope) are fused to
detect falls. Everything runs on the laptop; nothing is uploaded.

## Run the dashboard

    pip install -r requirements.txt
    python -m dashboard.app

Open http://127.0.0.1:5000. Have Phyphox open on the phone with remote access on,
and `PHONE_URL` in `config.py` set to the address it shows.

Until the thermal camera arrives, the **webcam** stands in for it: each webcam
image is used to find the body, turned into a 32x24 heat map, then discarded.
Point the laptop at the room (not your face at the desk) so it sees you standing,
sitting and lying down, like the real ceiling-corner sensor would.

Switch source with `THERMAL_SOURCE` in `config.py`:
`webcam` (default) / `synthetic` (no hardware) / `mlx90640` (real camera).
To test without the phone: `set MOCK_IMU=1` (Windows) before running.

## Pages
- **Monitor**: status, live heat map with posture, motion traces, today's activity, latest events
- **Events**: every possible fall and its outcome, filter, export CSV
- **Devices**: what each sensor is sending, with fixes when something is wrong
- **Settings**: room, person's name, wait before alerting, sensitivity, sound, test alert

## How detection works right now (rule-based, until the model is trained)
1. **Trigger**: a hard impact on the phone, *or* lying still on the floor for 30 s.
2. **Verify** for 25 s (configurable): if the person gets up and is not lying, no alert.
3. **Confirmed**: red alert, repeating sound, desktop notification, until someone responds.
If the phone goes silent after an impact, the fall is confirmed anyway. Missing
data never cancels an alert.

## Project layout
    config.py           all settings in one place
    capture/            sensors: thermal sources, Phyphox client, trial recorder
    preprocessing/      align, window, normalise, split -> data/processed
    model/              CNN+LSTM fusion model, training, evaluation, TFLite export
    edge/               detector, thermal posture features, SQLite storage
    dashboard/          Flask + Socket.IO web dashboard
    data/               recordings, processed sets, events.db (created when you run things)

## Recording training data
See `capture/README.md`. Stop the dashboard first, both use the webcam.
Trials recorded with the webcam are marked simulated and left out of training
by default (`ALLOW_SIMULATED=1` includes them, for pipeline testing only).

Third-party: MediaPipe selfie segmentation model (Apache 2.0) in `capture/models/`,
Socket.IO client and Barlow font (OFL) in `dashboard/static/`.
