// Writes dwin/DWIN_LAYOUT.md from spec.js:  node dwin/design/gen-layout.js
const fs = require('fs');
const path = require('path');
const SPEC = require('./spec.js');

const hex = (n) => '0x' + n.toString(16).toUpperCase().padStart(4, '0');
const name = (p) => `${String(p.id).padStart(2, '0')}_${p.name}`;
const kindText = {
  key: 'Basic touch, Return key code',
  int: 'Data variable display (int16)',
  text: 'Text display (ASCII)',
  icon: 'Variable icon',
  bar: 'Progress bar (int16 0-100)',
  input: 'Data input (numeric keypad)',
};

const L = [];
L.push('# DWIN screen layout');
L.push('');
L.push(`Display: **${SPEC.screen.model}** (7", ${SPEC.screen.width} x ${SPEC.screen.height}, landscape). Generated from \`design/spec.js\` by \`design/gen-layout.js\`: edit the spec, not this file.`);
L.push('');
L.push('## Files');
L.push('');
L.push('| Folder | What | Use |');
L.push('|---|---|---|');
L.push('| `design/out/backgrounds/` | `NN_name.bmp`, 24-bit, 1024x600, no live values | Page backgrounds in DGUS II. The number prefix is the page id |');
L.push('| `design/out/preview/` | Same pages with sample values | How the customer sees it |');
L.push('| `design/out/overlay/` | Preview + outline and VP / key code of every control | Placing controls in DGUS |');
L.push('| `design/out/icons/` | `net_0_offline` .. `net_4` (56x40), `bar_full` (800x56) | Icon library: network icon, progress bar |');
L.push('');
L.push('Re-render after a change: `powershell -ExecutionPolicy Bypass -File dwin\\design\\render.ps1`, then `node dwin/design/gen-layout.js`.');
L.push('');
L.push('## Notes for DGUS');
L.push('');
L.push('- Serial: UART2, 115200 8N1, CRC off (ARCHITECTURE.md section 7).');
L.push('- Every touch area writes its key code to VP `0x1000` with auto-upload on, so the ESP32 sees `5A A5 06 83 10 00 01 00 <code>`.');
L.push('- Text controls are left-aligned in DGUS. The ESP32 centres the problem / out-of-service text by padding with spaces (use a fixed-width ASCII font).');
L.push('- Live values use the DWIN font in navy `#2B2D6F` (problem text: amber `#A45F00`) with a transparent background; the boxes behind them are in the background image.');
L.push('- Progress bar: the empty track is in the Dispensing background; show VP `0x1100` (0-100 %) over it with `icons/bar_full.bmp`.');
L.push('- Page 1 (Welcome): one touch area for key `0x0020` covers the screen except the hidden service corner (top-left 120x120, key `0x0030`). The overlay image does not outline the large area.');
L.push('- The QR pages hold a **placeholder** QR (plain text, not a payment QR). Replace it with the Razorpay static QR images in M4.10.');
L.push('');
L.push('## Pages');
L.push('');
L.push('| Page | File | Screen | Behaviour |');
L.push('|---|---|---|---|');
for (const p of SPEC.pages) L.push(`| ${p.id} | \`${name(p)}\` | ${p.title} | ${p.purpose} |`);
L.push('');
L.push('## Controls per page');
for (const p of SPEC.pages) {
  L.push('');
  L.push(`### ${p.id} ${p.title}`);
  L.push('');
  if (!p.controls.length) { L.push('No controls: background only.'); continue; }
  L.push('| Control | DGUS type | VP / key code | x | y | w | h | Detail |');
  L.push('|---|---|---|---|---|---|---|---|');
  for (const c of p.controls) {
    const [x, y, w, h] = c.rect;
    const addr = c.kind === 'key' ? `VP \`0x1000\` = \`${hex(SPEC.keys[c.key])}\`` : `VP \`${hex(SPEC.vp[c.vp])}\``;
    const detail = [
      c.digits ? `${c.digits} digits` : '',
      c.bytes ? `${c.bytes} bytes` : '',
      c.font ? `font ~${c.font} px` : '',
      c.align ? `${c.align}-aligned` : '',
      c.sample !== undefined && c.sample !== null ? `sample: ${c.sample}` : '',
    ].filter(Boolean).join(', ');
    L.push(`| ${c.label} | ${kindText[c.kind]} | ${addr} | ${x} | ${y} | ${w} | ${h} | ${detail} |`);
  }
}
L.push('');
L.push('## All VP addresses');
L.push('');
L.push('| VP | Name |');
L.push('|---|---|');
for (const [k, v] of Object.entries(SPEC.vp)) L.push(`| \`${hex(v)}\` | ${k} |`);
L.push('');
L.push('## All key codes (written to VP `0x1000`)');
L.push('');
L.push('| Code | Name |');
L.push('|---|---|');
for (const [k, v] of Object.entries(SPEC.keys)) L.push(`| \`${hex(v)}\` | ${k} |`);
L.push('');

fs.writeFileSync(path.join(__dirname, '..', 'DWIN_LAYOUT.md'), L.join('\n'));
console.log('wrote dwin/DWIN_LAYOUT.md');
