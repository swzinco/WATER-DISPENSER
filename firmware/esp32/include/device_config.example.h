/*
 * Example of include/device_config.h: this machine's identity and MQTT broker.
 * Copy it to device_config.h and fill it in. device_config.h is git-ignored and must never be committed.
 * Without it the firmware builds with these placeholders, and the N58 rejects them ("host missing").
 * Later these values move to NVS (set over the console or from the cloud).
 */
#pragma once

#define DEVICE_ID           "WD001"            /* topics wd/<id>/cmd|evt|status, MQTT client id and user */
#define MQTT_HOST           ""                 /* broker host name or IP */
#define MQTT_PORT           1883
#define MQTT_TLS            false
#define MQTT_USERNAME       DEVICE_ID
#define MQTT_PASSWORD       ""
