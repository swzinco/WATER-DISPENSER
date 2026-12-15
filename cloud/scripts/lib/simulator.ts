// A fake machine (WD001) that speaks the same MQTT protocol as the ESP32 + N58 firmware.
// Used by `npm run sim` for manual testing and by the automated tests.
import mqtt from 'mqtt';
import { topics, type DispenseCommand } from '../../src/devices/messages.js';

/**
 * ok      - accepts and dispenses the full volume
 * fail    - accepts, then fails with NO_FLOW after 20% of the volume
 * partial - accepts, then fails with NO_FLOW after 80% of the volume
 * noack   - receives commands but never answers
 * busy    - answers every command with BUSY
 */
export type SimMode = 'ok' | 'fail' | 'partial' | 'noack' | 'busy';

export type SimOptions = {
  url: string;
  deviceId: string;
  username?: string;
  password?: string;
  mode?: SimMode;
  /** Milliseconds to dispense 100 ml. */
  msPer100ml?: number;
  log?: (line: string) => void;
};

export type Simulator = {
  setMode(mode: SimMode): void;
  received: DispenseCommand[];
  close(): Promise<void>;
  /** Drops the connection without a clean disconnect, like a power cut: the broker sends the last will. */
  kill(): void;
};

export async function startSimulator(opts: SimOptions): Promise<Simulator> {
  let mode: SimMode = opts.mode ?? 'ok';
  const msPer100 = opts.msPer100ml ?? 1000;
  const log = opts.log ?? (() => undefined);
  const seen = new Map<string, object>(); // orderId -> result sent (de-dup, like the firmware's NVS list)
  const received: DispenseCommand[] = [];
  let busy = false;
  let dead = false; // after kill(): a machine with no power does nothing

  const client = mqtt.connect(opts.url, {
    username: opts.username,
    password: opts.password,
    clientId: `sim-${opts.deviceId}-${Math.random().toString(16).slice(2, 8)}`,
    will: { topic: topics.status(opts.deviceId), payload: Buffer.from('{"online":false}'), qos: 1, retain: true },
  });
  const pub = (topic: string, msg: object, retain = false): Promise<void> =>
    dead ? Promise.resolve() : client.publishAsync(topic, JSON.stringify(msg), { qos: 1, retain }).then(() => undefined);
  const evt = (msg: object) => {
    log(`-> evt ${JSON.stringify(msg)}`);
    return pub(topics.evt(opts.deviceId), msg);
  };
  const status = (online: boolean, state: string) =>
    pub(topics.status(opts.deviceId), { online, state, fw: 'sim-1.0', rssi: -70, uptime: Math.round(process.uptime()) }, true);

  await new Promise<void>((resolve, reject) => {
    client.once('connect', () => resolve());
    client.once('error', reject);
  });
  await client.subscribeAsync(topics.cmd(opts.deviceId), { qos: 1 });
  await status(true, 'IDLE');
  log(`machine ${opts.deviceId} online (mode ${mode})`);

  client.on('message', (_topic, payload) => {
    let cmd: DispenseCommand;
    try {
      cmd = JSON.parse(payload.toString('utf8')) as DispenseCommand;
    } catch {
      return;
    }
    if (cmd.type !== 'dispense') return;
    received.push(cmd);
    log(`<- cmd ${JSON.stringify(cmd)}`);
    void handle(cmd);
  });

  async function handle(cmd: DispenseCommand) {
    if (mode === 'noack') return;
    const previous = seen.get(cmd.orderId);
    if (previous) {
      await evt(previous);
      return;
    }
    if (cmd.expiresAt * 1000 < Date.now()) {
      await evt({ type: 'failed', orderId: cmd.orderId, reason: 'EXPIRED', ml: 0 });
      return;
    }
    if (busy || mode === 'busy') {
      await evt({ type: 'failed', orderId: cmd.orderId, reason: 'BUSY', ml: 0 });
      return;
    }
    busy = true;
    await evt({ type: 'ack', orderId: cmd.orderId });
    await status(true, 'DISPENSING');
    const share = mode === 'fail' ? 0.2 : mode === 'partial' ? 0.8 : 1;
    const ml = Math.round(cmd.ml * share);
    await new Promise((r) => setTimeout(r, (ml / 100) * msPer100));
    if (dead) return;
    const result =
      share === 1
        ? { type: 'done', orderId: cmd.orderId, ml, durationMs: Math.round((ml / 100) * msPer100) }
        : { type: 'failed', orderId: cmd.orderId, reason: 'NO_FLOW', ml };
    seen.set(cmd.orderId, result);
    busy = false;
    await evt(result);
    await status(true, 'IDLE');
  }

  return {
    setMode: (m) => {
      mode = m;
      log(`mode -> ${m}`);
    },
    received,
    close: async () => {
      await status(false, 'OFF').catch(() => undefined);
      await client.endAsync();
    },
    kill: () => {
      log('power cut');
      dead = true;
      client.stream?.destroy();
      client.end(true);
    },
  };
}
