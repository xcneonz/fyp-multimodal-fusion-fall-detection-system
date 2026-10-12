# Capture: sensors and recording

The dashboard reads the sensors and records training data itself (Record page), so there's
nothing to run here day to day. These two modules can be tested on their own:

    python -m capture.phyphox_client        # check the phone stream alone
    python -m capture.thermal_capture       # check the thermal source alone (stop the dashboard first)

## Thermal source
Picked live in the dashboard (heat view menu on Home, or Devices): **Webcam** (simulated thermal),
**Thermal camera (MLX90640)** through the Raspberry Pi Pico (see `firmware/README.md`), or
**Test pattern**. Every trial stores which source recorded it (`thermal_source`).

## Before every recording session
1. Phone on Do Not Disturb, screen on, Phyphox experiment with **Accelerometer and Gyroscope** running, remote access on.
2. Phone strapped in the SAME spot every time (waist or pocket, pick one and keep it).
3. Check `PHONE_URL` in config.py (the IP can change). The Devices page shows if gravity or the gyroscope is missing.
4. Camera across the room, whole body in view.

## Recording a trial (Record page)
- Pick the activity, press Record, do the movement, press Stop.
- Keep 1-2 seconds of stillness before and after the movement.
- Check the frames/s and samples/s shown afterwards. If a sensor shows 0, discard that trial.

## Safety
- Mattress or padded mat only. Backward falls: spotter or a mattress you trust.
- Stop when tired, tired falls make messy labels.

## After a session
Copy data/raw somewhere backed up right away.
