// Simulated machine screen and simulated UPI payment pages (PAYMENT_MODE=mock only).
//
//   GET  /sim/machine           stands in for the machine's DWIN screen: pick a volume, its QR appears
//   GET  /sim/qr/:ml.svg        the dummy QR for a volume (static, like the real per-volume QRs)
//   GET  /sim/upi/qr/:ml        the page the QR opens on a phone: choose a UPI app, pay (simulated)
//   POST /sim/upi/qr/:ml/pay    records the payment exactly as a real QR payment would be recorded
//   GET  /sim/qr-orders?since=  QR orders paid since a time (the machine page watches this)
//
// The QR holds a web link, not a UPI code, so UPI apps will not accept it: scan it with the phone's
// camera or Google Lens. No money moves.
import { randomBytes } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import QRCode from 'qrcode';
import { PRODUCTS, productFor, type Product } from '../catalog.js';
import { AppError } from '../errors.js';
import { publicOrder, type OrderService } from '../orders/service.js';
import { mockPaymentId } from '../payments/mock.js';

export type SimDeps = {
  orders: OrderService;
  deviceId: string;
  /** Base URL the phone uses to reach this server, e.g. http://192.168.1.20:3000. Default: the URL the
   *  machine page was opened with (http://localhost:3000 works on a USB phone with `adb reverse`). */
  publicUrl?: string;
};

const rupees = (paise: number) => `₹${paise / 100}`;

function product(req: Request): Product {
  const p = productFor(Number(String(req.params.ml).replace(/\.svg$/, '')));
  if (!p) throw new AppError(404, 'unknown_volume');
  return p;
}

/** Sends a page whose only script is the inline one carrying this response's nonce. */
function sendPage(res: Response, render: (nonce: string) => string) {
  const nonce = randomBytes(16).toString('base64');
  res.set('Content-Security-Policy',
    `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data:; ` +
    `connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`);
  res.type('html').send(render(nonce));
}

export function simRouter(deps: SimDeps) {
  const r = express.Router();
  const base = (req: Request) => deps.publicUrl ?? `${req.protocol}://${req.get('host')}`;

  r.get('/machine', (_req, res) => sendPage(res, (n) => machinePage(n)));

  r.get('/qr/:ml', async (req, res) => {
    const p = product(req);
    const svg = await QRCode.toString(`${base(req)}/sim/upi/qr/${p.ml}`, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  });

  r.get('/qr-orders', async (req, res) => {
    // Times come from the server ("now"), so the browser's clock does not matter.
    const now = deps.orders.now();
    const since = req.query.since === undefined ? now : new Date(String(req.query.since));
    if (Number.isNaN(since.getTime())) throw new AppError(400, 'invalid_since');
    const list = (await deps.orders.listOrders(50))
      .filter((o) => o.source === 'qr' && o.device_id === deps.deviceId && o.created_at > since)
      .reverse();
    res.json({ now: now.toISOString(), orders: list.map(publicOrder) });
  });

  r.get('/upi/qr/:ml', (req, res) => {
    const p = product(req);
    sendPage(res, (n) => upiPage(n, p));
  });

  r.post('/upi/qr/:ml/pay', async (req, res) => {
    const p = product(req);
    await deps.orders.getMachine(deps.deviceId); // 404 if the machine is unknown
    const order = await deps.orders.recordQrPayment({
      deviceId: deps.deviceId, ml: p.ml, paymentId: mockPaymentId(), amountPaise: p.amountPaise,
    });
    res.status(201).json(publicOrder(order));
  });

  return r;
}

// ------------------------------------------------------------------ pages

const STYLE = `
*{box-sizing:border-box} body{margin:0;font:16px system-ui,sans-serif;background:#f5f9fc;color:#0f1b24}
.wrap{max-width:440px;margin:0 auto;padding:20px}
.test{background:#fff1db;color:#8a5200;border-radius:12px;padding:10px 14px;font-size:14px}
.card{background:#fff;border:1px solid #dce5ec;border-radius:16px;padding:18px;margin-top:14px}
button{font:inherit;cursor:pointer;border-radius:24px;border:1.5px solid #0a6fb8;padding:13px 18px;width:100%;margin-top:10px;background:#fff;color:#0a6fb8;font-weight:600}
button.primary{background:#0a6fb8;color:#fff} button.danger{border-color:#c62828;color:#c62828}
.muted{color:#4a5a66} .center{text-align:center} .big{font-size:44px;font-weight:700;margin:6px 0}
.ok{color:#2e7d32} .bad{color:#c62828} [hidden]{display:none!important}
.spin{width:40px;height:40px;border:4px solid #dceefb;border-top-color:#0a6fb8;border-radius:50%;margin:10px auto;animation:s 1s linear infinite}
@keyframes s{to{transform:rotate(360deg)}}`;

const STATUS_TEXT: Record<string, [string, string]> = {
  queued: ['Payment received', 'Your water is next in line.'],
  dispensing: ['Dispensing…', 'Keep your bottle under the tap.'],
  done: ['Thank you!', 'Enjoy your water.'],
  partial: ['Stopped early', 'Part of your water was dispensed.'],
  refunding: ['Sorry, could not dispense', 'Your money is being refunded.'],
  refunded: ['Sorry, could not dispense', 'Your money has been refunded.'],
  refund_issue: ['Sorry, could not dispense', 'Your refund is delayed; staff have been alerted.'],
};
const FINAL = ['done', 'partial', 'refunded', 'refund_issue'];

function machinePage(nonce: string) {
  const buttons = PRODUCTS.map((p) =>
    `<button class="primary" data-ml="${p.ml}" data-price="${p.amountPaise / 100}">${p.ml} ml · ${rupees(p.amountPaise)}</button>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Machine screen (simulated)</title><style>${STYLE}
.screen{background:#fff;border:10px solid #263238;border-radius:18px;min-height:520px;padding:22px;margin-top:14px}
#qrimg{width:260px;height:260px;display:block;margin:8px auto}</style></head><body><div class="wrap">
<div class="test">Simulated machine screen (stands in for the 7" DWIN display). Test mode: no money moves.</div>
<div class="screen">
  <p id="status" class="muted">Checking machine…</p>
  <section id="dash"><h2>Choose your water</h2>${buttons}</section>
  <section id="qr" class="center" hidden>
    <h2 id="qrtitle"></h2>
    <img id="qrimg" alt="Payment QR code">
    <p class="muted">Scan with your phone camera to pay<br>(test QR, not a real UPI code)</p>
    <p>Time left: <b id="count">90</b> s</p>
    <button id="cancel">Cancel</button>
  </section>
  <section id="progress" class="center" hidden>
    <div id="pspin" class="spin"></div>
    <h2 id="ptitle"></h2><p id="ptext" class="muted"></p><p id="pml" class="muted"></p>
  </section>
</div></div>
<script nonce="${nonce}">
const $ = (id) => document.getElementById(id);
const TEXT = ${JSON.stringify(STATUS_TEXT)};
const FINAL = ${JSON.stringify(FINAL)};
let countdown, poll, since;
function show(id) { for (const s of ['dash', 'qr', 'progress']) $(s).hidden = s !== id; }
function back() { clearInterval(countdown); clearInterval(poll); show('dash'); }
async function machine() {
  try {
    const m = await (await fetch('/api/machine')).json();
    $('status').textContent = m.online ? '● Machine online' : '● Machine offline';
    $('status').className = m.online ? 'ok' : 'bad';
  } catch { $('status').textContent = 'Server not reachable'; $('status').className = 'bad'; }
}
async function pick(ml, price) {
  try { since = (await (await fetch('/sim/qr-orders')).json()).now; }
  catch { $('status').textContent = 'Server not reachable'; $('status').className = 'bad'; return; }
  $('qrtitle').textContent = ml + ' ml · ₹' + price;
  $('qrimg').src = '/sim/qr/' + ml + '.svg';
  let left = 90; $('count').textContent = left;
  show('qr');
  clearInterval(countdown); clearInterval(poll);
  countdown = setInterval(() => { left -= 1; $('count').textContent = left; if (left <= 0) back(); }, 1000);
  poll = setInterval(check, 1000);
}
async function check() {
  const { orders } = await (await fetch('/sim/qr-orders?since=' + encodeURIComponent(since))).json();
  const o = orders[0];
  if (!o) return;
  clearInterval(countdown);
  show('progress');
  const [title, text] = TEXT[o.status] || ['Processing…', ''];
  $('ptitle').textContent = title; $('ptext').textContent = text;
  $('pml').textContent = o.ml + ' ml' + (o.dispensedMl != null ? ' · dispensed ' + o.dispensedMl + ' ml' : '');
  $('pspin').hidden = FINAL.includes(o.status);
  if (FINAL.includes(o.status)) { clearInterval(poll); setTimeout(back, 5000); }
}
document.querySelectorAll('[data-ml]').forEach((b) => b.addEventListener('click', () => pick(b.dataset.ml, b.dataset.price)));
$('cancel').addEventListener('click', back);
machine(); setInterval(machine, 5000);
</script></body></html>`;
}

function upiPage(nonce: string, p: Product) {
  const apps = ['Google Pay', 'PhonePe', 'Paytm', 'Other UPI app'];
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pay ${rupees(p.amountPaise)} (test)</title><style>${STYLE}</style></head><body><div class="wrap">
<div class="test">TEST MODE: payments are simulated. No money is taken.</div>
<div class="card center">
  <div class="muted">Pay to Water Dispenser</div>
  <div class="big">${rupees(p.amountPaise)}</div>
  <div class="muted">${p.ml} ml drinking water</div>
</div>
<section id="choose">
  <p class="muted">Choose a UPI app</p>
  ${apps.map((a) => `<button class="primary" data-app="${a}">${a}</button>`).join('')}
  <button class="danger" id="fail">Simulate failed payment</button>
  <button id="cancel">Cancel</button>
</section>
<section id="paying" class="card center" hidden><div class="spin"></div><p id="payingText"></p></section>
<section id="result" class="card center" hidden>
  <h2 id="rtitle"></h2><p id="rtext" class="muted"></p><p id="rstatus"></p>
  <button id="again" hidden>Try again</button>
</section>
</div>
<script nonce="${nonce}">
const $ = (id) => document.getElementById(id);
const TEXT = ${JSON.stringify(STATUS_TEXT)};
const FINAL = ${JSON.stringify(FINAL)};
function show(id) { for (const s of ['choose', 'paying', 'result']) $(s).hidden = s !== id; }
function result(title, cls, text, retry) {
  $('rtitle').textContent = title; $('rtitle').className = cls; $('rtext').textContent = text;
  $('rstatus').textContent = ''; $('again').hidden = !retry; show('result');
}
async function follow(id) {
  const o = await (await fetch('/api/orders/' + encodeURIComponent(id))).json();
  const t = TEXT[o.status];
  $('rstatus').textContent = t ? 'At the machine: ' + t[0] : '';
  if (!FINAL.includes(o.status)) setTimeout(() => follow(id), 1500);
}
async function pay(app) {
  $('payingText').textContent = 'Paying with ' + app + '…';
  show('paying');
  await new Promise((r) => setTimeout(r, 1500));
  try {
    const res = await fetch(location.pathname + '/pay', { method: 'POST' });
    if (!res.ok) throw new Error((await res.json()).status);
    const o = await res.json();
    result('Payment successful', 'ok', '${rupees(p.amountPaise)} paid with ' + app + ' (simulated). Order ' + o.orderId, false);
    follow(o.orderId);
  } catch (e) {
    result('Payment failed', 'bad', 'Could not record the payment: ' + e.message, true);
  }
}
document.querySelectorAll('[data-app]').forEach((b) => b.addEventListener('click', () => pay(b.dataset.app)));
$('fail').addEventListener('click', () => result('Payment failed', 'bad', 'The bank declined the payment (simulated). No money was taken.', true));
$('cancel').addEventListener('click', () => result('Payment cancelled', 'muted', 'No money was taken.', true));
$('again').addEventListener('click', () => show('choose'));
</script></body></html>`;
}
