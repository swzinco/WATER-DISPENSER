// DWIN screen spec for DMG10600C070_03WTC (7", 1024 x 600, landscape).
// One source for: the background images, the preview images and DWIN_LAYOUT.md.
// Rects are [x, y, width, height] in screen pixels. Coordinates match the rendered images.
//
// Control kinds (DGUS II):
//   key   - Basic touch, "Return key code": writes `code` to VP 0x1000, auto-upload on
//   int   - Data variable display (int16), right/centre aligned in its rect
//   text  - Text display (ASCII), `bytes` long
//   icon  - Variable icon (value -> icon index)
//   bar   - progress bar driven by an int16 0..100 (see DWIN_LAYOUT.md)
(function (root) {
  const SPEC = {
    screen: { model: 'DMG10600C070_03WTC', width: 1024, height: 600 },

    // VP addresses (ARCHITECTURE.md section 7.2).
    vp: {
      key: 0x1000,
      progress: 0x1100,
      countdown: 0x1106,
      network: 0x1108,
    },

    // Return key codes written to VP 0x1000.
    keys: {
      ml250: 0x0001,
      ml500: 0x0002,
      ml1000: 0x0003,
      back: 0x0010,
      start: 0x0020,
    },

    // Icon library 48.icl (icons/NNN_name.bmp, NNN = icon ID): 0-100 progress bar steps (ID = percent),
    // 101-105 network icons, 106-115 countdown digits 0-9.
    // Network icon (Variable icon on VP 0x1108): value -> image in icons/.
    networkIcons: ['net_0_offline', 'net_1', 'net_2', 'net_3', 'net_4'],

    pages: [
      {
        id: 0, name: 'starting', title: 'Starting',
        purpose: 'Shown at power-on (logo, design partner credit, water) until the N58 reports MQTT_OK, then Welcome. No network after 60 s: Out of service.',
        controls: [],
      },
      {
        id: 1, name: 'welcome', title: 'Welcome',
        purpose: 'Idle screen. Any touch opens Choose water.',
        controls: [
          { kind: 'icon', vp: 'network', rect: [948, 22, 56, 40], label: 'Network icon (0 = offline, 1-4 bars)', sample: 4 },
          { kind: 'key', key: 'start', rect: [0, 0, 1024, 600], label: 'Touch anywhere to start (whole screen)', hidden: true },
        ],
      },
      {
        id: 2, name: 'choose', title: 'Choose water',
        purpose: 'Three sizes. Back, or 30 s without a touch: Welcome.',
        controls: [
          { kind: 'icon', vp: 'network', rect: [948, 22, 56, 40], label: 'Network icon', sample: 4 },
          { kind: 'key', key: 'ml250', rect: [47, 112, 290, 360], label: '250 ml card' },
          { kind: 'key', key: 'ml500', rect: [367, 112, 290, 360], label: '500 ml card' },
          { kind: 'key', key: 'ml1000', rect: [687, 112, 290, 360], label: '1000 ml card' },
          { kind: 'key', key: 'back', rect: [24, 506, 200, 72], label: 'Back' },
        ],
      },
      ...[[3, 250, 3], [4, 500, 5], [5, 1000, 10]].map(([id, ml, rupees]) => ({
        id, name: `qr_${ml}`, title: `Scan & pay ${ml} ml`, ml, rupees,
        purpose: `Static UPI QR for ${ml} ml (Rs ${rupees}). 90 s countdown. Payment: Dispensing. Cancel or timeout: Choose water.`,
        controls: [
          { kind: 'icon', vp: 'network', rect: [948, 22, 56, 40], label: 'Network icon', sample: 4 },
          { kind: 'int', vp: 'countdown', rect: [664, 490, 80, 64], digits: 2, align: 'right', label: 'Countdown, seconds (Art variable: digit icons 106-115 in 48.icl, 40x64)', sample: 85 },
          { kind: 'key', key: 'back', rect: [800, 486, 200, 72], label: 'Cancel' },
        ],
      })),
      {
        id: 6, name: 'dispensing', title: 'Dispensing',
        purpose: 'Water is running. The progress bar updates about 5 times a second.',
        controls: [
          { kind: 'bar', vp: 'progress', rect: [112, 300, 800, 56], label: 'Progress 0-100 % (Variable icon: icons 0-100 in 48.icl)', sample: 64 },
        ],
      },
      {
        id: 7, name: 'thank_you', title: 'Thank you',
        purpose: 'Shown for 5 s after done, then Welcome.',
        controls: [],
      },
      {
        id: 8, name: 'out_of_service', title: 'Out of service',
        purpose: 'No network, tank empty or maintenance. Message in red, no reason text. Leaves on its own when the cause clears.',
        controls: [],
      },
    ],
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = SPEC;
  else root.SPEC = SPEC;
})(typeof window !== 'undefined' ? window : globalThis);
