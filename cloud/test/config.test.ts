import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';

const base = { DATABASE_URL: 'postgres://x', MQTT_URL: 'mqtt://x', ADMIN_USER: 'a', ADMIN_PASSWORD: 'aaaaaaaaaaaa' };

test('payment mode defaults to mock and needs no Razorpay keys', () => {
  assert.deepEqual(loadConfig(base).payments, { mode: 'mock' });
});

test('razorpay mode requires all three Razorpay settings', () => {
  assert.throws(() => loadConfig({ ...base, PAYMENT_MODE: 'razorpay', RAZORPAY_KEY_ID: 'k' }), /RAZORPAY_KEY_SECRET.*\n.*RAZORPAY_WEBHOOK_SECRET/);
  const c = loadConfig({ ...base, PAYMENT_MODE: 'razorpay', RAZORPAY_KEY_ID: 'k', RAZORPAY_KEY_SECRET: 's', RAZORPAY_WEBHOOK_SECRET: 'w' });
  assert.deepEqual(c.payments, { mode: 'razorpay', keyId: 'k', keySecret: 's', webhookSecret: 'w' });
});
