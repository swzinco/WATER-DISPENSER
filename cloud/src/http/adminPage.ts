// A plain server-rendered page for the operator: machine state, recent orders, manual refunds.
import type { OrderRow, OrderStatus } from '../orders/service.js';

const STATUSES: OrderStatus[] = [
  'CREATED', 'PAID', 'SENT', 'DISPENSING', 'DONE', 'PARTIAL', 'REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED', 'EXPIRED',
];
const REFUNDABLE: OrderStatus[] = ['DONE', 'PARTIAL', 'REFUND_FAILED'];

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const time = (d: Date | null) => (d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '');
const rupees = (paise: number | null) => (paise === null ? '' : `₹${(paise / 100).toFixed(2)}`);

export function adminPage(
  orders: OrderRow[],
  machine: { deviceId: string; online: boolean; busy: boolean; ordersWaiting: number },
  filter?: OrderStatus,
): string {
  const rows = orders
    .map((o) => `<tr class="${o.status === 'REFUND_FAILED' ? 'bad' : ''}">
      <td>${esc(time(o.created_at))}</td><td><code>${esc(o.id)}</code></td><td>${esc(o.source)}</td>
      <td>${o.ml} ml</td><td>${rupees(o.amount_paise)}</td><td><b>${esc(o.status)}</b></td>
      <td>${o.dispensed_ml ?? ''}</td><td>${esc(o.fail_reason)}</td><td><code>${esc(o.payment_id)}</code></td>
      <td>${o.refund_id ? `${rupees(o.refund_amount_paise)} <code>${esc(o.refund_id)}</code>` : ''}</td>
      <td>${REFUNDABLE.includes(o.status) && o.payment_id
        ? `<form method="post" action="/admin/orders/${encodeURIComponent(o.id)}/refund"
             onsubmit="return confirm('Refund ${rupees(o.amount_paise)} for order ${esc(o.id)}?')"><button>Refund</button></form>`
        : ''}</td></tr>`)
    .join('');
  const options = ['', ...STATUSES]
    .map((s) => `<option value="${s}" ${s === (filter ?? '') ? 'selected' : ''}>${s || 'All statuses'}</option>`)
    .join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Water dispenser – orders</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
 body{font:14px system-ui,sans-serif;margin:24px;color:#1b1b1b}
 table{border-collapse:collapse;width:100%} th,td{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top}
 th{background:#f4f4f4} tr.bad td{background:#fdecec} code{font-size:12px}
 .pill{display:inline-block;padding:2px 10px;border-radius:10px;color:#fff} .on{background:#2e7d32} .off{background:#c62828}
</style></head><body>
<h1>Water dispenser</h1>
<p>Machine <b>${esc(machine.deviceId)}</b>
 <span class="pill ${machine.online ? 'on' : 'off'}">${machine.online ? 'online' : 'offline'}</span>
 · orders waiting or dispensing: ${machine.ordersWaiting}</p>
<form method="get"><select name="status" onchange="this.form.submit()">${options}</select></form>
<table><thead><tr><th>Created (IST)</th><th>Order</th><th>Source</th><th>Volume</th><th>Amount</th><th>Status</th>
<th>Dispensed ml</th><th>Reason</th><th>Payment</th><th>Refund</th><th></th></tr></thead>
<tbody>${rows || '<tr><td colspan="11">No orders</td></tr>'}</tbody></table>
</body></html>`;
}
