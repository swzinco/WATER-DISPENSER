// npm run qr:create
// Creates the machine's three static UPI QR codes (₹3 / ₹5 / ₹10) in Razorpay, once per key mode
// (test keys -> test QRs, live keys -> live QRs). Prints the QR_ID_* lines for .env and the image
// URLs to download for the DWIN QR pages.
import 'dotenv/config';
import { PRODUCTS } from '../src/catalog.js';
import { Razorpay } from '../src/payments/razorpay.js';

const keyId = process.env.RAZORPAY_KEY_ID;
const keySecret = process.env.RAZORPAY_KEY_SECRET;
const deviceId = process.env.DEVICE_ID ?? 'WD001';
if (!keyId || !keySecret) throw new Error('Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in .env first');

const rzp = new Razorpay(keyId, keySecret);
const envLines: string[] = [];
for (const p of PRODUCTS) {
  const qr = await rzp.createStaticQr({
    name: `${deviceId} ${p.ml} ml`,
    amountPaise: p.amountPaise,
    description: `Water ${p.ml} ml`,
    notes: { deviceId, ml: String(p.ml) },
  });
  console.log(`${p.ml} ml  ₹${p.amountPaise / 100}  ${qr.id}  ${qr.image_url}`);
  envLines.push(`QR_ID_${p.ml}=${qr.id}`);
}
console.log('\nAdd to .env:\n' + envLines.join('\n'));
