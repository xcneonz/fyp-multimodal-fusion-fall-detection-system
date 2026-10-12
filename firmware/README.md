# Thermal camera firmware (Raspberry Pi Pico + MLX90640)

The Pico reads the MLX90640 and sends 8 frames per second to the laptop over USB.

## 1. Pick the file for your board

| Board | File |
|---|---|
| Raspberry Pi Pico | `fallguard-thermal-pico.uf2` |
| Raspberry Pi Pico W | `fallguard-thermal-pico-w.uf2` |
| Raspberry Pi Pico 2 | `fallguard-thermal-pico2.uf2` |
| Raspberry Pi Pico 2 W | `fallguard-thermal-pico2-w.uf2` |

## 2. Flash it (one time)
1. Wire the camera first, with the USB unplugged: red to 3V3(OUT) pin 36, black to GND pin 38,
   blue to GP4 pin 6, yellow to GP5 pin 7.
2. Hold the **BOOTSEL** button on the Pico, plug the USB cable into the laptop, then let go.
3. A drive called `RPI-RP2` (or `RP2350` on a Pico 2) appears. Drag the `.uf2` file onto it.
4. The drive disappears by itself. Done: the Pico now runs the camera every time it's powered.

The Pico's LED: **on** = streaming, **blinking** = it can't find the camera (check the 4 wires).

## 3. Use it
Start the dashboard, sign in as admin, open **Devices**, and choose **Thermal camera**.
It finds the Pico by itself. If it doesn't:
- Close anything else using the port (Arduino Serial Monitor, Thonny).
- Set the port by hand: `set PICO_PORT=COM5` before `python -m dashboard.app`
  (Device Manager > Ports shows the number).
- Picture mirrored? `set PICO_FLIP=h` (left-right), `v` (upside down) or `hv` (both).

Quick test without the dashboard: `python -m capture.thermal_capture` with `THERMAL_SOURCE=mlx90640`
prints the frame rate and temperatures.

## Editing the firmware (optional)
`pico_mlx90640/pico_mlx90640.ino` is the source. To rebuild: Arduino IDE, add the board package
"Raspberry Pi Pico/RP2040" by Earle Philhower, install the library "Adafruit MLX90640", choose
your board, then Sketch > Export Compiled Binary.

Output format, one line per frame:
`T,<millis>,<768 temperatures in degC, row by row starting top-left>`.
Lines starting with `#` are status messages.
