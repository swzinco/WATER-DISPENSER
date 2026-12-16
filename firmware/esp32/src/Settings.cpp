#include "Settings.h"

#include <Preferences.h>

#if __has_include("device_config.h")
#include "device_config.h"
#else
#include "device_config.example.h"
#endif

/* Older device_config.h files do not have these. */
#ifndef NET_USE_WIFI
#define NET_USE_WIFI true
#endif
#ifndef WIFI_SSID
#define WIFI_SSID ""
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD ""
#endif
#ifndef SETUP_AP_PASSWORD
#define SETUP_AP_PASSWORD "satvam-setup"
#endif

static void getStr(Preferences &p, const char *key, char *out, size_t cap, const char *def)
{
    if (p.isKey(key)) p.getString(key, out, cap);
    else strlcpy(out, def, cap);
}

void Settings::load()
{
    Preferences p;
    const bool ok = p.begin("cfg", true);    /* read-only: fails (and defaults are used) until the first save */
    useWifi = ok && p.isKey("wifi") ? p.getBool("wifi") : NET_USE_WIFI;
    if (ok) {
        getStr(p, "ssid", wifiSsid, sizeof(wifiSsid), WIFI_SSID);
        getStr(p, "wpass", wifiPass, sizeof(wifiPass), WIFI_PASSWORD);
        getStr(p, "id", deviceId, sizeof(deviceId), DEVICE_ID);
        getStr(p, "host", mqttHost, sizeof(mqttHost), MQTT_HOST);
        mqttPort = p.isKey("port") ? p.getUShort("port") : MQTT_PORT;
        getStr(p, "user", mqttUser, sizeof(mqttUser), MQTT_USERNAME);
        getStr(p, "mpass", mqttPass, sizeof(mqttPass), MQTT_PASSWORD);
        getStr(p, "appass", apPass, sizeof(apPass), SETUP_AP_PASSWORD);
        p.end();
    } else {
        strlcpy(wifiSsid, WIFI_SSID, sizeof(wifiSsid));
        strlcpy(wifiPass, WIFI_PASSWORD, sizeof(wifiPass));
        strlcpy(deviceId, DEVICE_ID, sizeof(deviceId));
        strlcpy(mqttHost, MQTT_HOST, sizeof(mqttHost));
        mqttPort = MQTT_PORT;
        strlcpy(mqttUser, MQTT_USERNAME, sizeof(mqttUser));
        strlcpy(mqttPass, MQTT_PASSWORD, sizeof(mqttPass));
        strlcpy(apPass, SETUP_AP_PASSWORD, sizeof(apPass));
    }
    if (!validId(deviceId)) strlcpy(deviceId, "WD001", sizeof(deviceId));
    if (strlen(apPass) < 8) strlcpy(apPass, "satvam-setup", sizeof(apPass));
    if (mqttPort == 0) mqttPort = 1883;
}

void Settings::save() const
{
    Preferences p;
    if (!p.begin("cfg", false)) return;
    p.putBool("wifi", useWifi);
    p.putString("ssid", wifiSsid);
    p.putString("wpass", wifiPass);
    p.putString("id", deviceId);
    p.putString("host", mqttHost);
    p.putUShort("port", mqttPort);
    p.putString("user", mqttUser);
    p.putString("mpass", mqttPass);
    p.putString("appass", apPass);
    p.end();
}

void Settings::printTo(Print &out) const
{
    out.printf("settings: network %s, WiFi \"%s\" (password %s), machine %s\n", useWifi ? "WiFi" : "4G (N58)", wifiSsid,
               wifiPass[0] ? "set" : "not set", deviceId);
    out.printf("settings: broker %s:%u, user %s (password %s), setup hotspot password %s\n", mqttHost, mqttPort,
               mqttUser, mqttPass[0] ? "set" : "not set", apPass[0] ? "set" : "not set");
}

bool Settings::setupRequested()
{
    Preferences p;
    if (!p.begin("cfg", true)) return false;
    const bool on = p.getBool("setup", false);
    p.end();
    return on;
}

void Settings::requestSetup(bool on)
{
    Preferences p;
    if (!p.begin("cfg", false)) return;
    p.putBool("setup", on);
    p.end();
}

bool Settings::validId(const char *id)
{
    const size_t n = strlen(id);
    if (n == 0 || n > 15) return false;
    for (size_t i = 0; i < n; i++) {
        const char c = id[i];
        if (!isalnum((unsigned char)c) && c != '_' && c != '-') return false;
    }
    return true;
}
