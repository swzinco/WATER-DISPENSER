# Water Dispensing System — Architecture (v0.1)

Status: draft · Scope: single machine, v1

## 1. Decisions so far

| Topic | Decision |
|---|---|
| Machines | One machine for now (`deviceId = WD001`) |
| QR on machine | **Static QR per volume** (3 fixed QRs: ₹3 / ₹5 / ₹10) |
| Payment → dispense rule | **Any payment matching a QR triggers a dispense** (no session matching) |
| Payment gateway | *Not decided* — **recommended: Razorpay** (see §5) |
| Cloud | Own server: Node.js + MQTT broker |
| 4G link | N58 runs **custom application code** and owns the MQTT connection |
| ESP32 ↔ N58 | UART, **`$` dialect from TrackBot** (§9) |
| ESP32 firmware | PlatformIO, Arduino framework |
| DWIN UI | Not designed yet — page IDs / VP addresses proposed in §7 |
| Volume control | *Not decided* — **recommended: flow sensor**, timed mode as fallback (§8) |
| Failed dispense | **Automatic refund** through gateway API |
| Android app | Fixed single machine; pays via gateway checkout / UPI intent |

## 2. System overview

```
 ┌───────────┐  UPI pay (static QR)   ┌──────────────────┐
 │ User phone│ ─────────────────────► │ Payment gateway  │
 └───────────┘                        │   (Razorpay)     │
 ┌───────────┐  checkout (order id)   │                  │
 │Android app│ ─────────────────────► │                  │
 └─────┬─────┘                        └────────┬─────────┘
       │ REST                                  │ webhook (signed)
       ▼                                       ▼
 ┌──────────────────────────────────────────────────────┐
 │ Cloud server (Node.js)                               │
 │  REST API · webhook handler · order DB · refund job  │
 │  MQTT broker (Mosquitto / EMQX)                      │
 └──────────────────────────┬───────────────────────────┘
                            │ MQTT over 4G (TLS)
                    ┌───────▼────────┐
                    │  N58 (custom   │
                    │  app, MQTT)    │
                    └───────┬────────┘
                            │ UART-1  $ frames
                    ┌───────▼────────┐  GPIO   ┌──────────────────────┐
                    │     ESP32      │───────► │ Pump/solenoid (relay)│
                    │ state machine  │◄─────── │ Flow sensor          │
                    └───────┬────────┘         └──────────────────────┘
                            │ UART-2  DWIN protocol
                    ┌───────▼────────┐
                    │ DWIN 7" HMI    │
                    └────────────────┘
```

Responsibilities:

- **Cloud** is the only thing that decides "this payment is valid → dispense X ml". It serialises orders per machine and handles refunds.
- **N58** is a transparent bridge: MQTT ⇄ UART `$` frames, plus network status, signal and NTP time. It gets its MQTT settings from the ESP32 at every boot.
- **ESP32** owns the UI, dispensing and safety. It never talks to the payment gateway.
- **DWIN** is a dumb display: page switching, touch codes, progress values.

## 3. End-to-end flows

### 3.1 Machine flow (static QR)

1. Welcome screen → user taps → Dashboard.
2. User taps 500 ml → ESP32 switches to the **QR 500** page (QR image is baked into the DWIN page). 90 s countdown.
3. User pays ₹5 by scanning it.
4. Gateway → cloud webhook `qr_code.credited` (QR id → 500 ml, amount verified = ₹5).
5. Cloud creates order `PAID`, enqueues it for WD001, publishes `dispense` on MQTT.
6. N58 → ESP32 (UART). ESP32 replies `ack`, switches to Dispensing page, runs pump.
7. ESP32 reports `done` (or `failed`) → cloud marks order `DONE` (or refunds).
8. Thank-you page 3 s → Welcome.

### 3.2 Android app flow

1. App shows the machine status (online/offline, busy) and the 3 options.
2. User picks 500 ml → `POST /api/orders {ml:500}` → server creates a Razorpay order (₹5) and returns its id.
3. App opens Razorpay checkout (UPI intent: GPay / PhonePe / Paytm).
4. Gateway → webhook `order.paid` → steps 5–7 of §3.1 (`source: "app"`).
5. App polls `GET /api/orders/:id` (every 2 s) and shows Paid → Dispensing → Done / Refunded.

### 3.3 Consequences of "any matching payment triggers"

Accepted for v1, but the team should be aware:

- A payment while the machine shows the Welcome screen still dispenses (ESP32 jumps directly to the Dispensing page from any screen).
- Two payments close together → cloud queues them; the second starts only after the first reports `done`/`failed`.
- Because the QR is static, it can be photographed and paid remotely. That is harmless (payer gets water at the machine) but an unattended cup is not guaranteed. A later upgrade is "device reports which QR is shown" or dynamic QR.

## 4. Order lifecycle (cloud)

```
 (app only) CREATED ──pay──► PAID ──publish──► SENT ──ack──► DISPENSING ──done──► DONE
                              │                  │                │
                              │ device offline   │ no ack 55 s    │ failed / no done in T_max
                              ▼                  ▼                ▼
                           REFUND_PENDING ──gateway refund──► REFUNDED
```

Rules:

- **Idempotency:** webhook keyed by gateway `payment_id`, and duplicates are ignored. Device keeps the last 20 `orderId`s in NVS and ignores repeats (re-sends the previous result).
- **Expiry:** each `dispense` command carries `expiresAt` (now + 45 s). The device rejects expired commands with `failed/EXPIRED`. The cloud refunds an unacknowledged order only 10 s after `expiresAt` (clock-drift margin), so a refunded order is never dispensed late after a reconnect.
- **Device offline at payment time** (retained status = offline) → refund immediately.
- **T_max** (no `done` after `ack`): 250 ml → 60 s, 500 ml → 90 s, 1000 ml → 150 s (tune after calibration).
- **Partial dispense:** on `failed` with `dispensedMl > 0` → *open decision* (§12). Proposed default: refund the full amount if `dispensedMl < 50 %` of target, otherwise no refund.

## 5. Payment gateway (recommendation: Razorpay)

Why: it supports **fixed-amount, multiple-use UPI QR codes** (fits the static-QR decision), Orders + Android checkout (fits the app), signed webhooks and a refund API, all on one account.

One-time setup:

| QR | Razorpay QR API params | Maps to |
|---|---|---|
| QR-250 | `type=upi_qr, usage=multiple_use, fixed_amount=true, payment_amount=300` (paise) | 250 ml |
| QR-500 | same, `payment_amount=500` | 500 ml |
| QR-1000 | same, `payment_amount=1000` | 1000 ml |

- Download the 3 QR images → put them into DWIN pages 2/3/4.
- Store `qr_id → ml` in server config.
- Webhooks: `qr_code.credited` (machine payments), `order.paid` (app payments), `refund.processed` / `refund.failed`.
- Verify `X-Razorpay-Signature` (HMAC-SHA256 with webhook secret) on every webhook.
- Refund: `POST /v1/payments/{payment_id}/refund` (full or partial `amount`).

Cashfree or PhonePe PG can replace Razorpay; only the webhook adapter and refund call change.

## 6. Cloud server

Stack: Node.js (Express) · PostgreSQL (SQLite acceptable for v1) · Mosquitto or EMQX on the same VPS, TLS on port 8883.

### 6.1 REST API

| Method | Path | Used by | Purpose |
|---|---|---|---|
| GET | `/api/machine` | App | `{online, busy, prices:[{ml,amount}]}` |
| POST | `/api/orders` | App | body `{ml}` → `{orderId, rzpOrderId, amount, keyId}` |
| GET | `/api/orders/:id` | App | order status |
| POST | `/webhooks/razorpay` | Gateway | payment / refund events |
| GET | `/dashboard` | Owners | machine status, today's numbers, latest orders, CSV, retry failed refunds (login optional; none for now) |

### 6.2 MQTT topics

`{id}` = `WD001`. QoS 1 for all.

| Topic | Direction | Retained | Payload |
|---|---|---|---|
| `wd/{id}/cmd` | cloud → device | no | dispense / config / ping |
| `wd/{id}/evt` | device → cloud | no | ack / done / failed / pong |
| `wd/{id}/status` | device → cloud | **yes** + LWT `{"online":false}` | online state + telemetry |

Broker ACL: the device's credentials can only subscribe to its own `cmd` and publish to its own `evt` and `status`.

### 6.3 MQTT payloads

```json
// cloud → device  (wd/WD001/cmd)
{"type":"dispense","orderId":"o_8f3a21","ml":500,"source":"qr","expiresAt":1765790000}
{"type":"config","pulsesPerLitre":450,"mode":"flow"}
{"type":"ping"}

// device → cloud  (wd/WD001/evt)
{"type":"ack","orderId":"o_8f3a21"}
{"type":"done","orderId":"o_8f3a21","ml":502,"durationMs":21500}
{"type":"failed","orderId":"o_8f3a21","reason":"NO_FLOW","ml":120}
{"type":"pong"}

// device → cloud  (wd/WD001/status, retained)
{"online":true,"state":"IDLE","fw":"1.0.0","rssi":-71,"uptime":3600}
```

`reason` values: `BUSY`, `EXPIRED`, `NO_FLOW`, `TIMEOUT`, `LOW_WATER`, `HW_FAULT`, `DUPLICATE`.

## 7. DWIN display (proposed DGUS layout)

UART-2, 115200 8N1, T5L standard protocol, CRC off.

### 7.1 Pages

Display: DMG10600C070_03WTC (7", 1024 x 600, landscape). Images, control positions and every VP are in [dwin/DWIN_LAYOUT.md](../dwin/DWIN_LAYOUT.md), generated from `dwin/design/spec.js`.

| Page ID | Name | Content |
|---|---|---|
| 0 | Starting | logo, Design Partner credit, water (until `MQTT_OK`; 60 s → Out of service) |
| 1 | Welcome | logo, "Touch to start", prices, network icon |
| 2 | Choose water | 3 cards: 250 ml ₹3 · 500 ml ₹5 · 1000 ml ₹10, Back, network icon |
| 3 | QR 250 | static QR image, "₹3", 3 steps, countdown, Cancel |
| 4 | QR 500 | static QR image, "₹5", 3 steps, countdown, Cancel |
| 5 | QR 1000 | static QR image, "₹10", 3 steps, countdown, Cancel |
| 6 | Dispensing | "Payment received", progress bar |
| 7 | Thank you | "Enjoy your water!" (5 s) |
| 8 | Out of service | "Temporarily out of service" in red, no reason text |

### 7.2 VP addresses

| VP | Type | Direction | Meaning |
|---|---|---|---|
| `0x1000` | Return-key (touch) | DWIN → ESP32 | key codes below |
| `0x1100` | int16 | ESP32 → DWIN | progress 0–100 % |
| `0x1106` | int16 | ESP32 → DWIN | QR countdown (s) |
| `0x1108` | int16 | ESP32 → DWIN | network icon index (0 offline, 1–4 bars) |

Key codes on `0x1000`: `0x0001` 250 ml · `0x0002` 500 ml · `0x0003` 1000 ml · `0x0010` Cancel/Back · `0x0020` Welcome tap.

### 7.3 Frames

```
Page switch to 4 (QR 500): 5A A5 07 82 00 84 5A 01 00 04
Write 0x1100 = 45 %:     5A A5 05 82 11 00 00 2D
Touch (500 ml pressed):  5A A5 06 83 10 00 01 00 02   ← received from DWIN
```

## 8. Dispensing hardware

| | Flow sensor (recommended) | Timed |
|---|---|---|
| Parts | YF-S201 / YF-B1 (food-grade), solenoid or pump via relay/MOSFET | pump via relay |
| Accuracy | ±2–5 %, independent of pressure | drifts with tank level / pressure |
| Control | count pulses on interrupt GPIO, stop at `ml × pulsesPerLitre / 1000` | run `ml × msPerMl` |
| Calibration | `pulsesPerLitre` in NVS, settable via `config` | `msPerMl` in NVS |
| Fault detect | no pulses for 3 s → `NO_FLOW` | none (add level sensor) |

Safety in both modes:

- Hard timeout = 2 × expected time.
- Output defaults OFF on boot and on reset.
- Optional tank level float switch → `LOW_WATER`, and the dashboard shows Out of service.

The firmware will support both modes behind one `Dispenser` interface, selected by config.

## 9. ESP32 ↔ N58 UART protocol (`$` dialect, from TrackBot)

Reused from the TrackBot Gateway N58 firmware (`D:\TRACKBOT_GW`), see [firmware/n58/README.md](../firmware/n58/README.md). UART, 115200 8N1. Frames are `$name$` or `$name$<json>$`; each ESP32 frame is sent in one write, the N58 prefixes its lines with `\r\n`. A frame stays under 1000 bytes; strings inside the JSON contain no `$` or `"`.

**Settings live on the ESP32** (NVS, never in git): broker, device ID, credentials. The N58 stores nothing and gets them in a handshake after every boot of either side.

| Direction | Frame | Meaning |
|---|---|---|
| both | `$hello${"role":"esp\|n58","proto":1,"boot":N,"fw":".."}$` / `$hello_ack${..,"peer_boot":M}$` | announce a (re)start; a new `boot` = the other side restarted |
| N58 → ESP32 | `$cfg_req${"boot":N,"need":["mqtt"]}$` (every 2 s until accepted) | send me the MQTT settings |
| ESP32 → N58 | `$cfg_mqtt${…}$` | MQTT settings, below |
| N58 → ESP32 | `$cfg_ack${"part":"mqtt","ok":true}$`, then `$hs_ready${..}$` | settings accepted, handshake complete |
| N58 → ESP32 | `DATA CALL CONNECTED`, `MQTT connected`, `MQTT Sub ok`, `MQTT not connected` (plain text) | link state |
| N58 → ESP32 | `$sig${"csq":N}$` | signal (CSQ 0–31, 99 unknown) every 10 s and on change → network icon |
| N58 → ESP32 | `$time${"epoch":N}$` | UTC from NTP, after each sync (6 h) and every 10 min; the ESP32 needs it to check `expiresAt` |
| N58 → ESP32 | `$mqtt_down${"topic":"wd/WD001/cmd","payload":{…}}$` | MQTT `cmd` message, payload as published |
| ESP32 → N58 | `$config_mqtt_data${"topic":"evt","payload":{…}}$` | publish to `wd/WD001/evt` |
| ESP32 → N58 | `$config_mqtt_data${"topic":"status","retain":true,"payload":{…}}$` | publish retained to `wd/WD001/status` |
| ESP32 → N58 | `$query_mqtt_status$` / `$n58_reboot$` | ask the MQTT state / restart the module |

`$cfg_mqtt$` for machine WD001:

```json
{"host":"<broker>","port":1883,"tls":false,"client_id":"WD001","username":"WD001","password":"<secret>",
 "qos":1,"keepalive_s":60,"subscribe":["wd/WD001/cmd"],"publish_prefix":"wd/WD001",
 "will_topic":"wd/WD001/status","will_payload":"{\\"online\\":false}","will_retain":true}
```

- Payloads up to 460 bytes. Put `retain` before `payload` in `$config_mqtt_data$`.
- While MQTT is down the N58 queues up to 10 messages (a retained `status` replaces the older one) and publishes them, in order, on reconnect. The queue is lost if the N58 restarts.
- After `MQTT connected` the ESP32 publishes `{"online":true,…}` retained to `status`; the broker's last will sets `{"online":false}` when the link drops.
- If the ESP32 hears nothing from the N58 for 30 s, or MQTT is not connected → the network icon shows offline and the ESP32 switches to Out of service (page 8) when idle.

## 10. ESP32 firmware (PlatformIO, Arduino)

### 10.1 State machine

```
BOOT ─► STARTING ─(MQTT_OK)─► WELCOME ◄──(5 s)── THANK_YOU
          │ tap                                      ▲
          ▼                                          │ done
       DASHBOARD ──select──► QR_SHOWN(ml, 90 s)      │
          ▲   ▲                 │ cancel/timeout     │
          │   └─────────────────┘                    │
          │                                          │
   (any state) ── dispense cmd ──► DISPENSING ───────┘
                                       │ failed (cloud refunds automatically)
                                       ▼
                                    WELCOME
   (any idle state) ── offline ──► OUT_OF_SERVICE ── online ──► WELCOME
```

Timings: QR page 90 s, Choose water idle 30 s, Thank you 5 s, Starting → Out of service after 60 s without network.

A `dispense` that arrives while DISPENSING gets `failed/BUSY`. This shouldn't happen because the cloud serialises orders.

### 10.2 Tasks / modules

| Module | FreeRTOS task | Job |
|---|---|---|
| `dwin` | DWIN RX task | parse 5A A5 frames → key events; write helpers |
| `link` | N58 RX task | `$` frame parse (N58Link from TrackBot), handshake, net state, time |
| `dispenser` | dispense task | flow/timed control, progress callbacks, safety |
| `app` | main loop | state machine, event queue, order de-dup (NVS) |
| `config` | — | NVS: calibration, mode, recent orderIds |

Communication between modules is a single FreeRTOS event queue into `app`.

## 11. Android app (v1)

- Expo (React Native, TypeScript), the same setup as the Ri-Gas app; Razorpay checkout through `react-native-razorpay`. No login: the phone keeps its recent order ids. Machine id set in `app.json`.
- Screens: Home (machine status + 3 options) → Pay (Razorpay checkout) → Order status (Paid / Dispensing / Done / Refunded).
- The app is never trusted for payment success. The server confirms only via webhook. The app just polls the order status.

## 12. Open decisions

1. **Payment gateway** — confirm Razorpay (or alternative).
2. **Volume measurement** — flow sensor model, or timed.
3. **Partial-dispense refund rule** (§4 proposal: refund the full amount if under 50 %).
4. Water level sensor: yes/no.
5. Hosting provider for the VPS and domain (TLS certificate needed for MQTT and webhooks).
6. App login needed (phone OTP) or anonymous orders.

## 13. Proposed repo layout & milestones

```
WATER-DISPENSER/
  ARCHITECTURE.md
  firmware/esp32/      PlatformIO project (Arduino)
  firmware/n58/        N58 custom application
  cloud/               Node.js server + mosquitto config
  phone-app/android/   Android app (Expo)
  phone-app/ios/       iOS app (later)
  dwin/                DGUS project files, QR images
```

| # | Milestone | Done when |
|---|---|---|
| M1 | ESP32 + DWIN UI | all pages navigate, QR timeout works, simulated dispense |
| M2 | Dispenser | calibrated 250/500/1000 ml within ±5 % |
| M3 | N58 ⇄ broker ⇄ ESP32 | `dispense` from MQTT CLI dispenses; ack/done arrive |
| M4 | Cloud + Razorpay (test mode) | QR payment in test mode triggers dispense; refund on failure |
| M5 | Android app | app order end-to-end |
| M6 | Field test | 50 consecutive real transactions without error |
