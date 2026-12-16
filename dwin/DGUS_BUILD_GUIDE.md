# DGUS build guide: Satvam water display

Display: **DWIN DMG10600C070_03WTC** (T5L, 7", 1024 x 600, landscape).
Tool: **DGUS II** for T5L (DGUS_V7.6xx from the DWIN website). Menu names differ a little between tool versions; the settings are the same.

Everything you import is in `dwin/design/out/`. Positions and addresses here match [DWIN_LAYOUT.md](DWIN_LAYOUT.md), which is generated from `design/spec.js`. If the two ever disagree, the layout file wins.

---

## Address list

### Pages

| Page ID | Background file | Screen | Controls |
|---|---|---|---|
| 0 | `00_starting.bmp` | Starting (logo, Design Partner, water) | none |
| 1 | `01_welcome.bmp` | Welcome | network icon, whole-screen touch |
| 2 | `02_choose.bmp` | Choose water | network icon, 3 cards, Back |
| 3 | `03_qr_250.bmp` | Scan & pay 250 ml (₹3) | network icon, countdown, Cancel |
| 4 | `04_qr_500.bmp` | Scan & pay 500 ml (₹5) | network icon, countdown, Cancel |
| 5 | `05_qr_1000.bmp` | Scan & pay 1000 ml (₹10) | network icon, countdown, Cancel |
| 6 | `06_dispensing.bmp` | Dispensing | progress bar |
| 7 | `07_thank_you.bmp` | Thank you | none |
| 8 | `08_out_of_service.bmp` | Out of service (red) | none |

The ESP32 switches every page. No touch control switches pages by itself.

### VP addresses

| VP | Direction | Control | Values |
|---|---|---|---|
| `0x1000` | DWIN → ESP32 | Return key code (all touch areas) | key code, see below |
| `0x1100` | ESP32 → DWIN | Progress bar (Variable icon, page 6) | 0–100 (%) |
| `0x1106` | ESP32 → DWIN | Countdown (Art variable, pages 3–5) | 0–99 (seconds) |
| `0x1108` | ESP32 → DWIN | Network icon (Variable icon, pages 1–5) | 0 = offline, 1–4 = bars |
| `0x0084` | ESP32 → DWIN | System register: page switch | `5A 01 00 <page>` |

### Key codes (written to VP `0x1000`)

| Key code | Button | Page |
|---|---|---|
| `0x0001` | 250 ml card | 2 |
| `0x0002` | 500 ml card | 2 |
| `0x0003` | 1000 ml card | 2 |
| `0x0010` | Back / Cancel | 2, 3, 4, 5 |
| `0x0020` | Touch anywhere to start | 1 |

### Icon library `48.icl`

The number at the start of each file name in `out/icons/` is its icon ID.

| Icon ID | Files | Size | Used by |
|---|---|---|---|
| 0–100 | `000_bar_000` … `100_bar_100` | 800 x 56 | Progress bar. Icon ID = percent filled |
| 101–105 | `101_net_0_offline`, `102_net_1` … `105_net_4` | 56 x 40 | Network icon |
| 106–115 | `106_num_0` … `115_num_9` | 40 x 64 | Countdown digits 0–9 |

---

## Step 1: New project

1. Open DGUS II, choose **New project**.
2. Resolution **1024 x 600**, display direction **0°** (landscape).
3. Save it as `Satvam_Water` in `dwin/dgus/` so it sits in the repo. The tool creates a `DWIN_SET` folder inside the project.

## Step 2: Backgrounds (`32.icl`)

1. Add the 9 files from `out/backgrounds/` (`00_starting.bmp` … `08_out_of_service.bmp`) as page backgrounds, in name order. Check that the page list shows them as pages 0–8, in the order of the table above.
2. If your tool version does not build the background library by itself: open **ICL Generator** (in the tool's menu), add the same 9 files in name order, set the image quality to **high (90 % or more)**, and save the result as `32.icl` in `DWIN_SET`.

## Step 3: Icon library (`48.icl`)

1. Open **ICL Generator** again.
2. Add **all 116 files** from `out/icons/`, sorted by name. The list must start with `000_bar_000` and end with `115_num_9`. Position in the list = icon ID.
3. Quality **high (90 % or more)**. Save as `48.icl` in `DWIN_SET`.

The icons carry their own background colour, so set each icon control below to show the icon **as is** (no transparent or "filter background" option).

## Step 4: Controls

Open the matching image in `out/overlay/` beside the tool: it shows every control's outline with its VP or key code. Positions are x, y of the top-left corner, then width and height, in pixels.

### Touch areas: Basic touch control, function **Return key code**

For each one: VP **`0x1000`**, key code from the table, **Data auto-uploading ticked** (otherwise the display stores the touch but never sends it), page switch **none** (`-1`), press effect **none** (`-1`).

| Page | Button | x | y | w | h | Key code |
|---|---|---|---|---|---|---|
| 1 | Whole screen (touch to start) | 0 | 0 | 1024 | 600 | `0x0020` |
| 2 | 250 ml card | 47 | 112 | 290 | 360 | `0x0001` |
| 2 | 500 ml card | 367 | 112 | 290 | 360 | `0x0002` |
| 2 | 1000 ml card | 687 | 112 | 290 | 360 | `0x0003` |
| 2 | Back | 24 | 506 | 200 | 72 | `0x0010` |
| 3, 4, 5 | Cancel | 800 | 486 | 200 | 72 | `0x0010` |

### Network icon: Variable icon (pages 1, 2, 3, 4, 5)

Same control on each of the 5 pages, at **x 948, y 22** (56 x 40).

| Setting | Value |
|---|---|
| VP | `0x1108` |
| Value min / max | 0 / 4 |
| Icon library | 48 |
| Icon min / max | 101 / 105 |

### Countdown: Art variable (pages 3, 4, 5)

Same control on each QR page, box at **x 664, y 490, w 80, h 64**. It ends just before the small "s" in the background.

| Setting | Value |
|---|---|
| VP | `0x1106` |
| Icon library | 48 |
| Icon for digit 0 | 106 (digits 1–9 follow as 107–115) |
| Integer digits / decimals | 2 / 0 |
| Alignment | right |
| Leading zeros | off |

### Progress bar: Variable icon (page 6)

At **x 112, y 300** (800 x 56), exactly over the empty grey track in the background.

| Setting | Value |
|---|---|
| VP | `0x1100` |
| Value min / max | 0 / 100 |
| Icon library | 48 |
| Icon min / max | 0 / 100 |

Pages 0, 7 and 8 have no controls.

## Step 5: Display settings (CFG)

Set these in the tool's CFG / configuration editor (it writes the `T5L*.CFG` file in `DWIN_SET`):

| Setting | Value |
|---|---|
| UART2 baud rate | **115200** (8N1) |
| CRC | **off** |
| Start-up page | **0** |
| Touch beep | your choice |
| Backlight | 100 % (lower it later if you want) |

## Step 6: Generate

1. Click **Generate** (it writes `13TouchFile.bin`, `14ShowFile.bin` and `22_Config.bin`).
2. `DWIN_SET` must now hold at least: `13TouchFile.bin`, `14ShowFile.bin`, `22_Config.bin`, `32.icl`, `48.icl` and the CFG file. Other files that came with the display's own `DWIN_SET` (fonts and so on) can stay.

## Step 7: Load it on the display

1. Format a microSD card as **FAT32 with 4096-byte clusters**. Cards of 16 GB or less are the safest.
2. Copy the whole `DWIN_SET` folder to the root of the card.
3. Power the display off, insert the card, power on. The screen shows the update progress and then a finished message.
4. Power off, remove the card, power on. Page 0 (Starting) should appear.

## Step 8: Test with a USB-serial adapter

Before you connect anything, check the display's datasheet or back label: UART2 may be **RS-232 or TTL level**. Never connect RS-232 level straight to a USB-TTL adapter or to the ESP32.

Connect to UART2 at 115200 8N1 and send these hex frames from any serial terminal:

| Test | Send | Expect |
|---|---|---|
| Go to Welcome | `5A A5 07 82 00 84 5A 01 00 01` | page 1 |
| Network 3 bars | `5A A5 05 82 11 08 00 03` | 3 green bars |
| Network offline | `5A A5 05 82 11 08 00 00` | grey bars with red slash |
| Go to QR 500 | `5A A5 07 82 00 84 5A 01 00 04` | page 4 |
| Countdown 85 s | `5A A5 05 82 11 06 00 55` | "85" before the "s" |
| Countdown 8 s | `5A A5 05 82 11 06 00 08` | "8" right next to the "s" |
| Go to Dispensing | `5A A5 07 82 00 84 5A 01 00 06` | page 6 |
| Progress 64 % | `5A A5 05 82 11 00 00 40` | bar filled about two thirds |
| Progress 100 % | `5A A5 05 82 11 00 00 64` | bar full |
| Go to Out of service | `5A A5 07 82 00 84 5A 01 00 08` | page 8, red message |

Then touch the buttons. The display should send:

| Touch | Received |
|---|---|
| Welcome screen (page 1), anywhere | `5A A5 06 83 10 00 01 00 20` |
| 250 ml card | `5A A5 06 83 10 00 01 00 01` |
| 500 ml card | `5A A5 06 83 10 00 01 00 02` |
| 1000 ml card | `5A A5 06 83 10 00 01 00 03` |
| Back / Cancel | `5A A5 06 83 10 00 01 00 10` |

A touch must **not** change the page by itself; the ESP32 does that.

## If something is wrong

| Problem | Likely cause |
|---|---|
| Pages in the wrong order | Backgrounds were not added in name order (step 2) |
| Wrong icon or digit shown | Icons not added in name order, or wrong icon min / digit-0 ID (steps 3–4) |
| Black or white corners around the bar | Icon control set to transparent / filter background; use "as is" |
| No touch frames received | **Data auto-uploading** not ticked on the touch areas (VP `0x1000` changes but nothing is sent), or wrong baud rate |
| Update does not start from the SD card | Card not FAT32 / 4096 clusters, or `DWIN_SET` not at the card's root |
