/*
 * WifiLink.h - the cloud link over the ESP32's own WiFi (demo build: no N58).
 *
 * Station mode with the saved network; MQTT with ESP-IDF's esp-mqtt client (its own task, auto-reconnect,
 * QoS 1, last will {"online":false} retained on wd/<id>/status, clean session). Subscribes to wd/<id>/cmd.
 * Network time from NTP. Signal bars from the WiFi RSSI.
 *
 * Thread safety: esp-mqtt calls back from its own task. Received messages are copied into a FreeRTOS queue and
 * handed to the DownHandler from update() on the main loop. Publishing uses esp_mqtt_client_enqueue, which only
 * queues (the MQTT task sends), so the main loop - and with it the pump stop - never waits on the network.
 */
#pragma once

#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <mqtt_client.h>

#include "Net.h"
#include "Settings.h"

class WifiLink : public Net {
public:
    static const size_t MAX_TOPIC = 64;
    static const size_t MAX_PAYLOAD = 512;

    void begin(const Settings &s);

    const char *name() const override { return "WiFi"; }
    void update() override;
    bool ready() const override { return _mqttUp; }
    bool online(uint32_t nowMs) const override;
    bool publish(const char *topicSuffix, const char *payloadJson, size_t payloadLen, bool retain = false) override;
    void onDown(DownHandler handler, void *ctx) override { _handler = handler; _ctx = ctx; }
    bool signalDbm(int &dbm, uint32_t nowMs) const override;
    uint8_t signalBars(uint32_t nowMs) const override;
    bool utcNow(uint32_t &epoch) const override;
    void printStatus(Print &out, uint32_t nowMs) const override;

private:
    struct Msg {
        char topic[MAX_TOPIC + 1];
        uint16_t len;
        char payload[MAX_PAYLOAD + 1];
    };

    esp_mqtt_client_handle_t _client = nullptr;
    QueueHandle_t _rx = nullptr;
    Msg _msg;                         /* main-loop copy of one received message */
    Msg _cbMsg;                       /* used only by the MQTT task */
    volatile bool _mqttUp = false;
    volatile uint32_t _connects = 0, _dropped = 0;
    uint32_t _received = 0, _published = 0;
    uint32_t _wifiLostMs = 0;
    bool _started = false;

    char _prefix[24] = "";            /* wd/<id> */
    char _uri[96] = "";
    char _clientId[16] = "", _user[32] = "", _pass[65] = "";
    char _willTopic[40] = "";
    char _cmdTopic[40] = "";

    DownHandler _handler = nullptr;
    void *_ctx = nullptr;

    static void onEvent(void *arg, esp_event_base_t base, int32_t id, void *data);
};
