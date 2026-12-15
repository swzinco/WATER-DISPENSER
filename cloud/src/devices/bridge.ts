// Connects the server to the MQTT broker: receives machine events and status, sends commands.
import mqtt, { type MqttClient } from 'mqtt';
import type { Logger } from 'pino';
import type { OrderService } from '../orders/service.js';
import { deviceEventSchema, deviceStatusSchema, topics, type DeviceCommand } from './messages.js';

export type BridgeOptions = {
  url: string;
  username?: string;
  password?: string;
  deviceIds: string[];
  orders: OrderService;
  logger: Logger;
};

export type DeviceBridge = {
  publish: (deviceId: string, cmd: DeviceCommand) => Promise<void>;
  close: () => Promise<void>;
  client: MqttClient;
};

const TOPIC = /^wd\/([A-Za-z0-9_-]{1,32})\/(evt|status)$/;

export function connectBridge(opts: BridgeOptions): DeviceBridge {
  const log = opts.logger.child({ module: 'mqtt' });
  const client = mqtt.connect(opts.url, {
    username: opts.username || undefined,
    password: opts.password || undefined,
    clientId: `water-cloud-${process.pid}`,
    clean: true,
    reconnectPeriod: 2000,
  });

  client.on('connect', () => {
    log.info({ url: opts.url }, 'connected to broker');
    const subs = opts.deviceIds.flatMap((id) => [topics.evt(id), topics.status(id)]);
    client.subscribe(subs, { qos: 1 }, (err) => {
      if (err) log.error({ err }, 'subscribe failed');
    });
  });
  client.on('reconnect', () => log.warn('reconnecting to broker'));
  client.on('error', (err) => log.error({ err }, 'broker error'));

  client.on('message', (topic, payload) => {
    const m = TOPIC.exec(topic);
    if (!m) return;
    const [, deviceId, kind] = m as unknown as [string, string, 'evt' | 'status'];
    let json: unknown;
    try {
      json = JSON.parse(payload.toString('utf8'));
    } catch {
      log.warn({ topic }, 'non-JSON message ignored');
      return;
    }
    const handle =
      kind === 'evt'
        ? (() => {
            const p = deviceEventSchema.safeParse(json);
            if (!p.success) return log.warn({ topic, json }, 'invalid machine event ignored');
            return opts.orders.onDeviceEvent(deviceId, p.data);
          })()
        : (() => {
            const p = deviceStatusSchema.safeParse(json);
            if (!p.success) return log.warn({ topic, json }, 'invalid machine status ignored');
            return opts.orders.onDeviceStatus(deviceId, p.data);
          })();
    Promise.resolve(handle).catch((err) => log.error({ err, topic }, 'handling machine message failed'));
  });

  return {
    client,
    publish: (deviceId, cmd) =>
      new Promise<void>((resolve, reject) => {
        client.publish(topics.cmd(deviceId), JSON.stringify(cmd), { qos: 1 }, (err) => (err ? reject(err) : resolve()));
      }),
    close: () => client.endAsync(),
  };
}
