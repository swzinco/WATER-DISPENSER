/*
 * Settings.h - this machine's settings, kept in NVS (Preferences namespace "cfg").
 *
 * Set on the setup page (hotspot mode). Anything never saved falls back to the build defaults in
 * include/device_config.h (git-ignored), so a fresh board still starts with sensible values.
 * Dispenser calibration has its own namespace (Dispenser.h).
 */
#pragma once

#include <Arduino.h>

struct Settings {
    bool useWifi = true;            /* true: ESP32 WiFi; false: 4G through the N58 */
    char wifiSsid[33] = "";
    char wifiPass[65] = "";
    char deviceId[16] = "";         /* topics wd/<id>/..., MQTT client id and user */
    char mqttHost[64] = "";
    uint16_t mqttPort = 1883;
    char mqttUser[32] = "";
    char mqttPass[65] = "";
    char apPass[33] = "";           /* setup hotspot password, 8..32 characters */

    void load();
    void save() const;
    void printTo(Print &out) const; /* passwords only as set / not set */

    /* The setup-mode flag survives the restart that enters or leaves setup mode. */
    static bool setupRequested();
    static void requestSetup(bool on);

    static bool validId(const char *id);   /* 1..15 of A-Z a-z 0-9 _ - */
};
