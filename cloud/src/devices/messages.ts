// MQTT payloads exchanged with the machine (ARCHITECTURE.md §6.2–6.3).
import { z } from 'zod';

export const topics = {
  cmd: (deviceId: string) => `wd/${deviceId}/cmd`,
  evt: (deviceId: string) => `wd/${deviceId}/evt`,
  status: (deviceId: string) => `wd/${deviceId}/status`,
};

/** Cloud -> machine: dispense one paid order. `expiresAt` is UTC seconds. */
export type DispenseCommand = {
  type: 'dispense';
  orderId: string;
  ml: number;
  source: 'qr' | 'app';
  expiresAt: number;
};

export type DeviceCommand = DispenseCommand | { type: 'ping' };

export const FAIL_REASONS = ['BUSY', 'EXPIRED', 'NO_FLOW', 'TIMEOUT', 'LOW_WATER', 'HW_FAULT', 'DUPLICATE'] as const;

/** Machine -> cloud, on wd/{id}/evt. */
export const deviceEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ack'), orderId: z.string().min(1) }),
  z.object({
    type: z.literal('done'),
    orderId: z.string().min(1),
    ml: z.number().int().min(0),
    durationMs: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('failed'),
    orderId: z.string().min(1),
    reason: z.string().min(1),
    ml: z.number().int().min(0).default(0),
  }),
  z.object({ type: z.literal('pong') }),
]);
export type DeviceEvent = z.infer<typeof deviceEventSchema>;

/** Machine -> cloud, retained on wd/{id}/status. The broker publishes {"online":false} (LWT) when it drops. */
export const deviceStatusSchema = z.object({
  online: z.boolean(),
  state: z.string().optional(),
  fw: z.string().optional(),
  rssi: z.number().optional(),
  uptime: z.number().optional(),
  /** Link in use: "WiFi" or "4G (N58)". */
  net: z.string().optional(),
  /** Why the machine last started: power-on, restart, watchdog, crash, brown-out, ... */
  boot: z.string().optional(),
});
export type DeviceStatus = z.infer<typeof deviceStatusSchema>;
