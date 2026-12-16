/*
 * N58Link.h - UART link to the Neoway N58 4G module ("$" dialect, docs/ARCHITECTURE.md section 9).
 *
 * From the TrackBot Gateway ESP32 firmware (D:\TRACKBOT_GW, firmware/esp32): HTTP POST and the cloud
 * Modbus messages removed; publish with retain, the N58's offline queue and NTP time added.
 *
 * The N58 owns the modem and the MQTT session; the ESP32 owns the settings and hands them over at every handshake.
 *
 *   ESP32 -> N58   $config_mqtt_data${"topic":..,"retain":..,"payload":..}$   publish (queued by the N58 while offline)
 *                  $query_mqtt_status$        ask for the MQTT state
 *                  $n58_reboot$               restart the module
 *   both ways      $hello$ / $hello_ack$      handshake, run again whenever either side restarts
 *   N58 -> ESP32   $cfg_req$ / $cfg_ack$ / $hs_ready$   the N58 pulls its MQTT settings from us
 *   ESP32 -> N58   $cfg_mqtt$                 the settings (built by the CfgBuilder callback)
 *   N58 -> ESP32   $modem_ready$              module booted (legacy)
 *                  MQTT connected | MQTT Sub ok | MQTT not connected | DATA CALL CONNECTED | ...  (plain text lines)
 *                  $mqtt_down${"topic":"..","payload":..}$   every received publish
 *                  $sig${"csq":N}$            signal quality
 *                  $time${"epoch":N}$         UTC seconds from NTP
 *
 * N58 lines are prefixed with CR LF, several messages can arrive glued together, and a plain
 * text line has no terminator of its own, so a text line also ends after a short silence.
 * update() must be called often from loop(); it never blocks.
 */
#pragma once

#include <Arduino.h>

#include "Net.h"

class N58Link : public Net {
public:
    enum class Mqtt : uint8_t { Unknown, NotConnected, Connected, Subscribed };

    static const size_t RX_SIZE = 1024;              /* a message is at most ~512 bytes */
    static const uint32_t TEXT_IDLE_MS = 40;         /* silence that ends a plain text line */
    static const uint32_t STALE_MS = 2000;           /* an unfinished $...$ message is dropped after this */
    static const uint32_t HELLO_PERIOD_MS = 1000;    /* hello retry until the N58 answers */
    static const uint32_t QUERY_RETRY_MS = 5000;     /* re-ask the MQTT state until the N58 answers */

    N58Link(HardwareSerial &port, int8_t txPin, int8_t rxPin);

    /* Builds the whole "$cfg_mqtt${...}$" frame into out; returns its length, or 0 if it cannot be built. */
    typedef size_t (*CfgBuilder)(char *out, size_t cap, void *ctx);
    void onConfigRequest(CfgBuilder builder, void *ctx) { _cfgBuilder = builder; _cfgCtx = ctx; }
    void setFirmware(const char *fw) { _fw = fw; }
    /* Sends the settings now (after they were edited). Does nothing before the N58 has said hello. */
    void pushConfig();
    bool peerSeen() const { return _peerSeen; }
    bool ready() const override { return _hsReady; }  /* handshake complete: the N58 has accepted the settings */
    /* handshake done, MQTT connected and the N58 heard from within 30 s */
    bool online(uint32_t nowMs) const override;

    void begin(uint32_t baud = 115200);
    const char *name() const override { return "4G (N58)"; }
    void update() override;

    /* Sends one complete command in a single write (the N58 expects it that way). */
    bool send(const char *data, size_t len);
    bool send(const char *text) { return send(text, strlen(text)); }
    /* Publishes payloadJson (a JSON value, at most MAX_PAYLOAD bytes) to <publish_prefix>/<topicSuffix>.
     * Needs only the handshake: while MQTT is down the N58 queues the message (10 at most) and sends it
     * on reconnect. False if the handshake is not complete or the message is too long. */
    static const size_t MAX_PAYLOAD = 460;           /* the N58 caps a publish at 512 bytes */
    bool publish(const char *topicSuffix, const char *payloadJson, size_t payloadLen, bool retain = false) override;
    uint32_t publishCount() const { return _published; }
    void queryStatus();
    void rebootModule();

    /* State, driven only by what the N58 tells us. */
    bool modemReady() const { return _modemReady; }
    Mqtt mqtt() const { return _mqtt; }
    bool mqttConnected() const { return _mqtt == Mqtt::Connected || _mqtt == Mqtt::Subscribed; }
    bool dataCall() const { return _dataCall; }
    /* Signal in dBm from the N58's CSQ report, or false while unknown (no report yet, CSQ 99, or older than 60 s). */
    bool signalDbm(int &dbm, uint32_t nowMs) const override;
    /* Network icon level 0-4 (0 = no usable signal or no MQTT). */
    uint8_t signalBars(uint32_t nowMs) const override;
    /* UTC seconds now, from the last $time$ message plus the time since; false until one has arrived. */
    bool utcNow(uint32_t &epoch) const override;
    uint32_t lastRxMs() const { return _lastRxMs; }
    uint32_t rxBytes() const { return _rxTotal; }
    uint32_t txBytes() const { return _txTotal; }
    uint32_t downCount() const { return _downCount; }
    uint32_t dropped() const { return _dropped; }

    /* Called for every message the N58 forwards from a subscribed topic. payload is the JSON
     * text as published (object/array), or the plain text when the sender published a string. */
    void onDown(DownHandler handler, void *ctx) override { _downHandler = handler; _downCtx = ctx; }
    const char *lastDownTopic() const { return _lastTopic; }

    /* Called for every other "$name${json}$" message from the N58. name has no '$' signs. */
    typedef void (*FrameHandler)(const char *name, const char *body, size_t bodyLen, void *ctx);
    void onFrame(FrameHandler handler, void *ctx) { _frameHandler = handler; _frameCtx = ctx; }

    /* Why the N58 cannot use MQTT (no credentials, settings rejected), or "" if it has not said. */
    const char *problem() const { return _problem; }
    uint32_t badDown() const { return _badDown; }

    static const char *mqttName(Mqtt m);
    void printStatus(Print &out, uint32_t nowMs) const override;
    void setTrace(bool on) { _trace = on; }

private:
    HardwareSerial &_port;
    int8_t _txPin, _rxPin;

    char _buf[RX_SIZE + 1];
    size_t _len = 0;
    uint32_t _lastByteMs = 0;
    uint32_t _lastRxMs = 0;
    uint32_t _lastQueryMs = 0;
    uint32_t _rxTotal = 0, _txTotal = 0, _downCount = 0, _dropped = 0;

    DownHandler _downHandler = nullptr;
    void *_downCtx = nullptr;
    FrameHandler _frameHandler = nullptr;
    void *_frameCtx = nullptr;
    char _problem[48] = "";
    char _lastTopic[96] = "";
    uint32_t _badDown = 0;
    uint32_t _published = 0;

    /* handshake */
    CfgBuilder _cfgBuilder = nullptr;
    void *_cfgCtx = nullptr;
    const char *_fw = "";
    uint32_t _bootId = 0, _peerBoot = 0, _lastHelloMs = 0;
    bool _peerSeen = false, _hsReady = false;
    void sendHello();
    void sendConfig();
    void peerHello(const char *body, size_t len, bool isAck);
    void peerRestarted();

    bool _modemReady = false;
    bool _dataCall = false;
    uint8_t _csq = 99;                               /* 0..31, 99 = not known */
    uint32_t _csqMs = 0;                             /* when the last report came; 0 = never */
    uint32_t _epoch = 0;                             /* last $time$ value; 0 = never */
    uint32_t _epochMs = 0;                           /* millis() when it arrived */
    bool _trace = false;
    bool _started = false;
    Mqtt _mqtt = Mqtt::Unknown;

    void parse(bool idle);
    void handleDollar(const char *msg, size_t len);
    void handleText(const char *line, size_t len);
    void handleDown(const char *body, size_t len);
    void handleFrame(const char *name, size_t nameLen, const char *body, size_t bodyLen);
    void consume(size_t n);
};
