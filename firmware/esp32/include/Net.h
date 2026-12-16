/*
 * Net.h - what the rest of the firmware needs from the network link, whichever it is:
 * N58Link (4G, through the N58 module) or WifiLink (the ESP32's own WiFi). Topics are wd/<id>/<suffix>.
 */
#pragma once

#include <Arduino.h>

class Net {
public:
    /* A message on a subscribed topic, delivered from update() on the main loop. */
    typedef void (*DownHandler)(const char *topic, const char *payload, size_t payloadLen, void *ctx);

    virtual ~Net() {}
    virtual const char *name() const = 0;
    virtual void update() = 0;
    /* A publish can be handed over now (it may still be queued on the way). */
    virtual bool ready() const = 0;
    /* Connected to the cloud: the machine can sell. */
    virtual bool online(uint32_t nowMs) const = 0;
    /* Never blocks. False if it cannot be taken now: try again later. */
    virtual bool publish(const char *topicSuffix, const char *payloadJson, size_t payloadLen, bool retain = false) = 0;
    virtual void onDown(DownHandler handler, void *ctx) = 0;
    virtual bool signalDbm(int &dbm, uint32_t nowMs) const = 0;
    virtual uint8_t signalBars(uint32_t nowMs) const = 0;   /* network icon 0-4, 0 = offline */
    virtual bool utcNow(uint32_t &epoch) const = 0;          /* false until network time is known */
    virtual void printStatus(Print &out, uint32_t nowMs) const = 0;
};
