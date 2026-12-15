# DWIN screen layout

Display: **DMG10600C070_03WTC** (7", 1024 x 600, landscape). Generated from `design/spec.js` by `design/gen-layout.js`: edit the spec, not this file.

## Files

| Folder | What | Use |
|---|---|---|
| `design/out/backgrounds/` | `NN_name.bmp`, 24-bit, 1024x600, no live values | Page backgrounds in DGUS II. The number prefix is the page id |
| `design/out/preview/` | Same pages with sample values | How the customer sees it |
| `design/out/overlay/` | Preview + outline and VP / key code of every control | Placing controls in DGUS |
| `design/out/icons/` | `net_0_offline` .. `net_4` (56x40), `bar_full` (800x56) | Icon library: network icon, progress bar |

Re-render after a change: `powershell -ExecutionPolicy Bypass -File dwin\design\render.ps1`, then `node dwin/design/gen-layout.js`.

## Notes for DGUS

- Serial: UART2, 115200 8N1, CRC off (ARCHITECTURE.md section 7).
- Every touch area writes its key code to VP `0x1000` with auto-upload on, so the ESP32 sees `5A A5 06 83 10 00 01 00 <code>`.
- Text controls are left-aligned in DGUS. The ESP32 centres the problem / out-of-service text by padding with spaces (use a fixed-width ASCII font).
- Live values use the DWIN font in navy `#2B2D6F` (problem text: amber `#A45F00`) with a transparent background; the boxes behind them are in the background image.
- Progress bar: the empty track is in the Dispensing background; show VP `0x1100` (0-100 %) over it with `icons/bar_full.bmp`.
- Page 1 (Welcome): one touch area for key `0x0020` covers the screen except the hidden service corner (top-left 120x120, key `0x0030`). The overlay image does not outline the large area.
- The QR pages hold a **placeholder** QR (plain text, not a payment QR). Replace it with the Razorpay static QR images in M4.10.

## Pages

| Page | File | Screen | Behaviour |
|---|---|---|---|
| 0 | `00_starting` | Starting | Shown at power-on until the N58 reports MQTT_OK, then Welcome. No network after 60 s: Out of service. |
| 1 | `01_welcome` | Welcome | Idle screen. Any touch opens Choose water. |
| 2 | `02_choose` | Choose water | Three sizes. Back, or 30 s without a touch: Welcome. |
| 3 | `03_qr_250` | Scan & pay 250 ml | Static UPI QR for 250 ml (Rs 3). 90 s countdown. Payment: Dispensing. Cancel or timeout: Choose water. |
| 4 | `04_qr_500` | Scan & pay 500 ml | Static UPI QR for 500 ml (Rs 5). 90 s countdown. Payment: Dispensing. Cancel or timeout: Choose water. |
| 5 | `05_qr_1000` | Scan & pay 1000 ml | Static UPI QR for 1000 ml (Rs 10). 90 s countdown. Payment: Dispensing. Cancel or timeout: Choose water. |
| 6 | `06_dispensing` | Dispensing | Water is running. Values update about 5 times a second. |
| 7 | `07_thank_you` | Thank you | Shown for 5 s after done, then Welcome. |
| 8 | `08_problem` | Problem with your order | Dispense failed (NO_FLOW, timeout, low water mid-fill). Shown for 10 s, then Welcome. |
| 9 | `09_out_of_service` | Out of service | No network, tank empty or maintenance. Leaves on its own when the cause clears. |
| 10 | `10_service_login` | Service login | Technician PIN. The ESP32 checks the PIN; wrong PIN or 30 s idle: back to the previous screen. |
| 11 | `11_service` | Service | Technician screen: machine state and a test dispense. |

## Controls per page

### 0 Starting

No controls: background only.

### 1 Welcome

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Network icon (0 = offline, 1-4 bars) | Variable icon | VP `0x1108` | 948 | 22 | 56 | 40 | sample: 4 |
| Hidden service corner (top-left) | Basic touch, Return key code | VP `0x1000` = `0x0030` | 0 | 0 | 120 | 120 |  |
| Touch anywhere to start (all of the screen except the service corner) | Basic touch, Return key code | VP `0x1000` = `0x0020` | 120 | 0 | 904 | 600 |  |
| Touch to start (strip below the service corner) | Basic touch, Return key code | VP `0x1000` = `0x0020` | 0 | 120 | 120 | 480 |  |

### 2 Choose water

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Network icon | Variable icon | VP `0x1108` | 948 | 22 | 56 | 40 | sample: 4 |
| 250 ml card | Basic touch, Return key code | VP `0x1000` = `0x0001` | 47 | 112 | 290 | 360 |  |
| 500 ml card | Basic touch, Return key code | VP `0x1000` = `0x0002` | 367 | 112 | 290 | 360 |  |
| 1000 ml card | Basic touch, Return key code | VP `0x1000` = `0x0003` | 687 | 112 | 290 | 360 |  |
| Back | Basic touch, Return key code | VP `0x1000` = `0x0010` | 24 | 506 | 200 | 72 |  |

### 3 Scan & pay 250 ml

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Network icon | Variable icon | VP `0x1108` | 948 | 22 | 56 | 40 | sample: 4 |
| Countdown, seconds | Data variable display (int16) | VP `0x1106` | 672 | 486 | 96 | 64 | 2 digits, font ~48 px, sample: 85 |
| Cancel | Basic touch, Return key code | VP `0x1000` = `0x0010` | 800 | 486 | 200 | 72 |  |

### 4 Scan & pay 500 ml

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Network icon | Variable icon | VP `0x1108` | 948 | 22 | 56 | 40 | sample: 4 |
| Countdown, seconds | Data variable display (int16) | VP `0x1106` | 672 | 486 | 96 | 64 | 2 digits, font ~48 px, sample: 85 |
| Cancel | Basic touch, Return key code | VP `0x1000` = `0x0010` | 800 | 486 | 200 | 72 |  |

### 5 Scan & pay 1000 ml

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Network icon | Variable icon | VP `0x1108` | 948 | 22 | 56 | 40 | sample: 4 |
| Countdown, seconds | Data variable display (int16) | VP `0x1106` | 672 | 486 | 96 | 64 | 2 digits, font ~48 px, sample: 85 |
| Cancel | Basic touch, Return key code | VP `0x1000` = `0x0010` | 800 | 486 | 200 | 72 |  |

### 6 Dispensing

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Progress 0-100 % | Progress bar (int16 0-100) | VP `0x1100` | 112 | 300 | 800 | 56 | sample: 64 |
| Dispensed ml | Data variable display (int16) | VP `0x1102` | 300 | 384 | 190 | 80 | 4 digits, font ~64 px, right-aligned, sample: 320 |
| Target ml | Data variable display (int16) | VP `0x1104` | 540 | 384 | 150 | 80 | 4 digits, font ~64 px, left-aligned, sample: 500 |

### 7 Thank you

No controls: background only.

### 8 Problem with your order

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| What happened, written by the ESP32 | Text display (ASCII) | VP `0x1200` | 162 | 318 | 700 | 60 | 40 bytes, font ~28 px, sample: Dispensed 120 of 500 ml. |

### 9 Out of service

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Reason, written by the ESP32 | Text display (ASCII) | VP `0x1210` | 162 | 318 | 700 | 60 | 40 bytes, font ~28 px, sample: No network connection |
| Hidden service corner (top-left) | Basic touch, Return key code | VP `0x1000` = `0x0030` | 0 | 0 | 120 | 120 |  |

### 10 Service login

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| PIN (numeric keypad, 4 digits) | Data input (numeric keypad) | VP `0x1400` | 362 | 220 | 300 | 80 | 4 digits, font ~48 px |
| Back | Basic touch, Return key code | VP `0x1000` = `0x0042` | 24 | 506 | 200 | 72 |  |

### 11 Service

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Signal, dBm (negative) | Data variable display (int16) | VP `0x1300` | 72 | 186 | 260 | 56 | 4 digits, font ~40 px, left-aligned, sample: -71 |
| Network state | Text display (ASCII) | VP `0x1310` | 382 | 186 | 260 | 56 | 16 bytes, font ~32 px, left-aligned, sample: MQTT_OK |
| Firmware version | Text display (ASCII) | VP `0x1320` | 692 | 186 | 260 | 56 | 16 bytes, font ~32 px, left-aligned, sample: esp32 1.0.0 |
| Tank | Text display (ASCII) | VP `0x1330` | 72 | 346 | 260 | 56 | 16 bytes, font ~32 px, left-aligned, sample: OK |
| Flow sensor pulses per litre | Data variable display (int16) | VP `0x1302` | 382 | 346 | 260 | 56 | 5 digits, font ~40 px, left-aligned, sample: 450 |
| Orders today | Data variable display (int16) | VP `0x1304` | 692 | 346 | 260 | 56 | 4 digits, font ~40 px, left-aligned, sample: 17 |
| Test 100 ml | Basic touch, Return key code | VP `0x1000` = `0x0040` | 560 | 506 | 240 | 72 |  |
| Exit | Basic touch, Return key code | VP `0x1000` = `0x0042` | 824 | 506 | 176 | 72 |  |

## All VP addresses

| VP | Name |
|---|---|
| `0x1000` | key |
| `0x1100` | progress |
| `0x1102` | dispensedMl |
| `0x1104` | targetMl |
| `0x1106` | countdown |
| `0x1108` | network |
| `0x1200` | problemText |
| `0x1210` | outOfServiceText |
| `0x1300` | serviceRssi |
| `0x1302` | servicePulsesPerLitre |
| `0x1304` | serviceOrdersToday |
| `0x1310` | serviceNetState |
| `0x1320` | serviceFirmware |
| `0x1330` | serviceTank |
| `0x1400` | servicePin |

## All key codes (written to VP `0x1000`)

| Code | Name |
|---|---|
| `0x0001` | ml250 |
| `0x0002` | ml500 |
| `0x0003` | ml1000 |
| `0x0010` | back |
| `0x0020` | start |
| `0x0030` | serviceCorner |
| `0x0040` | testDispense |
| `0x0042` | serviceExit |
