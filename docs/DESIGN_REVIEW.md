# Water Dispensing System — Design Review

Date: 2026-12-15


## Summary

We are building a paid drinking-water machine that customers pay with UPI. They can pay at the machine or from an Android app. Version 1 covers one machine.

| Product | Price |
|---|---|
| 250 ml | ₹3 |
| 500 ml | ₹5 |
| 1000 ml | ₹10 |

The system has four parts:

- **Machine:** an ESP32 controller with a 7-inch DWIN touch screen, a pump or valve, and an N58 4G module for internet.
- **Cloud server:** receives payment confirmations, tells the machine to dispense, and issues refunds on failure.
- **Payment gateway:** processes UPI payments and notifies the server.
- **Android app:** lets a customer order and pay from their phone.

## How customers use it

A customer can pay at the machine or in the app. Both routes produce the same dispense order from the server.

```
 AT THE MACHINE
 ┌───────────────┐    ┌────────────────┐    ┌──────────────────┐
 │ Taps a volume │───►│ Scans the QR   │───►│                  │
 │ on the screen │    │ and pays (UPI) │    │                  │
 └───────────────┘    └────────────────┘    │ Payment gateway  │    ┌──────────────────┐
                                            │ confirms payment │───►│ Cloud server     │
 IN THE ANDROID APP                         │                  │    │ orders dispense  │
 ┌───────────────┐    ┌────────────────┐    │                  │    └────────┬─────────┘
 │ Picks volume  │───►│ Pays through   │───►│                  │             │
 │ in the app    │    │ GPay / PhonePe │    └──────────────────┘             ▼
 └───────────────┘    └────────────────┘                          ┌──────────────────┐
                                                                  │ Machine          │
                                                                  │ dispenses and    │
                                                                  │ reports result   │
                                                                  └───┬──────────┬───┘
                                                            success   │          │  fails
                                                                      ▼          ▼
                                                         ┌──────────────┐  ┌──────────────────┐
                                                         │ Thank-you    │  │ Automatic refund │
                                                         │ screen       │  │ to the customer  │
                                                         └──────────────┘  └──────────────────┘
```

At the machine, the customer taps 250, 500 or 1000 ml and the screen shows that volume's QR code. In the app, the customer picks a volume and pays in their UPI app. If the machine cannot dispense, the customer is refunded automatically.

## Decisions already made

The engineering team has settled these for v1. They are listed so the reviewer can object to any of them.

| Area | Decision | Why |
|---|---|---|
| Scope | One machine | Prove the full flow before scaling |
| QR on machine | Three fixed (static) QR codes, one per volume | Simple; no live QR generation on the device |
| Payment rule | Any payment to a QR code dispenses that volume | Simplest logic for one machine |
| Failed dispense | Automatic refund through the payment gateway | No manual work, customer not out of pocket |
| Cloud | Own server (Node.js) with an MQTT message broker | Low running cost, full control |
| Machine connectivity | 4G through the N58 module, which runs our own code | No dependency on site Wi-Fi |
| Android app | Fixed to the one machine; pays through gateway checkout (opens GPay, PhonePe, etc.) | Matches v1 scope |
| Machine software | ESP32 on PlatformIO with the Arduino framework | Fast development, many ready-made libraries |

## Decisions needing sign-off

Six decisions are open. Item 1 blocks cloud and app work, and item 2 blocks hardware work. The rest can be settled before field testing.

| # | Decision | Recommendation | Impact if delayed | PM decision (Approved / Change / Discuss) |
|---|---|---|---|---|
| 1 | Payment gateway | Razorpay: supports fixed-amount reusable UPI QR codes, app checkout, webhooks and refunds on one account | Blocks cloud and app work | |
| 2 | How the machine measures water | Flow sensor (accurate to about ±2–5%); timed pump run as fallback | Blocks hardware purchase and calibration | |
| 3 | Refund when only part of the water was dispensed | Full refund if less than half was dispensed; otherwise no refund | Affects customer complaints and revenue | |
| 4 | Water-level sensor in the tank | Yes: machine shows "Out of service" before a customer pays | Without it, customers pay and then get refunds | |
| 5 | Server hosting and domain | A small cloud VPS with a domain and TLS certificate | Needed before real payments | |
| 6 | App login | No login for v1 (anonymous orders) | Login adds an OTP service and cost | |

## Risks and mitigations

The biggest v1 risk comes from the static QR codes. A payment cannot be tied to the person standing at the machine.

| Risk | Effect | Mitigation in v1 |
|---|---|---|
| Static QR photographed and paid from elsewhere | Water dispenses with no one at the machine | Accepted for one machine; later upgrade to per-order (dynamic) QR |
| Two people pay within seconds | Second customer waits | Server queues orders; second starts after the first finishes |
| 4G drops after payment | Customer paid, no water | Order expires after 45 s and is refunded automatically; machine refuses expired orders |
| Tank empty or pump fault | Customer paid, no water | Automatic refund; level sensor (decision 4) prevents most cases |
| Same payment notified twice | Double dispense | Every payment and order has a unique ID; duplicates are ignored |
| Fake payment message to the server | Free water | Server only accepts gateway messages with a valid signature |
| Flow reading drifts over time | Wrong volume | Calibration value can be updated remotely |

## Plan and milestones

There are six milestones, each with a clear test for when it is done. Target dates are to be agreed in this review.

| # | Milestone | Done when | Target date |
|---|---|---|---|
| M1 | Machine screens | All screens work on the touch display; QR page times out; dispense is simulated | |
| M2 | Dispensing | 250, 500 and 1000 ml dispensed within ±5% | |
| M3 | Machine online | A test message from the server makes the machine dispense and report back over 4G | |
| M4 | Payments | A test-mode UPI payment triggers a dispense; a forced failure triggers a refund | |
| M5 | Android app | An order paid in the app dispenses at the machine | |
| M6 | Field test | 50 real transactions in a row without error | |

M1 can start now. M2 needs decision 2 (water measurement). M4 and M5 need decision 1 (payment gateway).

