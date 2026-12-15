// npm run sim -- [--mode ok|fail|partial|noack|busy] [--speed <ms per 100 ml>]
// Runs a fake machine against MQTT_URL / DEVICE_ID from .env. Type a mode name + Enter to switch modes.
import 'dotenv/config';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { startSimulator, type SimMode } from './lib/simulator.js';

const MODES: SimMode[] = ['ok', 'fail', 'partial', 'noack', 'busy'];
const { values } = parseArgs({
  options: { mode: { type: 'string', default: 'ok' }, speed: { type: 'string', default: '1000' } },
});
if (!MODES.includes(values.mode as SimMode)) throw new Error(`--mode must be one of ${MODES.join(', ')}`);

const sim = await startSimulator({
  url: process.env.MQTT_URL ?? 'mqtt://127.0.0.1:1883',
  deviceId: process.env.DEVICE_ID ?? 'WD001',
  username: process.env.SIM_MQTT_USERNAME,
  password: process.env.SIM_MQTT_PASSWORD,
  mode: values.mode as SimMode,
  msPer100ml: Number(values.speed),
  log: (line) => console.log(new Date().toISOString().slice(11, 19), line),
});

console.log(`Type one of: ${MODES.join(', ')}  (Ctrl+C to stop; the machine goes offline)`);
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = line.trim() as SimMode;
  if (MODES.includes(m)) sim.setMode(m);
});
process.on('SIGINT', async () => {
  await sim.close();
  process.exit(0);
});
