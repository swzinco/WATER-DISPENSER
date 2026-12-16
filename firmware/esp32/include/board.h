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
#define PUMP_RELAY_PIN      4    /* HIGH = pump / solenoid on               */
#define FLOW_SENSOR_PIN     34   /* pulse input, input-only pin             */
#define LEVEL_SWITCH_PIN    35   /* optional tank float switch, input-only  */
#define STATUS_LED_PIN      2
