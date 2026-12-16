/*
 * Example of include/device_config.h: this machine's identity and MQTT broker.
 * Copy it to device_config.h and fill it in. device_config.h is git-ignored and must never be committed.
 * These are only first-boot defaults: the setup page (hotspot mode) saves its own values in NVS, which win.
 * With no WiFi network here or saved, the machine starts in setup mode.
 */
#pragma once

#define DEVICE_ID           "WD001"            /* topics wd/<id>/cmd|evt|status, MQTT client id and user */
#define MQTT_HOST           ""                 /* broker host name or IP */
#define MQTT_PORT           1883
#define MQTT_TLS            false
#define MQTT_USERNAME       DEVICE_ID
#define MQTT_PASSWORD       ""

#define NET_USE_WIFI        true               /* true: ESP32 WiFi; false: 4G through the N58 */
#define WIFI_SSID           ""
#define WIFI_PASSWORD       ""
#define SETUP_AP_PASSWORD   "change-me-please" /* setup hotspot, 8..32 characters */
