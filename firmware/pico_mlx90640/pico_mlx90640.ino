/*
  FallGuard thermal camera firmware for the Raspberry Pi Pico / Pico W / Pico 2.

  Reads the MLX90640 (32x24) over I2C and prints one line per frame over USB:
      T,<millis>,<768 temperatures in degC, row by row, top-left first>
  Status lines start with '#', e.g. "# READY" or "# ERROR ...". The dashboard
  (capture/thermal_capture.py, PicoThermal) reads these lines.

  Wiring (STEMMA QT cable):
      red    -> 3V3(OUT)  pin 36
      black  -> GND       pin 38
      blue   -> GP4 (SDA) pin 6
      yellow -> GP5 (SCL) pin 7

  Build: Arduino IDE + "Raspberry Pi Pico/RP2040" boards by Earle Philhower,
  library "Adafruit MLX90640". See firmware/README.md.
*/
#include <Wire.h>
#include <Adafruit_MLX90640.h>

Adafruit_MLX90640 mlx;
float frame[32 * 24];
unsigned long lastStatus = 0;

void setup() {
  Serial.begin(115200);                 // USB serial; the number is ignored over USB
  pinMode(LED_BUILTIN, OUTPUT);

  Wire.setSDA(4);
  Wire.setSCL(5);
  Wire.begin();
  Wire.setClock(1000000);               // 1 MHz: needed to keep up with 8 full frames per second

  while (!mlx.begin(MLX90640_I2CADDR_DEFAULT, &Wire)) {
    Serial.println("# ERROR MLX90640 not found. Check the 4 wires (red 3V3, black GND, blue GP4, yellow GP5).");
    digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN));   // LED blinks = no sensor
    delay(1000);
  }
  mlx.setMode(MLX90640_CHESS);
  mlx.setResolution(MLX90640_ADC_18BIT);
  mlx.setRefreshRate(MLX90640_16_HZ);   // 16 half-frames/s = 8 full frames/s
  Serial.println("# READY MLX90640 32x24 at 8 frames per second");
  digitalWrite(LED_BUILTIN, HIGH);      // LED on = streaming
}

void loop() {
  if (mlx.getFrame(frame) != 0) {
    if (millis() - lastStatus > 2000) {
      Serial.println("# WARN bad frame, retrying");
      lastStatus = millis();
    }
    return;
  }
  Serial.print("T,");
  Serial.print(millis());
  for (int i = 0; i < 32 * 24; i++) {
    Serial.print(',');
    Serial.print(frame[i], 2);
  }
  Serial.println();
}
