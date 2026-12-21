# Hardware, Boards, Sensortreiber & OTA

## 1. Bündel-Gerätetypen (`server/bundles.ts`)

13 vollständig modellierte Gerätetypen mit Normalisierung, Standardzuständen, erlaubten Optionen und Pin-Zuordnung:

| Typ | Beschreibung | Wichtige Zustände / Optionen |
|---|---|---|
| `switch` | Schaltaktor / Relais | `on` (`true`/`false`), `inverted` |
| `dimmer` | Helligkeitsdimmer | `on`, `brightness` (`0..100`) |
| `rgb` | RGB-Farblicht / LED-Streifen | `on`, `brightness`, `color` (`#RRGGBB`) |
| `rgbw` | RGBW-Licht inkl. Warmweiß-Kanal | `on`, `brightness`, `color`, `white` (`0..100`) |
| `sensor` | Digital/Analog/Bus-Sensor | Messwerte (`value`, `temperature_c`, `humidity_pct`, `co2_ppm`, …), `unit`, `driver`, `bus` |
| `button` | Taster / Eingang | `pressed`, `events` |
| `thermostat` | Heizung / Klima | `mode` (`off`/`heat`/`cool`/`auto`), `target_temp`, `current_temp`, `hysteresis` |
| `cover` | Rollladen / Jalousie | `position` (`0..100`), `tilt`, `state` (`open`/`closed`/`opening`/`closing`/`stopped`) |
| `lock` | Türschloss | `locked` (`true`/`false`), `jammed` |
| `fan` | Lüfter / Ventilator | `on`, `speed` (`0..100`), `preset` (`auto`/`low`/`medium`/`high`) |
| `camera` | Kamera / Snapshot-Endpunkt | `streaming`, `motion_detected`, `snapshot_url` |
| `alarm` | Sirene / Alarmanlage | `armed_mode` (`disarmed`/`home`/`away`/`night`), `triggered` |
| `energy_meter` | Stromzähler / Leistungsmesser | `power_w`, `voltage_v`, `current_a`, `energy_kwh`, `power_factor` |

## 2. Modulare Sensortreiber (`server/sensors.ts`)

11 vorkonfigurierte Sensortreiber mit unterstützten Bussen (`gpio`, `i2c`, `spi`, `adc`, `uart`, `1wire`), Standard-I²C-Adressen/Baudraten, Firmware-Includes und Dekodern:

- `bme280` (I²C / SPI – Temperatur, Luftfeuchte, Luftdruck)
- `sht31` (I²C – Präzisions-Temperatur & Luftfeuchte)
- `bh1750` (I²C – Umgebungslicht in Lux)
- `scd40` (I²C – CO₂ in ppm, Temperatur, Luftfeuchte)
- `mh_z19` (UART – NDIR-CO₂-Sensor)
- `dht22` (GPIO – Temperatur & Luftfeuchte)
- `ds18b20` (1-Wire / GPIO – Temperatursonde)
- `ld2410` (UART / GPIO – 24-GHz-Radarbelegung & Distanz)
- `reed_contact` (GPIO – Tür-/Fensterkontakt)
- `water_leak` (GPIO / ADC – Wasserleck-Erkennung)
- `pzem_004t` (UART – Wechselstrom-Leistungs- & Energiemessung)

## 3. Unterstützte Boards (`boards/*.json`, insgesamt 43 Profile)

Board-Dateien besitzen das Feld `verified` (`true` = verifiziertes Pinout gegen offizielles Hersteller-Datasheet/Referenz-Schaltplan, `false` = Beta-/Community-Pinout ohne vollständige Laborverifikation).

- **Verifizierte Boards (35)**:
  `adafruit-feather-esp32-s3`, `arduino-mega-2560`, `arduino-nano-esp32`, `arduino-nano-matter`, `arduino-nano`, `arduino-uno-r4-wifi`, `arduino-uno`, `esp-01s`, `esp32-cam-ai-thinker`, `esp32-h2-devkitm-1`, `esp32-wroom-d1-mini`, `esp32-wrover-kit`, `esp32c3-xiao`, `esp32c6-xiao`, `esp32s3-xiao`, `esp8266-d1-mini`, `esp8266-nodemcu`, `lilygo-t-display-s3`, `lolin-s3`, `m5stack-atom-lite`, `m5stack-atoms3`, `m5stack-core`, `m5stack-stickc`, `nrf52840-dk`, `rpi-4`, `rpi-5`, `rpi-pico-2-w`, `rpi-pico-2`, `rpi-pico-w`, `rpi-pico`, `rpi-zero-2-w`, `seeed-xiao-rp2040`, `stm32-blackpill-f411`, `teensy-40`, `teensy-41`
- **Beta / Unverifizierte Layouts (8)**:
  `esp32-devkit-30`, `esp32-devkit-38`, `esp32c3-devkitm`, `esp32c3-supermini`, `esp32c6-devkitc-1`, `esp32s2-mini`, `esp32s3-devkitc-1`, `waveshare-esp32c6-lcd-147`

## 4. Firmware-Generator, OTA & Macropad-Studio (`server/firmware.ts`, `server/ota.ts`, `server/macropad.ts`)

- Generiert Board-angepassten C++/Arduino-Quellcode für WebSocket/HTTP, optionales MQTT mit Home-Assistant-Discovery, eingebundene Sensortreiber, Deep-Sleep-Modus sowie HTTP-OTA-Updates über `/api/ota/check`, `/api/ota/download/:id` und `/api/ota/status`.
- **OTA-Integrität & Kompatibilität**: Upload prüft Base64 und optionale `expected_sha256`; Deployment und Download verifizieren Chip-/Board-Kompatibilität, Dateigröße sowie aktuelle SHA-256-Prüfsumme auf der Festplatte und binden OTA-Status-Updates strikt an das jeweilige Gerät (`job.device_id === dev.id`).
- **Macropad Studio**: Unterstützt direkte GPIO-Taster sowie konfigurierbare Schalter-Matrix-Scanrichtungen (`rows_out_cols_in` und `cols_out_rows_in`) inkl. automatischer Pin-Zuweisung und board-/variantenspezifischer Pin-Verfügbarkeit (z. B. ESP32-S3-DevKitC-1 vs. LilyGO T-Display S3 / klassischer ESP32).
- **Wichtiger Hinweis zu Hardware-Tests**: Protokolle, Datenbank, API, Firmware-Codegen und Web-UI wurden automatisiert getestet (inkl. lokaler Mock-TCP-MQTT-Broker-, Mock-HTTP- und Playwright-Browser-Tests). Physisches Flashen über Web Serial / `arduino-cli`, echte BLE-Geräte am Linux-Adapter, Zigbee-USB-Dongles sowie mobile OS-Installationsdialoge hängen von echter Ziel-Hardware ab und müssen vor Ort am Gerät geprüft werden.
