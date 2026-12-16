# ESP32 firmware

PlatformIO project (Arduino framework) for the dispenser controller: N58 link now; DWIN display, dispenser and the order state machine next (ARCHITECTURE.md §10).

## Origin

From the TrackBot Gateway ESP32 firmware (`D:\TRACKBOT_GW\TRACKBOT_GW\firmware\esp32`):

| File | |
|---|---|
| `include/N58Link.h`, `src/N58Link.cpp` | taken; HTTP POST and cloud Modbus messages removed; `publish(..., retain)`, `$time$` (`utcNow()`), `signalBars()` added; publishing needs only the handshake (the N58 queues while offline) |
| `include/board.h` | TrackBot's layout; pins for our board still to confirm (tracker P0.3) |
| `build_stamp.py`, `platformio.ini` | taken; only ArduinoJson kept as a library |
| `src/main.cpp` | new; settings builder and console commands follow TrackBot's |

Not taken: Modbus, web UI, alarms, login, tags, RTC, ConfigStore, firmware update.

## Setup

1. Copy `include/device_config.example.h` to `include/device_config.h` and fill in the broker and password. That file is git-ignored; never commit it.
2. Build and flash: `pio run -t upload`, then `pio device monitor` (115200).

Console commands: `n58`, `n58 q`, `n58 reboot`, `n58 trace on|off`, `n58 raw <text>`, `status`.

## What stage 1 does

- Runs the handshake with the N58 and sends it the MQTT settings for `wd/<id>`, with the last will `{"online":false}` (retained) on `wd/<id>/status`.
- Publishes `{"online":true,"state":"IDLE",...}` retained to `status` after every (re)connect and every 60 s.
- Answers `{"type":"ping"}` on `wd/<id>/cmd` with `{"type":"pong"}` on `evt`; prints every other command.
