/*
 * SetupPortal.h - setup mode: the ESP32 runs its own hotspot "Satvam-<id>-Setup" (WPA2, password in Settings)
 * with a settings page at http://192.168.4.1 (a captive portal: phones open it on their own after joining).
 *
 * The page sets WiFi, cloud (machine ID, broker, port, user, password), network type, hotspot password and the
 * dispenser calibration. Passwords are never sent to the browser; an empty password field keeps the saved one.
 * Save stores everything in NVS and stays in setup mode; the setup button switches to normal mode.
 * Only runs in setup mode: the page has no login, so it is never reachable from the shop's WiFi.
 */
#pragma once

#include <Arduino.h>
#include <DNSServer.h>
#include <WebServer.h>

#include "Dispenser.h"
#include "Settings.h"

class SetupPortal {
public:
    SetupPortal() : _web(80) {}
    void begin(Settings &s, Dispenser &disp, const char *fw);
    void update();
    const char *apName() const { return _apName; }

private:
    WebServer _web;
    DNSServer _dns;
    Settings *_s = nullptr;
    Dispenser *_disp = nullptr;
    const char *_fw = "";
    char _apName[33] = "";
    uint32_t _scanMs = 0;

    void handleRoot();
    void handleSave();
    void redirect();
    void sendPage(const String &message, bool error);
};
