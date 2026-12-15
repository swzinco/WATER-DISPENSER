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
//   input - Data input (numeric keypad), auto-upload on
(function (root) {
  const SPEC = {
    screen: { model: 'DMG10600C070_03WTC', width: 1024, height: 600 },

    // VP addresses (ARCHITECTURE.md section 7.2).
    vp: {
      key: 0x1000,
      progress: 0x1100,
      dispensedMl: 0x1102,
      targetMl: 0x1104,
      countdown: 0x1106,
      network: 0x1108,
      problemText: 0x1200,
      outOfServiceText: 0x1210,
      serviceRssi: 0x1300,
      servicePulsesPerLitre: 0x1302,
      serviceOrdersToday: 0x1304,
      serviceNetState: 0x1310,
      serviceFirmware: 0x1320,
      serviceTank: 0x1330,
      servicePin: 0x1400,
    },

    // Return key codes written to VP 0x1000.
    keys: {
      ml250: 0x0001,
      ml500: 0x0002,
      ml1000: 0x0003,
      back: 0x0010,
      start: 0x0020,
      serviceCorner: 0x0030, // hidden; the ESP32 opens Service login after 5 taps within 3 s
      testDispense: 0x0040,
      serviceExit: 0x0042,
    },

    // Network icon (Variable icon on VP 0x1108): value -> image in icons/.
    networkIcons: ['net_0_offline', 'net_1', 'net_2', 'net_3', 'net_4'],

    pages: [
      {
        id: 0, name: 'starting', title: 'Starting',
        purpose: 'Shown at power-on until the N58 reports MQTT_OK, then Welcome. No network after 60 s: Out of service.',
        controls: [],
      },
      {
        id: 1, name: 'welcome', title: 'Welcome',
        purpose: 'Idle screen. Any touch opens Choose water.',
        controls: [
          { kind: 'icon', vp: 'network', rect: [948, 22, 56, 40], label: 'Network icon (0 = offline, 1-4 bars)', sample: 4 },
          { kind: 'key', key: 'serviceCorner', rect: [0, 0, 120, 120], label: 'Hidden service corner (top-left)' },
          { kind: 'key', key: 'start', rect: [120, 0, 904, 600], label: 'Touch anywhere to start (all of the screen except the service corner)', hidden: true },
          { kind: 'key', key: 'start', rect: [0, 120, 120, 480], label: 'Touch to start (strip below the service corner)', hidden: true },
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
          { kind: 'int', vp: 'countdown', rect: [672, 486, 96, 64], digits: 2, font: 48, label: 'Countdown, seconds', sample: 85 },
          { kind: 'key', key: 'back', rect: [800, 486, 200, 72], label: 'Cancel' },
        ],
      })),
      {
        id: 6, name: 'dispensing', title: 'Dispensing',
        purpose: 'Water is running. Values update about 5 times a second.',
        controls: [
          { kind: 'bar', vp: 'progress', rect: [112, 300, 800, 56], label: 'Progress 0-100 %', sample: 64 },
          { kind: 'int', vp: 'dispensedMl', rect: [300, 384, 190, 80], digits: 4, font: 64, align: 'right', label: 'Dispensed ml', sample: 320 },
          { kind: 'int', vp: 'targetMl', rect: [540, 384, 150, 80], digits: 4, font: 64, align: 'left', label: 'Target ml', sample: 500 },
        ],
      },
      {
        id: 7, name: 'thank_you', title: 'Thank you',
        purpose: 'Shown for 5 s after done, then Welcome.',
        controls: [],
      },
      {
        id: 8, name: 'problem', title: 'Problem with your order',
        purpose: 'Dispense failed (NO_FLOW, timeout, low water mid-fill). Shown for 10 s, then Welcome.',
        controls: [
          { kind: 'text', vp: 'problemText', bytes: 40, rect: [162, 318, 700, 60], font: 28, label: 'What happened, written by the ESP32', sample: 'Dispensed 120 of 500 ml.' },
        ],
      },
      {
        id: 9, name: 'out_of_service', title: 'Out of service',
        purpose: 'No network, tank empty or maintenance. Leaves on its own when the cause clears.',
        controls: [
          { kind: 'text', vp: 'outOfServiceText', bytes: 40, rect: [162, 318, 700, 60], font: 28, label: 'Reason, written by the ESP32', sample: 'No network connection' },
          { kind: 'key', key: 'serviceCorner', rect: [0, 0, 120, 120], label: 'Hidden service corner (top-left)' },
        ],
      },
      {
        id: 10, name: 'service_login', title: 'Service login',
        purpose: 'Technician PIN. The ESP32 checks the PIN; wrong PIN or 30 s idle: back to the previous screen.',
        controls: [
          { kind: 'input', vp: 'servicePin', rect: [362, 220, 300, 80], digits: 4, font: 48, label: 'PIN (numeric keypad, 4 digits)', sample: null },
          { kind: 'key', key: 'serviceExit', rect: [24, 506, 200, 72], label: 'Back' },
        ],
      },
      {
        id: 11, name: 'service', title: 'Service',
        purpose: 'Technician screen: machine state and a test dispense.',
        controls: [
          { kind: 'int', vp: 'serviceRssi', rect: [72, 186, 260, 56], digits: 4, font: 40, align: 'left', label: 'Signal, dBm (negative)', sample: -71 },
          { kind: 'text', vp: 'serviceNetState', bytes: 16, align: 'left', rect: [382, 186, 260, 56], font: 32, label: 'Network state', sample: 'MQTT_OK' },
          { kind: 'text', vp: 'serviceFirmware', bytes: 16, align: 'left', rect: [692, 186, 260, 56], font: 32, label: 'Firmware version', sample: 'esp32 1.0.0' },
          { kind: 'text', vp: 'serviceTank', bytes: 16, align: 'left', rect: [72, 346, 260, 56], font: 32, label: 'Tank', sample: 'OK' },
          { kind: 'int', vp: 'servicePulsesPerLitre', rect: [382, 346, 260, 56], digits: 5, font: 40, align: 'left', label: 'Flow sensor pulses per litre', sample: 450 },
          { kind: 'int', vp: 'serviceOrdersToday', rect: [692, 346, 260, 56], digits: 4, font: 40, align: 'left', label: 'Orders today', sample: 17 },
          { kind: 'key', key: 'testDispense', rect: [560, 506, 240, 72], label: 'Test 100 ml' },
          { kind: 'key', key: 'serviceExit', rect: [824, 506, 176, 72], label: 'Exit' },
        ],
      },
    ],
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = SPEC;
  else root.SPEC = SPEC;
})(typeof window !== 'undefined' ? window : globalThis);
