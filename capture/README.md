# Capture: recording protocol

Run everything from the project root (the folder with config.py).

    python -m capture.phyphox_client        # check the phone stream alone
    python -m capture.thermal_capture       # check the thermal source alone
    python -m capture.sync_recorder         # record trials (interactive)

Stop the dashboard before recording: only one program can use the webcam at a time.

## Thermal source
`THERMAL_SOURCE` in config.py: `webcam` until the MLX90640 arrives, then `mlx90640`.
Every trial file stores which source recorded it (`thermal_source`). Webcam and
synthetic trials are skipped by `build_dataset` unless `ALLOW_SIMULATED=1`, so
practice data can't leak into the real training set.

## When the camera arrives
Set `THERMAL_SOURCE = "mlx90640"`, run `python -m capture.thermal_capture`, and note
the fps it prints. Over the USB adapter it may be lower than 8. That's fine, just
note the number, the window sizes may need adjusting.

## Before every session
1. Phone on Do Not Disturb, screen on, Phyphox experiment with **Accelerometer and Gyroscope** running, Remote access on.
2. Phone strapped in the SAME spot every time (waist or pocket, pick one and keep it).
3. Check `PHONE_URL` in config.py (the IP can change). The Devices page in the dashboard tells you if gravity or the gyroscope is missing.

## Recording a trial
- Pick activity, trial number, Enter to start, do the movement, Enter to stop.
- Keep 1-2 seconds of stillness before and after the movement.
- The script prints frames/s and samples/s after each trial. If a sensor shows 0, don't keep that trial.

## Safety
- Mattress or padded mat only. Backward falls: spotter or a mattress you trust.
- Stop when tired, tired falls make messy labels.

## After a session
Copy data/raw somewhere backed up right away.
