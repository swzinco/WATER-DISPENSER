# ESP32 firmware

PlatformIO project (Arduino framework) for the dispenser controller: network link (the ESP32's own WiFi for the demo, or 4G through the N58), setup page, DWIN display, screen flow, dispenser and order handling (ARCHITECTURE.md §8–10).

## Origin

From the TrackBot Gateway ESP32 firmware (`D:\TRACKBOT_GW\TRACKBOT_GW\firmware\esp32`):

| File | |
|---|---|
| `include/N58Link.h`, `src/N58Link.cpp` | taken; HTTP POST and cloud Modbus messages removed; `publish(..., retain)`, `$time$` (`utcNow()`), `signalBars()` added; publishing needs only the handshake (the N58 queues while offline) |
| `include/board.h` | TrackBot's layout; pins for our board still to confirm (tracker P0.3) |
| `build_stamp.py`, `platformio.ini` | taken; only ArduinoJson kept as a library |
| `src/main.cpp` | new; settings builder and console commands follow TrackBot's |
| `Dwin`, `App`, `Dispenser` | new: display driver, screen flow + orders, pump and flow sensor |
| `Net`, `WifiLink`, `Settings`, `SetupPortal` | new: link interface (N58Link and WifiLink implement it), WiFi + esp-mqtt link, settings in NVS, setup hotspot and page |

Not taken: Modbus, web UI, alarms, login, tags, RTC, ConfigStore, firmware update.

## Setup

1. Copy `include/device_config.example.h` to `include/device_config.h` and fill in the broker, its password and a setup hotspot password. That file is git-ignored; never commit it. Its values are only first-boot defaults.
2. Build and flash: `pio run -t upload`, then `pio device monitor` (115200). App partition: `min_spiffs.csv` (1.9 MB, OTA kept).
3. With no WiFi network saved the machine starts in **setup mode**: join the hotspot `Satvam-<id>-Setup` (password = `SETUP_AP_PASSWORD`) with a phone; the settings page opens by itself (or go to http://192.168.4.1). Pick the WiFi, check the cloud settings, **Save**, then press the BOOT button once for normal mode.

**Setup button:** one press of the board's **BOOT** button (or console `setup`) switches between normal mode and setup mode; nothing else switches it (Save keeps setup mode, there is no timeout). Each switch restarts the ESP32, about 2 s. In setup mode the machine is the hotspot, shows *Temporarily out of service* and sells nothing; refused while water is running. The page has no login, so it only runs in setup mode, never on the shop's WiFi. Passwords are never sent to the browser; an empty password field keeps the saved one.

**Watchdog:** if `loop()` stops for 5 s the ESP32 restarts; the pump output is switched off on the first line of `setup()`, and an order cut off this way is reported `failed HW_FAULT` after the restart. The status message carries `"boot"` (power-on, restart, watchdog, crash, brown-out...); the dashboard shows it after an unexpected start.

Status LED (GPIO2): on = online, off = offline, blinking = setup mode, flicker = BOOT button pressed.

Console commands (type `help` for the list):

| Command | |
|---|---|
| `net`, `cfg`, `setup`, `restart` | link status; settings (no passwords); enter or leave setup mode; restart |
| `freeze` | hang on purpose to test the watchdog (the ESP32 must restart within 5 s) |
| `n58`, `n58 q`, `n58 reboot`, `n58 trace on\|off`, `n58 raw <text>` | N58 link (4G only) |
| `dwin`, `dwin trace on\|off`, `page <n>`, `key <hex>` | display |
| `app`, `status` | screen flow state; publish the status now |
| `disp` | dispenser settings and last result |
| `disp mode flow\|timed`, `disp ppl <n>`, `disp msml <n>`, `disp level off\|low\|high` | dispenser settings, kept in NVS |
| `test <ml>`, `stop` | bench dispense with no order (nothing sent to the cloud); stop the pump |
| `pump on\|off`, `valve on\|off` | drive the pump and valve by hand for testing and priming (not while dispensing; both off after 30 s) |
| `disp vlead <ms>`, `disp vlag <ms>` | valve opens this long before the pump starts (default 100) / closes this long after it stops (default 300) |

## What it does

- **WiFi** (demo): connects to the saved network and straight to the broker with ESP-IDF's esp-mqtt (QoS 1, auto-reconnect, client ID and user = machine ID, last will `{"online":false}` retained on `wd/<id>/status`). Time from NTP; network bars from the WiFi signal (≥ −60 dBm 4, ≥ −70 3, ≥ −80 2, else 1). Publishing only queues (the MQTT task sends), so the pump stop never waits on the network.
- **4G**: runs the handshake with the N58 and sends it the same MQTT settings.
- Publishes `{"online":true,"state":...,"net":"WiFi"}` retained to `status` after every (re)connect, on every state change and every 60 s. States: `STARTING`, `IDLE`, `BUSY` (QR page), `DISPENSING`, `OUT_OF_SERVICE`.
- Screen flow (ARCHITECTURE §10.1): Starting → Welcome → Choose → QR (90 s) → Dispensing (progress bar) → Thank you (5 s) → Welcome; Out of service when offline for 10 s or the tank switch says low.
- `{"type":"dispense","orderId","ml","expiresAt"}` on `cmd`. Checks in order, each answered on `evt` with `failed`:
  `BAD_COMMAND` (size not 250/500/1000), `DUPLICATE` (one of the last 20 accepted orderIds, kept in NVS),
  `EXPIRED` (network time from the N58 is past `expiresAt`; with no network time yet it is accepted), `BUSY`, `LOW_WATER`.
  Otherwise `ack`, then `done {orderId, ml, durationMs}` or `failed {orderId, reason, ml}` with `NO_FLOW`, `TIMEOUT`, `LOW_WATER` or `HW_FAULT`.
  Events are queued and sent again until the N58 takes them. An order cut off by a reset is reported `failed HW_FAULT` with ml 0 after the restart.
- `{"type":"config"}` with any of `mode` (`flow`/`timed`), `pulsesPerLitre`, `msPerMl`, `levelSwitch`, `levelLowIsHigh`: saved to NVS.
- `{"type":"ping"}` → `{"type":"pong"}`.

## Dispenser

- Flow mode (default): counts falling edges on `FLOW_SENSOR_PIN` and stops at `ml × pulsesPerLitre / 1000` (default 450 pulses/L, YF-S201 nominal; calibrate with `test 1000` and a measuring jug). No pulse for 3 s → `NO_FLOW`.
- Timed mode: runs for `ml × msPerMl` (default 30 ms/ml, about 2 L/min).
- Both: pump (`PUMP_RELAY_PIN` GPIO4, relay 1) and solenoid valve (`VALVE_RELAY_PIN` GPIO33, relay 2) are separate outputs for a low-level trigger relay module (LOW = on; `RELAY_ON`/`RELAY_OFF` in board.h), both set to off first thing at boot. Start: valve opens, pump starts `valveLeadMs` later; stop: pump off at once, valve closes `valveLagMs` later; hard timeout 2 × `ml × msPerMl` (at least 10 s), capped 10 s below the cloud's T_max for that size (60 / 90 / 150 s) so the machine always reports before the cloud gives up.
- GPIO34/35 have no internal pull-ups: the flow sensor and level switch need external pull-ups.
