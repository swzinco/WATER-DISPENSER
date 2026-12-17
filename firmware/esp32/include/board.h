/*
 * board.h - pin assignments for the Satvam water dispenser controller (ESP32-WROOM-32E).
 *
 * Layout from the TrackBot gateway board.h. NOT CONFIRMED for our board yet (tracker P0.3):
 * the N58 pins are TrackBot's product pins; DWIN, relay, flow sensor and level switch are proposals.
 */
#pragma once

/* N58 4G module on UART1 (UART0 is the USB console) - TrackBot wiring */
#define N58_UART_NUM        1
#define N58_TX_PIN          25   /* -> N58 UART2 RX                         */
#define N58_RX_PIN          26   /* <- N58 UART2 TX                         */
#define N58_PWRKEY_PIN      23   /* via NPN, not driven by the firmware yet */
#define N58_RESET_PIN       13   /* via NPN, not driven by the firmware yet */

/* DWIN display on UART2 (proposal) */
#define DWIN_UART_NUM       2
#define DWIN_TX_PIN         17
#define DWIN_RX_PIN         16

/* Dispensing hardware (proposal, ARCHITECTURE.md section 8) */
#define PUMP_RELAY_PIN      4    /* relay 1: pump                           */
#define VALVE_RELAY_PIN     33   /* relay 2: solenoid valve                 */
/* Relay module input: low-level trigger (IN LOW = relay on). For a high-level trigger module swap the two. */
#define RELAY_ON            LOW
#define RELAY_OFF           HIGH
#define FLOW_SENSOR_PIN     34   /* pulse input, input-only pin             */
#define LEVEL_SWITCH_PIN    35   /* optional tank float switch, input-only  */
#define STATUS_LED_PIN      2

/* Setup button: the board's BOOT button (GPIO0, LOW when pressed). One press switches normal <-> setup mode.
 * A panel button can go on any free pin (e.g. 27) with a pull-up; change the pin here. */
#define SETUP_BUTTON_PIN    0
#define SETUP_DEBOUNCE_MS   50
