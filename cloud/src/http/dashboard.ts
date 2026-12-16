// Owners' dashboard (/dashboard): machine status, today's numbers, latest orders, CSV export.
// A plain server-rendered page that reloads itself every 15 s; no client script.
//
// Login: optional. With `login` set, HTTP basic auth protects every route and owners can refund any
// finished order. Without it (decided for now, 2026-12-15) the page is open, and the only action is
// retrying a refund that failed, so a visitor cannot send money back for orders that went fine.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { Db } from '../db.js';
import { AppError } from '../errors.js';
import type { DeviceRow, OrderRow, OrderService, OrderStatus } from '../orders/service.js';

export type DashboardDeps = {
  db: Db;
  orders: OrderService;
  deviceId: string;
  /** Basic-auth login; leave out for an open dashboard. */
  login?: { user: string; password: string };
  /** For tests: the current time. */
  now?: () => Date;
};

const IST_OFFSET_MS = 330 * 60_000; // India has no daylight saving
const REFUND_STATES: OrderStatus[] = ['REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED'];
const LIST_LIMIT = 50;

const LOGO = readFileSync(new URL('../../public/satvam-logo.png', import.meta.url));

/** Start of the current day in India, as a UTC instant. */
export function startOfIstDay(now: Date): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS);
}

export type TodayStats = { orders: number; salesPaise: number; dispensedMl: number; refunds: number; refundPaise: number };

export async function todayStats(db: Db, deviceId: string, since: Date): Promise<TodayStats> {
  const { rows } = await db.query<{ orders: number; sales: number; ml: number; refunds: number; refund_paise: number }>(
    `SELECT count(*)::int AS orders,
            coalesce(sum(amount_paise), 0)::int AS sales,
            coalesce(sum(dispensed_ml), 0)::int AS ml,
            (count(*) FILTER (WHERE status = ANY($3)))::int AS refunds,
            coalesce(sum(coalesce(refund_amount_paise, amount_paise)) FILTER (WHERE status = ANY($3)), 0)::int AS refund_paise
       FROM orders WHERE device_id = $1 AND paid_at >= $2`,
    [deviceId, since, REFUND_STATES],
  );
  const r = rows[0]!;
  return { orders: r.orders, salesPaise: r.sales, dispensedMl: r.ml, refunds: r.refunds, refundPaise: r.refund_paise };
}

async function paidOrders(db: Db, deviceId: string, since: Date | null, limit: number): Promise<OrderRow[]> {
  const { rows } = since
    ? await db.query<OrderRow>(
      `SELECT * FROM orders WHERE device_id = $1 AND paid_at >= $2 ORDER BY paid_at DESC`, [deviceId, since])
    : await db.query<OrderRow>(
      `SELECT * FROM orders WHERE device_id = $1 AND paid_at IS NOT NULL ORDER BY paid_at DESC LIMIT $2`, [deviceId, limit]);
  return rows;
}

export function dashboardRouter(deps: DashboardDeps) {
  const r = express.Router();
  const now = deps.now ?? (() => new Date());
  if (deps.login) r.use(basicAuth(deps.login.user, deps.login.password));

  r.get('/logo.png', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=86400').type('png').send(LOGO);
  });

  r.get('/', async (_req, res) => {
    const t = now();
    const since = startOfIstDay(t);
    const [stats, orders, device] = await Promise.all([
      todayStats(deps.db, deps.deviceId, since),
      paidOrders(deps.db, deps.deviceId, null, LIST_LIMIT),
      deps.db.query<DeviceRow>('SELECT * FROM devices WHERE id = $1', [deps.deviceId]).then((q) => q.rows[0] ?? null),
    ]);
    const nonce = randomBytes(16).toString('base64');
    // Own policy: no upgrade-insecure-requests, so the page works over plain http (dev droplet without TLS).
    res.set('Content-Security-Policy',
      `default-src 'self'; style-src 'nonce-${nonce}'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
    res.set('Cache-Control', 'no-store');
    res.type('html').send(dashboardPage({ stats, orders, device, deviceId: deps.deviceId, now: t, canRefundAll: !!deps.login, nonce }));
  });

  r.get('/orders.csv', async (_req, res) => {
    const t = now();
    const orders = await paidOrders(deps.db, deps.deviceId, startOfIstDay(t), 0);
    const day = istDate(t);
    res.set('Content-Disposition', `attachment; filename="orders-${deps.deviceId}-${day}.csv"`);
    res.set('Cache-Control', 'no-store');
    res.type('text/csv').send(ordersCsv(orders));
  });

  r.post('/orders/:id/refund', async (req, res) => {
    const id = req.params.id as string;
    if (!deps.login) {
      // Open dashboard: only a refund that already failed may be retried.
      const order = await deps.orders.getOrder(id);
      if (!order) throw new AppError(404, 'unknown_order');
      if (order.status !== 'REFUND_FAILED') throw new AppError(403, 'login_required');
    }
    const order = await deps.orders.refundManually(id);
    if (req.accepts(['json', 'html']) === 'html') res.redirect(303, req.baseUrl || '/dashboard');
    else res.json(order);
  });

  return r;
}

// ------------------------------------------------------------------ page

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

function istParts(d: Date) {
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  return { y: ist.getUTCFullYear(), m: ist.getUTCMonth(), d: ist.getUTCDate(), hh: ist.getUTCHours(), mm: ist.getUTCMinutes(), ss: ist.getUTCSeconds() };
}
const pad = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const istDate = (d: Date) => { const p = istParts(d); return `${p.y}-${pad(p.m + 1)}-${pad(p.d)}`; };
const istClock = (d: Date, seconds = false) => { const p = istParts(d); return `${pad(p.hh)}:${pad(p.mm)}${seconds ? `:${pad(p.ss)}` : ''}`; };

function istLongDate(d: Date) {
  const p = istParts(d);
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(Date.UTC(p.y, p.m, p.d)).getUTCDay()];
  return `${weekday} ${p.d} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][p.m]} ${p.y}`;
}

/** Time of an order: HH:MM today, "14 Dec 15:28" on other days. */
function orderTime(d: Date | null, now: Date) {
  if (!d) return '';
  if (istDate(d) === istDate(now)) return istClock(d);
  const p = istParts(d);
  return `${p.d} ${MONTHS[p.m]} ${istClock(d)}`;
}

function ago(d: Date | null, now: Date) {
  if (!d) return 'never';
  const s = Math.max(0, Math.round((now.getTime() - new Date(d).getTime()) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} second${s === 1 ? '' : 's'} ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return `${Math.round(h / 24)} days ago`;
}

const STATUS: Record<OrderStatus, { label: string; tone: 'blue' | 'green' | 'amber' | 'red' | 'grey' }> = {
  CREATED: { label: 'Awaiting payment', tone: 'grey' },
  PAID: { label: 'Paid, waiting', tone: 'blue' },
  SENT: { label: 'Dispensing', tone: 'blue' },
  DISPENSING: { label: 'Dispensing', tone: 'blue' },
  DONE: { label: 'Done', tone: 'green' },
  PARTIAL: { label: 'Partly dispensed', tone: 'amber' },
  REFUND_PENDING: { label: 'Refunding', tone: 'amber' },
  REFUNDED: { label: 'Refunded', tone: 'amber' },
  REFUND_FAILED: { label: 'Refund failed', tone: 'red' },
  EXPIRED: { label: 'Not paid', tone: 'grey' },
};

// The machine's own state names (firmware App::stateName) in plain words.
const STATE_TEXT: Record<string, string> = {
  STARTING: 'Starting up', IDLE: 'Ready', BUSY: 'Customer paying', DISPENSING: 'Dispensing',
  OUT_OF_SERVICE: 'Out of service', OFF: 'Off', ERROR: 'Error',
};

function signalText(rssi: unknown, net: unknown) {
  if (typeof rssi !== 'number') return null;
  const wifi = net === 'WiFi';
  const word = wifi
    ? (rssi >= -60 ? 'strong' : rssi >= -70 ? 'good' : rssi >= -80 ? 'fair' : 'weak')
    : (rssi >= -75 ? 'good' : rssi >= -85 ? 'fair' : 'weak'); // 4G RSSI
  return `${word} (${wifi ? 'WiFi, ' : ''}${rssi} dBm)`;
}

function dispensedText(o: OrderRow) {
  if (o.status === 'SENT' || o.status === 'DISPENSING' || o.status === 'PAID') return '';
  const reason = o.fail_reason ? ` · ${o.fail_reason.toLowerCase().replace(/_/g, ' ')}` : '';
  if (o.dispensed_ml === null) return reason ? reason.slice(3) : '';
  return `${o.dispensed_ml} ml${reason}`;
}

function dashboardPage(v: {
  stats: TodayStats; orders: OrderRow[]; device: DeviceRow | null; deviceId: string; now: Date; canRefundAll: boolean; nonce: string;
}) {
  const { stats, orders, device, now } = v;
  const status = (device?.last_status ?? {}) as { rssi?: unknown; net?: unknown; boot?: unknown };
  const online = !!device?.online;
  const signal = online ? signalText(status.rssi, status.net) : null;
  const state = device?.state ? (STATE_TEXT[device.state] ?? device.state) : null;

  const rows = orders.map((o) => {
    const s = STATUS[o.status];
    const refundable = o.payment_id && (o.status === 'REFUND_FAILED' || (v.canRefundAll && (o.status === 'DONE' || o.status === 'PARTIAL')));
    const action = refundable
      ? `<form method="post" action="/dashboard/orders/${encodeURIComponent(o.id)}/refund"><button class="${o.status === 'REFUND_FAILED' ? 'danger' : 'plain'}">${o.status === 'REFUND_FAILED' ? 'Retry refund' : 'Refund'}</button></form>`
      : '';
    return `<tr>
      <td class="muted">${esc(orderTime(o.paid_at, now))}</td>
      <th scope="row">${esc(o.id)}</th>
      <td>${o.source === 'qr' ? 'QR' : 'App'}</td>
      <td>${o.ml} ml</td>
      <td class="num">${rupees(o.amount_paise)}</td>
      <td><span class="chip ${s.tone}">${esc(s.label)}</span></td>
      <td class="num muted">${esc(dispensedText(o))}</td>
      <td class="num">${action}</td>
    </tr>`;
  }).join('');

  const shown = orders.length;

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="15">
<title>Satvam water dashboard</title>
<style nonce="${v.nonce}">
 *{box-sizing:border-box}
 body{margin:0;background:#F5F8FC;color:#1B1D3A;font:15px/1.45 "Segoe UI",Roboto,system-ui,-apple-system,sans-serif}
 header{background:#fff;border-bottom:1px solid #E3EAF2}
 .wrap{max-width:1100px;margin:0 auto;padding-left:24px;padding-right:24px}
 .top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px 24px;padding-top:14px;padding-bottom:14px}
 .brand{display:flex;align-items:center;gap:16px} .brand img{height:40px;width:auto}
 .brand span{font-size:18px;font-weight:700;color:#2B2D6F}
 .updated{font-size:13px;color:#5D6478}
 main{padding-top:28px;padding-bottom:48px;display:flex;flex-direction:column;gap:24px}
 main>*{min-width:0}
 h1{margin:0;font-size:26px;font-weight:800;color:#2B2D6F} .date{margin:4px 0 0;color:#5D6478}
 .card{background:#fff;border:1px solid #E3EAF2;border-radius:16px}
 .machine{padding:18px 22px;display:flex;flex-wrap:wrap;align-items:center;gap:12px 32px;font-size:14px;color:#4A5068}
 .machine b{color:#1B1D3A}
 .pill{display:inline-flex;align-items:center;gap:8px;padding:6px 14px;border-radius:999px;font-weight:700}
 .pill i{width:9px;height:9px;border-radius:50%}
 .pill.on{background:#E5F3E6;color:#1E6B24} .pill.on i{background:#2E7D32}
 .pill.off{background:#FDECEA;color:#8C1D18} .pill.off i{background:#B3261E}
 .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:16px}
 .stat{padding:20px} .stat div{font-size:13px;font-weight:600;color:#5D6478}
 .stat strong{display:block;font-size:32px;font-weight:800;color:#2B2D6F;margin-top:6px}
 .orders{padding:22px;display:flex;flex-direction:column;gap:14px}
 .orders-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}
 h2{margin:0;font-size:18px;font-weight:700;color:#2B2D6F}
 a{color:#1A6FB0;font-weight:600;text-decoration:none} a:hover{text-decoration:underline}
 .scroll{overflow-x:auto;border:1px solid #E3EAF2;border-radius:12px}
 table{width:100%;min-width:760px;border-collapse:separate;border-spacing:0;font-size:14px}
 th,td{padding:12px 14px;border-bottom:1px solid #E3EAF2;text-align:left;vertical-align:middle;white-space:nowrap}
 thead th{font-size:12px;font-weight:600;color:#5D6478;background:#F7FAFD;text-transform:uppercase;letter-spacing:.04em}
 tbody th{font-weight:600} tbody tr:last-child td,tbody tr:last-child th{border-bottom:0}
 .num{text-align:right} .muted{color:#5D6478}
 .chip{display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;white-space:nowrap}
 .chip.blue{background:#E7F2FA;color:#155C93} .chip.green{background:#E5F3E6;color:#1E6B24}
 .chip.amber{background:#FFF2DC;color:#6E3F00} .chip.red{background:#FDECEA;color:#8C1D18} .chip.grey{background:#EEF0F3;color:#4A5068}
 form{margin:0} button{font:inherit;font-size:13px;font-weight:700;padding:8px 14px;min-height:40px;border-radius:9px;cursor:pointer}
 button.danger{border:0;background:#B3261E;color:#fff} button.plain{border:1px solid #C9D3DE;background:#fff;color:#2B2D6F}
 .w9{width:9%} .w10{width:10%} .w11{width:11%} .w12{width:12%} .w16{width:16%} .w17{width:17%}
 .note{margin:0;font-size:13px;color:#5D6478} .empty{padding:28px;text-align:center;color:#5D6478}
 @media (max-width:600px){.wrap{padding-left:16px;padding-right:16px} .orders{padding:16px} .stat strong{font-size:26px}}
</style></head>
<body>
<header><div class="wrap top">
  <div class="brand"><img src="/dashboard/logo.png" alt="Satvam"><span>Water Dispenser</span></div>
  <div class="updated">Updated ${istClock(now, true)} · refreshes every 15 s</div>
</div></header>
<main class="wrap">
  <div><h1>Today</h1><p class="date">${esc(istLongDate(now))}</p></div>

  <section class="card machine" aria-label="Machine status">
    <span class="pill ${online ? 'on' : 'off'}"><i></i>Machine ${esc(v.deviceId)} ${online ? 'online' : 'offline'}</span>
    <span>Last seen <b>${esc(ago(device?.last_seen_at ?? null, now))}</b></span>
    ${signal ? `<span>Signal <b>${esc(signal)}</b></span>` : ''}
    ${online && typeof status.boot === 'string' && status.boot !== 'power-on' && status.boot !== 'restart' ? `<span>Last start <b>${esc(status.boot)}</b></span>` : ''}
    ${state && online ? `<span>State <b>${esc(state)}</b></span>` : ''}
  </section>

  <section class="stats" aria-label="Today's numbers">
    <div class="card stat"><div>Sales</div><strong>${rupees(stats.salesPaise)}</strong></div>
    <div class="card stat"><div>Orders</div><strong>${stats.orders}</strong></div>
    <div class="card stat"><div>Water dispensed</div><strong>${(stats.dispensedMl / 1000).toLocaleString('en-IN', { maximumFractionDigits: 1 })} L</strong></div>
    <div class="card stat"><div>Refunds</div><strong>${stats.refunds}${stats.refunds ? ` · ${rupees(stats.refundPaise)}` : ''}</strong></div>
  </section>

  <section class="card orders" aria-labelledby="orders-h">
    <div class="orders-head"><h2 id="orders-h">Orders</h2><a href="/dashboard/orders.csv">Download today's CSV</a></div>
    ${shown ? `<div class="scroll"><table>
      <thead><tr>
        <th scope="col" class="w11">Time</th><th scope="col" class="w17">Order</th>
        <th scope="col" class="w9">Paid by</th><th scope="col" class="w10">Size</th>
        <th scope="col" class="num w9">Amount</th><th scope="col" class="w16">Status</th>
        <th scope="col" class="num w16">Dispensed</th><th scope="col" class="num w12">Action</th>
      </tr></thead>
      <tbody>${rows}</tbody></table></div>
      <p class="note">Showing the latest ${shown} paid order${shown === 1 ? '' : 's'}. Orders today: ${stats.orders}.</p>`
    : '<div class="empty">No paid orders yet.</div>'}
  </section>
</main>
</body></html>`;
}

// ------------------------------------------------------------------ CSV

/** Quotes a CSV field; a leading = + - @ is prefixed with ' so spreadsheets don't run it as a formula. */
function csvField(v: unknown) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function ordersCsv(orders: OrderRow[]): string {
  const head = ['paid_at_ist', 'order_id', 'paid_by', 'ml', 'amount_rupees', 'status', 'dispensed_ml', 'fail_reason',
    'payment_id', 'refund_id', 'refund_rupees'];
  const lines = orders.map((o) => [
    o.paid_at ? `${istDate(o.paid_at)} ${istClock(o.paid_at, true)}` : '',
    o.id, o.source, o.ml, (o.amount_paise / 100).toFixed(2), o.status, o.dispensed_ml ?? '', o.fail_reason ?? '',
    o.payment_id ?? '', o.refund_id ?? '',
    REFUND_STATES.includes(o.status) ? ((o.refund_amount_paise ?? o.amount_paise) / 100).toFixed(2) : '',
  ].map(csvField).join(','));
  return [head.join(','), ...lines].join('\r\n') + '\r\n';
}

function basicAuth(user: string, password: string) {
  const expected = Buffer.from(`${user}:${password}`);
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.get('authorization') ?? '';
    const given = header.startsWith('Basic ') ? Buffer.from(header.slice(6), 'base64') : Buffer.alloc(0);
    if (given.length === expected.length && timingSafeEqual(given, expected)) return next();
    res.set('WWW-Authenticate', 'Basic realm="dashboard", charset="UTF-8"').status(401).send('Login required');
  };
}
