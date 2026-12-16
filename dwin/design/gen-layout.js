// Writes dwin/DWIN_LAYOUT.md from spec.js:  node dwin/design/gen-layout.js
const fs = require('fs');
const path = require('path');
const SPEC = require('./spec.js');

const hex = (n) => '0x' + n.toString(16).toUpperCase().padStart(4, '0');
const name = (p) => `${String(p.id).padStart(2, '0')}_${p.name}`;
const kindText = {
  key: 'Basic touch, Return key code',
  int: 'Art variable (int16)',
  text: 'Text display (ASCII)',
  icon: 'Variable icon',
  bar: 'Variable icon (int16 0-100)',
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
L.push('| `design/out/icons/` | `NNN_name.bmp`, NNN = icon ID: `000`-`100` progress bar steps (800x56, ID = percent), `101`-`105` network icons (56x40), `106`-`115` countdown digits 0-9 (40x64) | Icon library `48.icl` |');
L.push('');
L.push('Re-render after a change: `powershell -ExecutionPolicy Bypass -File dwin\\design\\render.ps1`, then `node dwin/design/gen-layout.js`.');
L.push('');
L.push('## Notes for DGUS');
L.push('');
L.push('- Serial: UART2, 115200 8N1, CRC off (ARCHITECTURE.md section 7).');
L.push('- Every touch area writes its key code to VP `0x1000` with auto-upload on, so the ESP32 sees `5A A5 06 83 10 00 01 00 <code>`.');
L.push('- There are no text controls: every message is in the background images.');
L.push('- Step by step build instructions: [DGUS_BUILD_GUIDE.md](DGUS_BUILD_GUIDE.md).');
L.push('- Countdown on the QR pages (VP `0x1106`): Art variable with the digit icons 106-115 (40x64, navy on white), 2 digits, no leading zero.');
L.push('- Progress bar: Variable icon on VP `0x1100`, value 0-100 shows icon 0-100 (the bar filled to that percent) over the empty track in the Dispensing background.');
L.push('- Page 1 (Welcome): one touch area for key `0x0020` covers the whole screen. The overlay image does not outline it.');
L.push('- The QR pages hold a **test** QR that opens the demo server\'s simulated UPI page (`/sim/upi/qr/<ml>`, no real money). The address is set by `QR_BASE_URL` in `design/gen-qr.js`. Replace with the Razorpay static QR images in M4.10.');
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

// Firmware header: page ids, VP addresses and key codes for the ESP32 (same source as the screens).
const cname = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
const H = [];
H.push('/* Generated from dwin/design/spec.js by dwin/design/gen-layout.js: edit the spec, not this file. */');
H.push('#pragma once');
H.push('#include <stdint.h>');
H.push('');
H.push('/* Page ids (background order in 32.icl) */');
for (const p of SPEC.pages) H.push(`static const uint8_t PAGE_${p.name.toUpperCase()} = ${p.id};`);
H.push('');
H.push('/* VP addresses */');
for (const [k, v] of Object.entries(SPEC.vp)) H.push(`static const uint16_t VP_${cname(k)} = ${hex(v)};`);
H.push('');
H.push('/* Key codes written to VP_KEY by the touch areas */');
for (const [k, v] of Object.entries(SPEC.keys)) H.push(`static const uint16_t KEY_${cname(k)} = ${hex(v)};`);
H.push('');
const hdrPath = path.join(__dirname, '..', '..', 'firmware', 'esp32', 'include', 'dwin_layout.h');
fs.writeFileSync(hdrPath, H.join('\n'));
console.log('wrote firmware/esp32/include/dwin_layout.h');
