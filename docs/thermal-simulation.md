# The simulated heat sensors

Kinemera uses no thermal hardware. Both heat sensors it can switch between are simulated from the
laptop's webcam (`capture/thermal_capture.py`). This note says what each simulation copies from the real sensor,
what it can't copy, and how the rest of the system uses it. It's written to be quoted in the report.

In the app both are presented as the sensors they stand in for: **"Thermal sensor, 32×24"** and **"Thermal
sensor, 80×62"**. The app never says "webcam" or "simulated"; this note is where that's stated.

Switching: admins and caregivers (and the family member who runs a home kit) pick 32×24 or 80×62 from the menu on
the Home heat view, or on the Devices page. No developer mode is needed. Switching is refused while an alert is open.
The choice is saved as the `thermal_source` setting:
- `webcam`: 32×24;
- `webcam80`: 80×62.

## The two sensors

| | Melexis MLX90640 | Waveshare long-wave IR thermal camera module, 80x62 |
|---|---|---|
| Setting value (name in the app) | `webcam` ("Thermal sensor, 32×24") | `webcam80` ("Thermal sensor, 80×62") |
| Resolution | 32 x 24 pixels (768) | 80 x 62 pixels (4,960) |
| Field of view | 55° x 35° or 110° x 75° (two versions) | 45° x 45° (basic) or 90° x 68° (wide-angle, the one modelled) |
| Frame rate | programmable, 0.5 to 64 Hz | up to 25 fps |
| Noise (NETD) | 0.1 K RMS at 1 Hz refresh rate | 150 mK RMS at 1 Hz refresh rate |
| Spectral band | far infrared | 8 to 14 µm |
| Object temperature range | -40 to 300 °C | -20 to 400 °C |
| Simulated at | 8 fps | 8 fps |

Sources:
- Melexis, MLX90640 datasheet: https://media.melexis.com/-/media/files/documents/datasheets/MLX90640-datasheet-melexis.pdf
- CNX Software, "Waveshare thermal imaging camera module ... 80x62 resolution, dual FOV options (45°/90°)", 14 May 2024:
  https://www.cnx-software.com/2024/05/14/waveshare-thermal-imaging-camera-module-raspberry-pi-hat-or-usb-c-model-80x62-resolution-dual-fov-options-45-90/
- Waveshare product page, "Long-wave IR Thermal Imaging Camera Module, 80x62 Pixels".

8 fps is used for both because it's within both sensors' limits and it's what the model was built around: one window
is 8 frames, about one second (`THERMAL_HZ`, `WINDOW_FRAMES` in `config.py`).

## How a frame is simulated

The same steps for both sensors (`WebcamThermal`; `Waveshare80Thermal` only changes the grid size):

1. **Body mask.** Each webcam image is used only to find where a person is, then thrown away.
   - It uses the MediaPipe selfie-segmentation model, also run on the image turned 90° both ways so a person lying on the floor is found too.
     The turned passes count only where they're at least 60% sure (`TURNED_SURE`): below that they half-see furniture
     as someone lying there, which showed up as faint "ghost" shapes after the person had stood up.
   - The mask is built at twice the sensor's grid: 64 x 48 for the 32x24 sensor (exactly as before), 160 x 124 for the 80x62 one.
   - Only whole people give off heat: separate pieces smaller than 1% of the view or a fifth of the biggest piece
     (`MIN_PIECE`) are dropped, and faint haze is kept only right next to a kept piece. A real sensor shows a person
     or doesn't; it has no half-sure guesses.
   - It's smoothed over time (60% new, 40% previous frame), since a thermopile can't flicker like a camera mask.
2. **Temperatures** at the mask's resolution:
   - The room is 23.8 °C at the top of the view down to 23.0 °C at the bottom (warmer near the ceiling).
   - Furniture, doors and windows show faintly, as they do on a real thermal camera, where surfaces in a room differ by
     a degree or two. Each surface's offset comes from how bright it is (`SCENE_C`, 0.6 °C per 64 grey levels, compared
     with the room's middle brightness), blurred because heat spreads (`SCENE_SIGMA`). Shade and dark furniture read up
     to 1.2 °C cooler (`SCENE_COOL_C`); lamps, screens and lit surfaces read at most 0.6 °C warmer (`SCENE_WARM_C`).
     The warm side is kept small on purpose: something only counts as a body at 2.5 °C above the room, and a warm
     lamp next to a person's edge shouldn't make them look bigger. The room picture is only updated where nobody is
     (5% a frame, `SCENE_RATE`), so a person leaves no ghost behind.
     Checked on the 17 saved replay clips with a harsh made-up room: the live model's fall chance moved 0.009 on
     average, with the same top guess on 512 of 517 windows. Training data `synth_v2` already has room variation
     of this size (0.3–0.8 °C).
   - Clothing is 29.4 to 31.0 °C (30.2 °C at mid brightness); darker fabric reads a little warmer, taken from the image's
     brightness blurred over one sensor pixel (`SHADE_SIGMA`), so folds and patterns in the fabric never show.
   - Bare skin is 33.8 °C.
3. **The sensor's grid.** The temperatures are averaged onto the grid (32 x 24 or 80 x 62, `cv2.INTER_AREA`), so each pixel is the mean over its footprint, as a thermopile pixel is.
4. **Optics.** A 3 x 3 Gaussian blur, σ = 0.6 sensor pixels (`BLUR_SIGMA`), the same for both grids.
5. **Noise,** the same values for both sensors:
   - `FIXED_NOISE_C = 0.08` °C: fixed-pattern noise. Each pixel has its own offset, the same for the whole session (seed 7).
   - `FRAME_NOISE_C = 0.12` °C: temporal noise, drawn fresh for every frame.

   These are the values the 32x24 simulation has always used. The 80x62 one uses exactly the same numbers rather than
   a separate estimate. For comparison, the datasheets quote 0.1 K (MLX90640) and 0.15 K (Waveshare) at a 1 Hz refresh
   rate. Both sensors are noisier at 8 fps than at 1 Hz, and neither datasheet figure is at 8 fps, so the values were
   left as they were.

## What the simulation copies, and what it can't

It copies each sensor's **resolution**, **frame rate**, **footprint averaging**, **optical blur** and **noise**, and it
only ever outputs a temperature grid: no colour, no picture.

It can't copy:
- **The field of view.** What's in the frame is whatever the webcam's own lens sees. The simulation doesn't reproduce 55° x 35°, 110° x 75° or 90° x 68°.
- **The exact shape of the image.** Webcam images are 4:3. The 80x62 grid is 1.29:1, so an 80x62 frame is about 3% narrower than the scene. Reducing it to 32x24 for the model brings it back to 4:3.
- **Real surface temperatures.** Where the person is comes from the camera; how warm each part is comes from the fixed values above, not from measurement.

One webcam-only cue is used: **where bare skin is, found from the image's colour (YCrCb)**, and clothing and room
warmth from brightness. A real thermal camera would show exposed skin as the warmest surface too, but it would find it from
heat, not colour. At 32x24 this barely shows. At 80x62, face and hands appear as slightly warmer patches. The grid is
far too coarse to show who someone is.

## The model and the detector always see 32x24

Whichever sensor is chosen, everything that makes a decision gets a 32x24 frame:
- the trained model (`edge/model_runtime.py`);
- the posture and position features (`edge/thermal_features.py`);
- the fall detector (`edge/detector.py`);
- the activity tracker;
- the wellbeing checks.

An 80x62 frame is reduced by **area averaging** (`preprocessing.windowing.to_model_grid`, `cv2.INTER_AREA`): each
32x24 cell is the mean of the finer pixels it covers. That's the same scene seen through a coarser grid. It is not a
crop, and it doesn't skip pixels. It is done in one place, in the dashboard's thermal loop: `frame` is the sensor's own
frame and `model` is its 32x24 version.

Why: the model was trained on 32x24 windows (8 x 24 x 32), and every pixel threshold in the detector (body area,
posture shape, beds and sofas) is in 32x24 cells. Reducing the 80x62 frame keeps all of that working with no
retraining. The 80x62 sensor's benefit is the clearer picture for people looking at it, not different decisions.

The full 80x62 frame is used only where people look at it:
- the live heat view;
- the fall replay clips (`edge/clips.py`);
- recordings on the Record page (`edge/recorder.py`);
- the view on which beds and sofas are marked.

## Files and marked areas

- **Clips and recordings** store frames at the sensor's own size: `thermal_data` is (frames, 24, 32) or
  (frames, 62, 80), and the array's shape is the frame size. Old 24x32 files load and play exactly as before.
  - If the source is switched part-way through a clip or recording, all its frames are reduced to 24x32 so the file has one size.
  - Recordings are tagged `webcam` or `webcam80` (which sensor recorded them); both are used for training.
  - Training reduces 62x80 recordings to 24x32 when it cuts windows (`preprocessing/windowing.py`, `trial_windows`). 24x32 data is used unchanged.
- **Beds and sofas** (`rest_zones`) stay in 32x24 cells, the grid the detector checks them on. On the 80x62 view
  they're scaled for drawing, so a bed marked with either sensor covers the same part of the room with the other.

## Checks

`tests/test_thermal_grid.py` (part of `python tests/run_tests.py`) checks:
- the 62x80 to 24x32 reduction averages rather than skips;
- standing and lying read the same on both grids;
- a marked bed catches the same body in either mode;
- old and new clips and recordings load;
- training windows are (8, 24, 32) for both sizes;
- the two simulations differ only in grid size.

`python selfcheck.py` checks that an 80x62 frame reaches the model as 32x24 and still reads standing as standing.
