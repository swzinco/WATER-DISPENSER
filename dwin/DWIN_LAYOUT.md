# DWIN screen layout

Display: **DMG10600C070_03WTC** (7", 1024 x 600, landscape). Generated from `design/spec.js` by `design/gen-layout.js`: edit the spec, not this file.

## Files

| Folder | What | Use |
|---|---|---|
| `design/out/backgrounds/` | `NN_name.bmp`, 24-bit, 1024x600, no live values | Page backgrounds in DGUS II. The number prefix is the page id |
| `design/out/preview/` | Same pages with sample values | How the customer sees it |
| `design/out/overlay/` | Preview + outline and VP / key code of every control | Placing controls in DGUS |
| `design/out/icons/` | `NNN_name.bmp`, NNN = icon ID: `000`-`100` progress bar steps (800x56, ID = percent), `101`-`105` network icons (56x40), `106`-`115` countdown digits 0-9 (40x64) | Icon library `48.icl` |

Re-render after a change: `powershell -ExecutionPolicy Bypass -File dwin\design\render.ps1`, then `node dwin/design/gen-layout.js`.

## Notes for DGUS

- Serial: UART2, 115200 8N1, CRC off (ARCHITECTURE.md section 7).
- Every touch area writes its key code to VP `0x1000` with auto-upload on, so the ESP32 sees `5A A5 06 83 10 00 01 00 <code>`.
- There are no text controls: every message is in the background images.
- Step by step build instructions: [DGUS_BUILD_GUIDE.md](DGUS_BUILD_GUIDE.md).
- Countdown on the QR pages (VP `0x1106`): Art variable with the digit icons 106-115 (40x64, navy on white), 2 digits, no leading zero.
- Progress bar: Variable icon on VP `0x1100`, value 0-100 shows icon 0-100 (the bar filled to that percent) over the empty track in the Dispensing background.
- Page 1 (Welcome): one touch area for key `0x0020` covers the whole screen. The overlay image does not outline it.
- The QR pages hold a **test** QR that opens the demo server's simulated UPI page (`/sim/upi/qr/<ml>`, no real money). The address is set by `QR_BASE_URL` in `design/gen-qr.js`. Replace with the Razorpay static QR images in M4.10.

## Pages

| Page | File | Screen | Behaviour |
|---|---|---|---|
| 0 | `00_starting` | Starting | Shown at power-on (logo, design partner credit, water) until the N58 reports MQTT_OK, then Welcome. No network after 60 s: Out of service. |
| 1 | `01_welcome` | Welcome | Idle screen. Any touch opens Choose water. |
| 2 | `02_choose` | Choose water | Three sizes. Back, or 30 s without a touch: Welcome. |
| 3 | `03_qr_250` | Scan & pay 250 ml | Static UPI QR for 250 ml (Rs 3). 90 s countdown. Payment: Dispensing. Cancel or timeout: Choose water. |
| 4 | `04_qr_500` | Scan & pay 500 ml | Static UPI QR for 500 ml (Rs 5). 90 s countdown. Payment: Dispensing. Cancel or timeout: Choose water. |
| 5 | `05_qr_1000` | Scan & pay 1000 ml | Static UPI QR for 1000 ml (Rs 10). 90 s countdown. Payment: Dispensing. Cancel or timeout: Choose water. |
| 6 | `06_dispensing` | Dispensing | Water is running. The progress bar updates about 5 times a second. |
| 7 | `07_thank_you` | Thank you | Shown for 5 s after done, then Welcome. |
| 8 | `08_out_of_service` | Out of service | No network, tank empty or maintenance. Message in red, no reason text. Leaves on its own when the cause clears. |

## Controls per page

### 0 Starting

No controls: background only.

### 1 Welcome

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Network icon (0 = offline, 1-4 bars) | Variable icon | VP `0x1108` | 948 | 22 | 56 | 40 | sample: 4 |
| Touch anywhere to start (whole screen) | Basic touch, Return key code | VP `0x1000` = `0x0020` | 0 | 0 | 1024 | 600 |  |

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
| Countdown, seconds (Art variable: digit icons 106-115 in 48.icl, 40x64) | Art variable (int16) | VP `0x1106` | 664 | 490 | 80 | 64 | 2 digits, right-aligned, sample: 85 |
| Cancel | Basic touch, Return key code | VP `0x1000` = `0x0010` | 800 | 486 | 200 | 72 |  |

### 4 Scan & pay 500 ml

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Network icon | Variable icon | VP `0x1108` | 948 | 22 | 56 | 40 | sample: 4 |
| Countdown, seconds (Art variable: digit icons 106-115 in 48.icl, 40x64) | Art variable (int16) | VP `0x1106` | 664 | 490 | 80 | 64 | 2 digits, right-aligned, sample: 85 |
| Cancel | Basic touch, Return key code | VP `0x1000` = `0x0010` | 800 | 486 | 200 | 72 |  |

### 5 Scan & pay 1000 ml

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Network icon | Variable icon | VP `0x1108` | 948 | 22 | 56 | 40 | sample: 4 |
| Countdown, seconds (Art variable: digit icons 106-115 in 48.icl, 40x64) | Art variable (int16) | VP `0x1106` | 664 | 490 | 80 | 64 | 2 digits, right-aligned, sample: 85 |
| Cancel | Basic touch, Return key code | VP `0x1000` = `0x0010` | 800 | 486 | 200 | 72 |  |

### 6 Dispensing

| Control | DGUS type | VP / key code | x | y | w | h | Detail |
|---|---|---|---|---|---|---|---|
| Progress 0-100 % (Variable icon: icons 0-100 in 48.icl) | Variable icon (int16 0-100) | VP `0x1100` | 112 | 300 | 800 | 56 | sample: 64 |

### 7 Thank you

No controls: background only.

### 8 Out of service

No controls: background only.

## All VP addresses

| VP | Name |
|---|---|
| `0x1000` | key |
| `0x1100` | progress |
| `0x1106` | countdown |
| `0x1108` | network |

## All key codes (written to VP `0x1000`)

| Code | Name |
|---|---|
| `0x0001` | ml250 |
| `0x0002` | ml500 |
| `0x0003` | ml1000 |
| `0x0010` | back |
| `0x0020` | start |
