# N58 firmware (4G + MQTT)

Neoway N58 OpenCPU app for the Satvam water dispenser. It brings up LTE, keeps the MQTT connection to the cloud and relays messages to and from the ESP32 over UART. It stores no settings: the ESP32 sends the MQTT settings in a handshake after every boot of either side. Protocol: [ARCHITECTURE.md §9](../../docs/ARCHITECTURE.md).

## Origin

Extracted from the TrackBot Gateway N58 firmware (`D:\TRACKBOT_GW\TRACKBOT_GW\N58\CT_Zinco_MQTT_V1.0`, `main.c` v0.2.2, commit `04d8517`):

| Part | |
|---|---|
| SIM check, network, data call, signal (CSQ) | kept |
| MQTT connect / reconnect / subscribe / publish, TLS option | kept |
| UART framing, `hello` / `cfg_req` / `cfg_mqtt` handshake | kept (HTTP part of the handshake removed) |
| Cloud Modbus gateway (`request/#`, `$mb_req$`) | removed |
| HTTPS POST client (`$cfg_http$`, `$http_body$`) | removed |
| Last will (`will_topic`, `will_payload`, `will_retain` in `$cfg_mqtt$`) | added |
| Retained publish (`"retain":true` in `$config_mqtt_data$`) | added |
| Offline queue: 10 messages while MQTT is down | added |
| NTP sync (from the WattSwap reference in the same folder) and `$time$` to the ESP32 | added |

## Build

The SDK (about 1 GB, compiler included) is **not** in this repository. A copy of the TrackBot SDK folder without its `main.c` lives in `D:\N58_SDK`.

```bat
firmware\n58\build.bat     rem uses %N58_SDK%, else D:\N58_SDK
firmware\n58\build.bat E:\sdk rem or pass the SDK folder
```

The script copies `src\main.c` and `CMakeLists.txt` into the SDK, builds there, and puts `SATVAM_WD_N58_V<version>.pac` in `firmware\n58\out\` (not committed). The compiler log is `<SDK>\log.txt`.

Flash the `.pac` with the Neoway download tool, the same way as TrackBot.

## Settings to check

| Setting | Where | Now |
|---|---|---|
| APN | `DEFAULT_APN` in `src/main.c` | `airtelgprs.com` (TrackBot's). Set it for the SIM in the machine |
| UART | `STM_UART`, `STM_UART_BAUD` | N58 UART2 (module pins 69/70), 115200 |
| Version | `APP_VERSION_STR` and the target name in `CMakeLists.txt` | 0.1.0 |

## Debug

The N58 logs to its USB serial port (`[HS]`, `[CFG]`, `[Q]`, `[TIME]`, `NTP`, `MQTT` lines). The MQTT password is never logged.
