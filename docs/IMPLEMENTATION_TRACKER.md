# Water Dispensing System — Implementation Tracker

Last updated: 2026-12-15 · Location: `D:\WaterDispenser` · Scope: v1 (one machine)

This is the working plan for v1. Update the **Owner**, **Status** and dates as work moves. The design is in [ARCHITECTURE.md](ARCHITECTURE.md), and the PM sign-off items are in [DESIGN_REVIEW.md](DESIGN_REVIEW.md).

**Status values:** `Not started` · `In progress` · `Blocked` · `Done`

Task IDs are referenced in commits and test logs (for example, `M3.7`).

---

## 1. Milestone overview

| # | Milestone | Done when | Depends on | Owner | Start | Target | Status |
|---|---|---|---|---|---|---|---|
| P0 | Setup | Repo, tools and accounts are ready; interfaces are frozen | — | | | | Not started |
| M1 | Machine screens | All DWIN screens navigate; QR page times out; dispense simulated | P0 | | 2026-12-15 | | In progress |
| M2 | Dispensing | 250 / 500 / 1000 ml within ±5% over 10 runs each | P0, D2, D4 | | | | Not started |
| M3 | Machine online | MQTT command from server dispenses over 4G and reports back | M1, M2, D5 | | | | Not started |
| M4 | Payments | Test-mode payment dispenses; forced failure refunds | M3, D1, D3 | | 2026-12-15 | | In progress |
| M5 | Android app | App order dispenses at the machine | M4, D6 | | 2026-12-15 | | In progress |
| M6 | Field test | 50 real transactions in a row without error | M4, M5 | | | | Not started |

```
        ┌──► M1 ──┐
 P0 ────┤         ├──► M3 ──► M4 ──► M5 ──► M6
        └──► M2 ──┘
```

M1 and M2 can run in parallel. Cloud tasks M4.1–M4.4 and M4.8 can start during M3 using the device simulator.

---

## 2. Decisions (blockers)

The full context for each decision is in DESIGN_REVIEW.md. Until a decision is made, work proceeds on the recommendation.

| ID | Decision | Recommendation | Blocks | Status | Decided value |
|---|---|---|---|---|---|
| D1 | Payment gateway | Razorpay | M4, M5 | Deferred | Razorpay chosen for later; **no real payments for now (2026-12-15)**: development uses simulated payments |
| D2 | Water measurement | Flow sensor (timed as fallback) | M2 hardware order | Pending | |
| D3 | Partial-dispense refund rule | Full refund if < 50% dispensed | M4.7 | Pending | |
| D4 | Tank level sensor | Yes | M2.1 | Pending | |
| D5 | Server hosting and domain | Small cloud VPS + domain + TLS | M3.1 | Partly decided | DigitalOcean (2026-12-15). For now the demo runs on the shared Ri-Gas dev droplet `rigas-dev-01` (168.144.178.223), own containers in `/opt/water`. Domain + TLS still open |
| D6 | App login | None in v1 | M5 | Decided | No login in v1 (2026-12-15) |
| D7 | Demo machine network | 4G (N58) | M3 | Decided for the demo | Demo uses the ESP32's own WiFi straight to the broker, no N58 (2026-12-16). Setup hotspot + page: one press of the BOOT button switches normal ↔ setup mode, nothing else switches it (user's request, 2026-12-16). N58 code kept, selectable on the setup page |

---

## 3. Task lists

### P0 — Setup

| ID | Task | Depends on | Owner | Status | Done when |
|---|---|---|---|---|---|
| P0.1 | Create repo folders `firmware/esp32`, `firmware/n58`, `cloud`, `phone-app/android`, `phone-app/ios`, `dwin`; `git init` | — | | Done | Folders committed; pushed to github.com/swzinco/WATER-DISPENSER (2026-12-15) |
| P0.2 | PlatformIO project (Arduino framework, ESP32 board), add ArduinoJson | P0.1 | | Done | Blank firmware builds and flashes. `firmware/esp32` built and flashed to the bench ESP32 (2026-12-16) |
| P0.3 | Confirm ESP32 pin map from schematic: DWIN UART2, N58 UART1, relay, flow sensor, level switch | — | | Not started | `include/pins.h` matches schematic |
| P0.4 | Order hardware: flow sensor, solenoid/pump, relay/MOSFET driver, level switch, power supply | D2, D4 | | Not started | Parts on the bench |
| P0.5 | N58 SDK and toolchain; "hello" over UART to ESP32 | — | | In progress | ESP32 prints a line sent by the N58. SDK copied to `D:\N58_SDK`; `firmware\n58\build.bat` builds `SATVAM_WD_N58_V0.1.0.pac` (2026-12-16). Not on hardware yet |
| P0.6 | Razorpay account in test mode; get API keys and webhook secret | D1 | | Not started | Test keys stored in a secret store (not in git) |
| P0.7 | VPS, domain and TLS certificate | D5 | | Not started | `https://<domain>` serves a page |
| P0.8 | Freeze interfaces: DWIN VP map (§7), UART JSON (§9), MQTT topics and payloads (§6.2–6.3) | — | | Not started | Team agrees; ARCHITECTURE.md marked v1.0 |

### M1 — Machine screens (ESP32 + DWIN)

| ID | Task | Depends on | Owner | Status | Done when |
|---|---|---|---|---|---|
| M1.1 | Design DGUS pages 0–8 (Starting, Welcome, Choose, QR×3, Dispensing, Thank you, Out of service) | P0.8 | | In progress | Pages load on the display. Background images, icons and layout done (`dwin/DWIN_LAYOUT.md`); build steps in `dwin/DGUS_BUILD_GUIDE.md`; DGUS project not built yet |
| M1.2 | Placeholder QR images on pages 3–5 (real ones in M4.10) | M1.1 | | In progress | Each QR page shows an image and its price |
| M1.3 | Touch return keys on VP `0x1000` (codes `0x0001`–`0x0003`, `0x0010`, `0x0020`) | M1.1 | | Not started | Key frames seen on the ESP32 serial log |
| M1.4 | ESP32 `dwin` module: 5A A5 frame parser, page switch, write int / text VP | P0.2 | | Code done | Unit tested against sample frames. `Dwin.cpp`: frames, page read-back, key upload + VP 0x1000 poll; logic checked on the real display from the PC (test log 2026-12-16); not flashed |
| M1.5 | ESP32 `app` state machine: WELCOME, DASHBOARD, QR_SHOWN (90 s), DISPENSING, THANK_YOU, OUT_OF_SERVICE | M1.4 | | Code done | All transitions in ARCHITECTURE §10.1 work. `App.cpp` has every state; QR flow tested on the real display, dispensing untested on an ESP32 |
| M1.6 | QR countdown on VP `0x1106`; Cancel returns to Dashboard | M1.5 | | Not started | Timeout and Cancel both return to Dashboard |
| M1.7 | Simulated dispense: serial command `sim 500` runs the dispensing screen | M1.5 | | Not started | Progress bar runs, then Thank-you, then Welcome |
| M1.8 | Test pass: navigation, cancel, timeout, dispense from any screen | M1.1–M1.7 | | Not started | Logged in Test log (§5) |

### M2 — Dispensing

| ID | Task | Depends on | Owner | Status | Done when |
|---|---|---|---|---|---|
| M2.1 | Wire relay/MOSFET, flow sensor, level switch | P0.3, P0.4 | | Not started | Wiring photo and schematic in `docs/` |
| M2.2 | `Dispenser` interface + `FlowDispenser` (pulse ISR, stop at target) | P0.2 | | Code done | Stops at target pulse count. `Dispenser.cpp` flow mode; untested on hardware |
| M2.3 | `TimedDispenser` fallback (`msPerMl`) | M2.2 | | Code done | Selectable by config (`disp mode timed` or cloud `config`); untested |
| M2.4 | Safety: output OFF at boot, hard timeout (2× expected), no-flow 3 s, low-water | M2.2 | | Code done | Each fault stops the pump and reports a reason. Timeout also capped 10 s under the cloud T_max; untested |
| M2.5 | Calibration: serial command, store `pulsesPerLitre` / `msPerMl` in NVS | M2.2 | | Code done | Value survives a reboot. `disp ppl <n>`, `disp msml <n>`, `test <ml>`; untested |
| M2.6 | Progress to DWIN (VP `0x1100`, `0x1102`, `0x1104`) | M1.4, M2.2 | | Code done | Screen shows live progress (VP `0x1100` 0–100 only; ml VPs dropped with the redesign). Pages 6 → 7 → 1 checked on the real display from the PC |
| M2.7 | Accuracy test: 10 runs per volume with a measuring jug | M2.1–M2.6 | | Not started | All runs within ±5%; logged |

### M3 — Machine online (N58 + broker + ESP32 link)

| ID | Task | Depends on | Owner | Status | Done when |
|---|---|---|---|---|---|
| M3.1 | Mosquitto/EMQX on VPS: TLS 8883, device username/password, ACL per topic | P0.7 | | In progress | `mosquitto_sub` over TLS works; ACL blocks other topics. Demo: own Mosquitto in `/opt/water` on 1884, passwords + ACL done and tested (not the Ri-Gas EMQX). Firewall open; TLS still to do |
| M3.2 | N58: network attach, PDP context, report `net` state over UART | P0.5 | | Code done | ESP32 receives `DATA CALL CONNECTED` / `MQTT connected` / `MQTT not connected` (TrackBot code). Untested on hardware |
| M3.3 | N58: MQTT TLS connect, LWT `{"online":false}`, subscribe `wd/WD001/cmd` | M3.1, M3.2 | | Code done | Broker shows device connected; LWT fires on power cut. LWT added to the TrackBot code; untested |
| M3.4 | N58: UART `$` bridge (`cmd` → ESP32; `evt` / `status` → publish), handshake, `time` | M3.3 | | Code done | Messages pass both ways. TrackBot `$` dialect (§9), NTP `$time$` added; untested |
| M3.5 | N58: auto-reconnect; buffer up to 10 `evt` while offline | M3.4 | | Code done | Events sent while offline arrive after reconnect. Queue added; untested |
| M3.6 | ESP32 `link` module: `$` frames (TrackBot N58Link), handshake, net state → network icon / Out of service | P0.2 | | In progress | Pulling the antenna shows Out of service. N58Link, handshake, `signalBars()`, `utcNow()` done; icon / Out of service done in `App`. WiFi alternative `WifiLink` (esp-mqtt) behind the same `Net` interface, plus `Settings` in NVS and the `SetupPortal` hotspot page (D7); builds, untested on hardware |
| M3.7 | ESP32 dispense command handling: expiry check, de-dup (last 20 orderIds in NVS), BUSY, ack/done/failed | M3.6, M2.2 | | Code done | Each rule passes its test in M3.9. Also BAD_COMMAND, LOW_WATER, retry queue, restart mid-order → failed HW_FAULT; untested |
| M3.8 | ESP32 status publish (on change + every 60 s) | M3.6 | | In progress | Retained status visible on broker |
| M3.9 | Test pass: publish dispense → water; duplicate ignored; expired rejected; offline screen | M3.1–M3.8 | | Not started | Logged |

### M4 — Cloud server and payments

| ID | Task | Depends on | Owner | Status | Done when |
|---|---|---|---|---|---|
| M4.1 | Node.js skeleton: Express, config from env, structured logs | P0.1 | | Done | `GET /health` returns OK |
| M4.2 | DB schema: devices, orders, payments, refunds, events | M4.1 | | Done | Migrations run on a clean DB |
| M4.3 | Device bridge: MQTT client; subscribe `evt` / `status`; publish `cmd` | M4.1, M3.1 | | Done | Server log shows device status |
| M4.4 | Order service: lifecycle (ARCHITECTURE §4), per-device queue, no-ack (45 s + 10 s) and T_max timeouts, expiry | M4.2, M4.3 | | Done | Unit tests cover every state transition |
| M4.5 | Script: create 3 Razorpay static QR codes (₹3/₹5/₹10); save `qr_id → ml` | P0.6 | | In progress | 3 QR ids in server config; images saved to `dwin/` |
| M4.6 | Webhook `/webhooks/razorpay`: signature check, `qr_code.credited`, `order.paid`, idempotent on `payment_id` | M4.4, M4.5 | | Done | Bad signature → 400; replayed webhook → no 2nd dispense |
| M4.7 | Refund service: rule from D3, call refund API, handle `refund.processed` / `refund.failed` | M4.6, D3 | | Done | Failed order shows REFUNDED |
| M4.8 | Device simulator script (fake WD001 over MQTT, can succeed / fail / go silent) | M4.3 | | Done | Used in automated tests |
| M4.9 | Owners' dashboard `/dashboard`: machine status, today's numbers, latest orders, CSV, retry failed refunds (replaces the admin page; no login for now) | M4.4 | | Done | Owners can see today's business and retry a failed refund |
| M4.10 | Load real QR images into DWIN pages 3–5 | M4.5, M1.2 | | Not started | Scanning each QR shows the right amount |
| M4.11 | Test pass: payment → dispense; device fails → refund; device offline → refund; duplicate webhook | M4.1–M4.10 | | In progress | Logged |

### M5 — Android app

| ID | Task | Depends on | Owner | Status | Done when |
|---|---|---|---|---|---|
| M5.1 | Server endpoints `GET /api/machine`, `POST /api/orders`, `GET /api/orders/:id` | M4.4 | | Done | Tested with curl |
| M5.2 | App project: Expo (React Native, TypeScript) in `phone-app/android`, like Ri-Gas; machine id in config | — | | Done | App builds and runs |
| M5.3 | Home screen: machine online/busy + three options | M5.1, M5.2 | | In progress | Offline machine disables options |
| M5.4 | Pay: create order → Razorpay checkout (UPI intent) | M5.3, P0.6 | | In progress | Checkout opens a UPI app |
| M5.5 | Order status screen: poll every 2 s; Paid → Dispensing → Done / Refunded | M5.4 | | Done | Matches server state |
| M5.6 | Error states: payment cancelled, machine offline, refund shown | M5.5 | | In progress | Each state has a screen message |
| M5.7 | Test pass on GPay, PhonePe, Paytm | M5.1–M5.6 | | Not started | Logged |

### M6 — Field test and go-live

| ID | Task | Depends on | Owner | Status | Done when |
|---|---|---|---|---|---|
| M6.1 | Razorpay live mode: KYC complete, live keys, live QR codes loaded to DWIN | M4.11 | | Not started | Live QRs on the machine |
| M6.2 | Install machine on site; check 4G signal strength | M3.9 | | Not started | RSSI recorded; machine online for 24 h |
| M6.3 | Monitoring: alert when the device is offline > 5 min or a refund fails | M4.9 | | Not started | Test alert received |
| M6.4 | Run 50 real transactions (machine + app) | M6.1–M6.3, M5.7 | | Not started | 50/50 succeed; logged |
| M6.5 | Fix issues; tag release v1.0 (firmware, N58, cloud, app) | M6.4 | | Not started | Tags created; versions recorded below |

---

## 4. Issues and risks log

| # | Date | Issue / risk | Task | Owner | Status | Resolution |
|---|---|---|---|---|---|---|
| 7 | 2026-12-16 | ESP32 ↔ N58 protocol changed from our JSON lines to the TrackBot `$` dialect, to reuse its tested N58 firmware and ESP32 N58Link. MQTT settings (broker, device ID, password) now live on the ESP32 and are sent to the N58 at every boot | M3.2–M3.6 | | Done | ARCHITECTURE §9 rewritten; N58 code in `firmware/n58/` |
| 6 | 2026-12-15 | Cloud dashboard (owners only) will have **no login for now**, on the public server: anyone with the link sees sales and can press Refund. Acceptable only while payments are simulated | M4.9 | | Open | Add per-owner username + password logins (decided) before real payments (D1) |
| 5 | 2026-12-15 | Water demo shares the Ri-Gas dev droplet (168.144.178.223): shared CPU/RAM, and the droplet's own firewall (ufw) is off, so only the DigitalOcean Cloud Firewall protects it. The demo is public: anyone with the link can make simulated payments (no real money) | D5 | | Open | Move to its own droplet / real server with domain + TLS before the field test (M6) |
| 4 | 2026-12-15 | Real payments deferred: no Razorpay account or keys for now. Cloud and app are tested with simulated payments (`npm run demo`). Tasks needing a real gateway (M4.5, M4.10, M4.11 test-mode part, M5.4, M5.7, M6.1) wait | D1 | | Open | Revisit before field test (M6) |
| 3 | 2026-12-15 | Native Android build failed from `C:\Users\...\Documents\Water Dispensing System\WATER-DISPENSER\phone-app\android`: path too long for the C++ (CMake/ninja) step on Windows | M5.2 | | Done | Project moved to `D:\WaterDispenser` (app path 32 characters); builds from its own folder |
| 2 | 2026-12-15 | Cloud stack: TypeScript, PostgreSQL, Express 5, node-pg-migrate (same patterns as Ri-Gas backend). Order timing: command expires 45 s after sending, refund 10 s after that if not acknowledged | M4 | | Done | See cloud/README.md |
| 1 | 2026-12-15 | ESP32 needs a clock to check `expiresAt`; added the N58 `time` message to ARCHITECTURE §9 | M3.4 | | Done | Interface updated |

## 5. Test log

| Date | Task ID | Test | Result (Pass / Fail) | Notes | Tester |
|---|---|---|---|---|---|
| 2026-12-16 | M2.4, M6 | Watchdog on the real ESP32: console `freeze` → task watchdog restart after 5 s → back online, status `boot: watchdog`; dashboard shows states in plain words (Ready, Customer paying, ...), WiFi signal and the unexpected-restart reason | Pass | Server tests 40/40 | Claude |
| 2026-12-16 | M3.6, M3.7, M1.5 (D7) | Real ESP32 (WROOM, COM4) + real display: first boot in setup mode (hotspot, Out of service page), WiFi set from a phone, online over WiFi to the demo broker (Welcome, 3 bars, NTP time); demo QR 250 ml → dispense command → Dispensing page, ack → no sensor fitted: NO_FLOW after 3 s → Welcome; server refunded | Pass | Pump and flow sensor not wired yet; simulated WD001 switched off on the droplet (DEMO_SIM=off) | Claude + user |
| 2026-12-16 | M3.6 (D7) | ESP32 build with WiFi link, settings in NVS, setup hotspot page, BOOT-button setup mode | Pass | No warnings; Flash 64.6 % of the 1.9 MB `min_spiffs` app partition, RAM 16.6 %. Not run on an ESP32 yet | Claude |
| 2026-12-16 | M3.1 | Demo broker on the droplet (port 1884): anonymous and wrong password refused; WD001 receives `wd/WD001/cmd`, cannot read `wd/WD002/cmd` or `#`; demo QR order ack → done through it | Pass | Also from the office PC over the internet as WD001 (login, subscribe, publish) after the firewall rule was added | Claude |
| 2026-12-16 | M2.2–M2.6, M3.7 | ESP32 build with Dispenser and dispense command handling | Pass | No warnings except the missing device_config.h; RAM 8.0 %, Flash 30.3 %. Not run on an ESP32 (none connected) | Claude |
| 2026-12-16 | M2.6 | Dispensing screens on the real display from the PC: page 6, progress 0→100, page 7, page 1 | Pass | Page read-back matched each time; bar look to be checked by eye | Claude |
| 2026-12-16 | M1.1, M1.4 | Real display (DGUS project `dwin_v1.0.0`) driven over COM3 by a PC copy of the ESP32 Dwin/App logic: Welcome → Choose → QR 250 / 500 / 1000, Cancel, Back, QR 90 s timeout, Choose 30 s idle; page read-back matches every time. Touch "Data auto-uploading" ticked: each tap arrives as `5A A5 06 83 10 00 01 00 20` | Pass | Before the tick the display stored touches but did not send them: ESP32 driver now also polls VP 0x1000 every 100 ms and clears stale keys at start. ESP32 itself not flashed yet | Claude + owner |
| 2026-12-16 | P0.2, M3.6 | ESP32 firmware (`firmware/esp32`, N58Link from TrackBot) builds with PlatformIO; N58 parser (ported to Python) reads the ESP32 `$cfg_mqtt$` frame and publish frames correctly, incl. the escaped last-will JSON | Pass | Not flashed; no host C compiler, so the parser check used a line-by-line Python port | Claude |
| 2026-12-16 | P0.5 | N58 firmware extracted from TrackBot builds with the Neoway SDK (`firmware\n58\build.bat`) | Pass | `SATVAM_WD_N58_V0.1.0.pac`; 3 warnings, all in code carried over from TrackBot. Not run on a module yet | Claude |
| 2026-12-15 | M5.3, M5.6 | App points at the droplet demo server (`app.json` extra.apiBaseUrl `http://168.144.178.223:3000`). Home: while the server can't be reached, status shows "Machine status unknown: no connection" and Buy is disabled (it used to keep showing the last "online"). Typecheck OK | Open | Not yet checked on the phone (not connected). The debug app still loads its code from Metro over USB; a phone with no cable needs a standalone test APK (`WATER_EXTRA_CLEARTEXT_HOSTS=168.144.178.223` for plain http) | |
| 2026-12-15 | M4.9, M1.2, D5 | New DigitalOcean Cloud Firewall `water-demo` (inbound TCP 3000 from all) attached to the droplet. From the internet: `http://168.144.178.223:3000/dashboard` 200, QR pay page `/sim/upi/qr/500` 200; demo control port 3001 still closed. User confirmed the dashboard opens | Pass | Test QR codes on the DWIN screens should now work on any network (camera / Google Lens); phone scan not yet confirmed | |
| 2026-12-15 | M4.9 | Simple owners' dashboard (mockup approved): machine status, today's sales / orders / water / refunds (IST day), latest 50 paid orders, today's CSV, Retry refund on failed refunds. No login: refund route allows only REFUND_FAILED retries (403 otherwise). 40/40 tests (3 new). Checked in Edge at 1280 and 500 px wide. Deployed to the droplet (image 0.2.0, admin password removed): `/dashboard` 200 on the droplet | Pass | Not reachable from the internet until the DigitalOcean Cloud Firewall allows TCP 3000 | |
| 2026-12-15 | M1.2, D5 | Demo server deployed to DigitalOcean droplet 168.144.178.223 (shared with Ri-Gas dev; project `water`, container `water-demo`, `cloud/deploy/compose.water-demo.yml`). On the droplet: `/health` OK, QR pay page 200, admin 401 without password. Ri-Gas containers untouched. QRs regenerated for `http://168.144.178.223:3000` and decoded OK | Open | From the internet port 3000 is blocked by the DigitalOcean Cloud Firewall until a rule allows inbound TCP 3000. Control port 3001 bound to 127.0.0.1 (not public). First start failed: 256 MB too small (demo uses ~390 MB); limit now 512 MB. Data is in memory: lost on restart | |
| 2026-12-15 | M1.2 | Scanning the test QR on a phone without USB gave "This site can't be reached" (`127.0.0.1` is the phone itself). QRs regenerated for the PC's LAN address `http://192.168.1.18:3000` (`QR_BASE_URL`); decoded OK; page loads via the LAN address on the PC. Firewall: Node.js already allowed inbound (Public profile) | Open | Waiting for a phone scan over Wi-Fi. Phone must be on the same Wi-Fi as the PC, not mobile data. If the PC's IP changes, rerun gen-qr.js + render.ps1 | |
| 2026-12-15 | M1.1 | Removed the Service login and Service screens (pages 10, 11) for now, with the hidden service corner, VPs `0x1300`–`0x1400` and keys `0x0030`–`0x0042`. 10 pages re-rendered; Welcome touch area is now the whole screen | Pass | Service screens can come back later (technician tools) | |
| 2026-12-15 | M1.2 | DWIN QR pages 3–5 now hold test QRs (`dwin/design/gen-qr.js`) that open the demo server's simulated UPI page `/sim/upi/qr/<ml>`. Decoded all three from the 24-bit BMP backgrounds (jsQR): correct URLs. Simulated pay for 250 ml → order Dispensing → Done 250 ml | Pass | Web link, not a UPI code: scan with the camera / Google Lens, not a UPI app. Default address `http://127.0.0.1:3000` works only on the USB phone (adb reverse); set `QR_BASE_URL` for Wi-Fi phones. Not yet scanned with a phone | |
| 2026-12-15 | M1.1 | DWIN screens for DMG10600C070_03WTC (1024x600): 12 pages rendered from `dwin/design/spec.js` (backgrounds 24-bit BMP 1024x600, previews, control overlays, network icons, progress bar); layout sheet `dwin/DWIN_LAYOUT.md`; ARCHITECTURE §7 and §10.1 updated | Pass | Reviewed as images only; not yet loaded on the display. English only (decided); no helpline line (decided) | |
| 2026-12-15 | M5.3, M4.11 | Machine offline (demo server, new `POST /power/off` / `/power/on` on the control port; simulator drops MQTT so the broker sends its last will). Off → `/api/machine` online=false; new order → 409 `machine_offline`; on → online again and orders accepted. Power cut while dispensing 1000 ml → order stays Dispensing until T_max (150 s), then Refunded, reason NO_RESULT. Server: 37/37 tests | Pass | First run found a simulator bug (it published `done` after the power cut and crashed); fixed. App's offline screen on the phone not yet checked: the app talks to the demo on port 3000, which was an older copy without the power controls | |
| 2026-12-15 | M5.3 | Satvam logo on the app Home screen (`assets/logo.png`, cropped from `docs/Satvam Logo.png`; white rounded panel so it reads in dark mode too). Seen on phone (realme 8i) via Metro reload | Pass | App launcher icon and splash screen still the Expo default: changing them needs a native rebuild | |
| 2026-12-15 | M5.4 | Simulated UPI app in the phone app (mock mode). On phone: Buy 500 ml → PhonePe (simulated) → confirm → Enter UPI PIN; 0000 → "Incorrect UPI PIN", stays; 1234 → Processing → Payment successful (test UPI ref) → order Paid → Dispensing → Done; Back → Home. USB drop mid-payment → "Payment failed: No connection", order stays unpaid | Pass | Test PIN is never sent or stored. Real UPI apps come with Razorpay (Issue 4) | |
| 2026-12-15 | M4.11, M5.4 | Dummy QR + simulated UPI page (mock mode). Server: 37/37 tests (1 new). Demo server: `/sim/machine` shows QR per volume; QR payment → Dispensing → Done. On phone (Chrome via `adb reverse`): UPI page shows Google Pay / PhonePe / Paytm / Other UPI app / Simulate failed / Cancel; Paytm → Payment successful → order Done (1000 ml). App test payment screen: UPI app list shown; Simulate failed payment → "Payment failed" alert, stays on screen; PhonePe → "Paying with PhonePe…" → Paid → Dispensing → Done (500 ml) | Pass | Camera scan of the PC screen not yet tried. Metro kept serving a stale bundle after the edit; fixed by restarting it with `--clear` | |
| 2026-12-15 | M5.3–M5.6 | Simulated payments (`PAYMENT_MODE=mock`) on phone (realme 8i): Buy opens test payment screen; Pay → Dispensing → Done; Cancel shows "Payment cancelled", order left unpaid. Server: 36/36 tests (5 new for mock mode) | Pass | Machine-offline screen still untested | |
| 2026-12-15 | M5.2–M5.6 | On phone (realme 8i, RMX3151) against the demo server (`npm run demo`): Home loads with machine online and prices; Buy opens Razorpay checkout; paid order shows Paid → Dispensing → Done; machine failure shows Refunded; Recent orders lists both | Pass | Payment simulated (fake Razorpay key). Still to test: real test-mode payment (M5.4), machine offline and cancelled payment (M5.3, M5.6) | |
| 2026-12-15 | M5.2–M5.6 | App: typecheck, Expo SDK 54 version check, Android JS bundle, debug APK build (arm64) incl. Razorpay native module | Pass | Built from a short-path copy (see issue 3). Not yet run on a phone | |
| 2026-12-15 | M4.1–M4.9, M5.1 | Automated: 20 order lifecycle, 10 HTTP/webhook, 1 end-to-end (MQTT + simulated machine) tests | Pass (31/31) | `cloud/`: `npm test`; uses PGlite and a fake Razorpay, not yet real Razorpay test mode | |

## 6. Release versions

| Component | Version | Date | Notes |
|---|---|---|---|
| ESP32 firmware | | | |
| N58 firmware | | | |
| DWIN project | | | |
| Cloud server | | | |
| Android app | | | |
