# Water Dispenser — Cloud Server

Node.js (TypeScript) server for v1. It receives Razorpay payments, sends dispense commands to the machine over MQTT, tracks each order, and refunds automatically when a dispense fails. The design is in [../docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md).

```
src/
  index.ts              start-up: DB, MQTT bridge, HTTP, 2-second timeout sweep
  config.ts             environment settings (checked with zod)
  catalog.ts            volumes, prices, max dispense time
  db.ts                 PostgreSQL access + transactions
  orders/service.ts     order lifecycle, queue, timeouts, refunds  ← the core
  devices/bridge.ts     MQTT: machine evt/status in, cmd out
  devices/messages.ts   MQTT topics and payload formats
  payments/razorpay.ts  Razorpay API (orders, refunds, QR codes), webhook signature
  payments/webhook.ts   POST /webhooks/razorpay
  http/app.ts           phone app API, routes
  http/dashboard.ts     owners' dashboard (/dashboard)
migrations/             SQL schema (node-pg-migrate)
scripts/                dev MQTT broker, machine simulator, QR code creation
test/                   lifecycle, HTTP/webhook and end-to-end tests
```

## API

| Method | Path | Used by | Notes |
|---|---|---|---|
| GET | `/api/machine` | App | `{deviceId, online, busy, ordersWaiting, products:[{ml, amountPaise}]}` |
| POST | `/api/orders` | App | body `{ml: 250 \| 500 \| 1000}` → `201 {order, payment}`; `payment` is `{mode:'mock', amount}` or `{mode:'razorpay', keyId, orderId, amount, currency}` |
| GET | `/api/orders/:id` | App | `status`: `awaiting_payment`, `queued`, `dispensing`, `done`, `partial`, `refunding`, `refunded`, `refund_issue`, `expired` |
| POST | `/webhooks/razorpay` | Razorpay | `PAYMENT_MODE=razorpay` only. Signed; events `qr_code.credited`, `order.paid`, `refund.processed`, `refund.failed` |
| POST | `/api/orders/:id/mock-pay` | App | `PAYMENT_MODE=mock` only. Marks an app order paid (simulated) |
| POST | `/api/mock/qr-payment` | Testing | `PAYMENT_MODE=mock` only. Body `{ml}`: someone paid the machine's QR code |
| GET | `/sim/machine` | Testing | `PAYMENT_MODE=mock` only. Simulated machine screen (stands in for the DWIN): pick a volume, a dummy QR appears, then progress until done |
| GET | `/sim/qr/:ml.svg` | Testing | `PAYMENT_MODE=mock` only. The dummy QR for a volume; it links to `/sim/upi/qr/:ml` |
| GET | `/sim/upi/qr/:ml` | Testing | `PAYMENT_MODE=mock` only. Simulated UPI payment page: Google Pay / PhonePe / Paytm / Other UPI app, Simulate failed payment, Cancel |
| POST | `/sim/upi/qr/:ml/pay` | Testing | `PAYMENT_MODE=mock` only. Records a QR payment for that volume, like a real `qr_code.credited` |
| GET | `/sim/qr-orders?since=` | Testing | `PAYMENT_MODE=mock` only. `{now, orders}`: QR orders created after `since` (the machine page polls this) |
| GET | `/dashboard` | Owners | machine status, today's numbers (IST day), latest 50 paid orders; reloads every 15 s. `/` and `/admin` redirect here |
| GET | `/dashboard/orders.csv` | Owners | today's paid orders as CSV |
| POST | `/dashboard/orders/:id/refund` | Owners | no login: retry a REFUND_FAILED refund only. With login (`ADMIN_USER` + `ADMIN_PASSWORD`, basic auth): also refund a DONE / PARTIAL order |
| GET | `/health`, `/ready` | Monitoring | `/ready` also checks the database |

Errors return `{status: "<code>"}`. Examples: `400 invalid_request`, `404 unknown_order`, `409 machine_offline`, `502 payment_gateway_error`.

## Payment modes

`PAYMENT_MODE` in `.env` (default `mock`):

- **mock**: no gateway and no money. The app shows a test payment screen with a Pay button, and `/api/mock/qr-payment` simulates a machine QR payment. Razorpay settings are not needed. The server logs a warning at start-up: never use it with real customers.

  **Dummy QR + simulated UPI page.** Open `http://localhost:3000/sim/machine` on the PC: it acts as the machine's screen. Pick a volume and its dummy QR appears. Scan it with the phone's **camera or Google Lens** (not a UPI app: the QR holds a web link, not a UPI code, so UPI apps reject it). The phone opens a test payment page with Google Pay, PhonePe, Paytm and Other UPI app buttons, plus Simulate failed payment and Cancel. Choosing an app records the payment; the machine page then shows Dispensing and Thank you. The phone must reach the server at the QR's address: over USB run `adb reverse tcp:3000 tcp:3000`; over Wi-Fi set `SIM_PUBLIC_URL=http://<PC LAN IP>:3000` (and allow port 3000 in the Windows firewall).
- **razorpay**: real Razorpay (test or live keys). `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` are required.

Orders, the machine queue, timeouts and refunds behave the same in both modes.

## Order rules

The rules are implemented in `src/orders/service.ts` and covered by `test/orders.test.ts`.

- One order is on the machine at a time. Other paid orders queue in payment order.
- Each dispense command carries `expiresAt` (now + 45 s). If the machine has not acknowledged it 10 s after that, the order is refunded. The machine refuses expired commands, so a refunded order is never dispensed later.
- After acknowledging, the machine must report a result within T_max: 60 s for 250 ml, 90 s for 500 ml, 150 s for 1000 ml. Otherwise the order is refunded.
- A failure with less than 50% dispensed is refunded in full. Otherwise it is marked `PARTIAL` with no refund (decision D3, set by `PARTIAL_REFUND_THRESHOLD`).
- Payment while the machine is offline, a wrong amount, or more than 180 s in the queue means a full refund.
- Duplicate webhooks (same event id or same payment id) are ignored.
- A failed refund call is retried 5 times (30 s, 60 s, …), then the order is marked `REFUND_FAILED` and appears in red on the dashboard with a Retry refund button.

## Run it locally

Requirements: Node 20+ and PostgreSQL 16 (installed on this PC as the `postgresql-x64-16` service).

**1. Database** (one time). Open psql as `postgres` (`"C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres`) and run:

```sql
CREATE DATABASE water;
CREATE ROLE water_app LOGIN PASSWORD 'choose-a-password';
\c water
GRANT USAGE ON SCHEMA public TO water_app;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO water_app;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO water_app;
```

**2. Settings.** Copy `.env.example` to `.env` and fill in the database URLs, Razorpay **test** keys and, for a dashboard login, `ADMIN_USER` / `ADMIN_PASSWORD` (leave both out for no login).

**3. Install and create tables:**

```
npm install
npm run migrate
```

**4. Start everything.** Use three terminals:

```
npm run broker        # local MQTT broker on 1883 (prints every message)
npm run dev           # the server on http://localhost:3000
npm run sim           # a fake machine; type ok / fail / partial / noack / busy to change its behaviour
```

Open http://localhost:3000/dashboard. The machine should show as online.

**5. Receive Razorpay webhooks on your PC.** Expose port 3000 with a tunnel (for example `ngrok http 3000` or `cloudflared tunnel --url http://localhost:3000`). Then in Razorpay Dashboard (Test mode) → Webhooks, add `https://<tunnel>/webhooks/razorpay` with the four events above and the secret from `.env`.

**6. QR codes** (once per mode): `npm run qr:create` prints the `QR_ID_*` lines for `.env` and the image URLs. Download the images for the DWIN QR pages (task M4.10).

**Demo mode** (no PostgreSQL, Razorpay account or machine needed): `npm run demo` runs the API on 3000 with an in-memory database, a fake Razorpay, a broker and a simulated machine. Use it to try the phone app. A control port on 3001 stands in for payments: `curl -X POST localhost:3001/pay` pays the newest app order, `/qr/500` simulates a QR payment, `/mode/fail` changes the machine's behaviour, and `/power/off` / `/power/on` simulate a power cut (the broker sends the machine's last will, so it shows offline). To run a second copy next to one already running, set `DEMO_API_PORT`, `DEMO_CONTROL_PORT` and `DEMO_MQTT_PORT`. The simulated machine screen with the dummy QR is at `http://localhost:3000/sim/machine` (see Payment modes). The dashboard is at `http://localhost:3000/dashboard`, with no login unless `DEMO_ADMIN_PASSWORD` is set. Nothing is saved.

**Demo on the dev droplet** (168.144.178.223, shared with Ri-Gas; own project `water`): `deploy/compose.water-demo.yml` + `deploy/Dockerfile.demo`. Upload `cloud/` (without `node_modules`, `.env`) to `/opt/water/cloud`, copy the compose file to `/opt/water`, (optional, for a dashboard login) put `DEMO_ADMIN_PASSWORD=<random>` in `/opt/water/.env`, then `cd /opt/water && docker compose -f compose.water-demo.yml up -d --build`. Port 3000 is public (the DigitalOcean Cloud Firewall must allow it); the demo control port 3001 is only on the droplet's 127.0.0.1 (use `ssh water-droplet curl -X POST localhost:3001/...`). Data is in memory and is lost when the container restarts.

**Demo MQTT broker for real machines** (same compose file, container `water-broker`, Mosquitto 2): `mqtt://168.144.178.223:1884`, plain MQTT with passwords (TLS before real customers). Config and topic rules in `deploy/mosquitto/`: the server user `water-server` may use `wd/#`; each machine logs in with its ID (e.g. `WD001`) and may only read `wd/<id>/cmd` and write `wd/<id>/evt` and `wd/<id>/status`. Passwords are only on the droplet: `WATER_SERVER_MQTT_PASSWORD` and `WD001_MQTT_PASSWORD` in `/opt/water/.env`, hashed in `/opt/water/mosquitto/passwd` (made with `mosquitto_passwd`, owner 1883, mode 600). The DigitalOcean Cloud Firewall must allow TCP 1884. The simulated WD001 still runs; put `DEMO_SIM=off` in `/opt/water/.env` and recreate the container (or `POST /power/off`) before the real WD001 connects, so the two never share an ID. To remove after the demo: `docker compose -f compose.water-demo.yml down` and delete `/opt/water`.

**Tests** need no database or broker; they use PGlite and an in-process broker:

```
npm test
npm run typecheck
```

## Deploying (production)

1. VPS with Node 20+, PostgreSQL 16, Mosquitto, Nginx (HTTPS with Let's Encrypt) in front of port 3000. Set `TRUST_PROXY=1`.
2. Mosquitto: TLS listener on 8883, `allow_anonymous false`, a password file with one user for the server and one per machine. Add an ACL file:
   ```
   user water-cloud
   topic write wd/+/cmd
   topic read wd/+/evt
   topic read wd/+/status

   user WD001
   topic read wd/WD001/cmd
   topic write wd/WD001/evt
   topic write wd/WD001/status
   ```
3. Set `NODE_ENV=production`, `MQTT_URL=mqtts://<host>:8883`, and Razorpay **live** keys plus live QR ids. Run `npm run build && npm run migrate && npm start` under a process manager (systemd or pm2).
4. Point the Razorpay **live** webhook at `https://<domain>/webhooks/razorpay`.
