/* Generated from dwin/design/spec.js by dwin/design/gen-layout.js: edit the spec, not this file. */
#pragma once
#include <stdint.h>

/* Page ids (background order in 32.icl) */
static const uint8_t PAGE_STARTING = 0;
static const uint8_t PAGE_WELCOME = 1;
static const uint8_t PAGE_CHOOSE = 2;
static const uint8_t PAGE_QR_250 = 3;
static const uint8_t PAGE_QR_500 = 4;
static const uint8_t PAGE_QR_1000 = 5;
static const uint8_t PAGE_DISPENSING = 6;
static const uint8_t PAGE_THANK_YOU = 7;
static const uint8_t PAGE_OUT_OF_SERVICE = 8;

/* VP addresses */
static const uint16_t VP_KEY = 0x1000;
static const uint16_t VP_PROGRESS = 0x1100;
static const uint16_t VP_COUNTDOWN = 0x1106;
static const uint16_t VP_NETWORK = 0x1108;

/* Key codes written to VP_KEY by the touch areas */
static const uint16_t KEY_ML250 = 0x0001;
static const uint16_t KEY_ML500 = 0x0002;
static const uint16_t KEY_ML1000 = 0x0003;
static const uint16_t KEY_BACK = 0x0010;
static const uint16_t KEY_START = 0x0020;
