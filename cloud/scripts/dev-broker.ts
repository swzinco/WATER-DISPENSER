// npm run broker: a local MQTT broker on port 1883 for development (no auth, no TLS).
// Production uses Mosquitto with TLS and per-device credentials (see README).
import { createServer } from 'node:net';
import { Aedes } from 'aedes';

const port = Number(process.env.BROKER_PORT ?? 1883);
const broker = await Aedes.createBroker();
broker.on('client', (c) => console.log('client connected   ', c.id));
broker.on('clientDisconnect', (c) => console.log('client disconnected', c.id));
broker.on('publish', (packet, client) => {
  if (client) console.log(`${packet.topic.padEnd(18)} ${packet.payload.toString()}`);
});
createServer(broker.handle).listen(port, () => console.log(`dev MQTT broker on mqtt://127.0.0.1:${port}`));
