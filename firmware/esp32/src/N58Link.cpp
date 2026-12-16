/* From the TrackBot Gateway ESP32 firmware; see N58Link.h for what changed. */
#include "N58Link.h"

#include <ArduinoJson.h>

N58Link::N58Link(HardwareSerial &port, int8_t txPin, int8_t rxPin)
    : _port(port), _txPin(txPin), _rxPin(rxPin)
{
}

void N58Link::begin(uint32_t baud)
{
    _port.setRxBufferSize(1024);                 /* must be set before begin() */
    _port.begin(baud, SERIAL_8N1, _rxPin, _txPin);
    _len = 0;
    _started = true;
    _lastQueryMs = millis();
    do { _bootId = esp_random(); } while (_bootId == 0);
    _peerSeen = false;
    _hsReady = false;
    sendHello();
    Serial.printf("n58: link up on UART, TX GPIO%d RX GPIO%d, %lu baud\n", _txPin, _rxPin, (unsigned long)baud);
}

bool N58Link::send(const char *data, size_t len)
{
    if (!_started || len == 0) return false;
    if (_trace) Serial.printf("n58 >> %.*s\n", (int)len, data);
    _txTotal += len;
    return _port.write((const uint8_t *)data, len) == len;
}

bool N58Link::publish(const char *topicSuffix, const char *payloadJson, size_t payloadLen, bool retain)
{
    if (!_started || !_hsReady || payloadLen == 0 || payloadLen > MAX_PAYLOAD) return false;
    char msg[MAX_PAYLOAD + 112];
    /* "retain" goes before "payload": the N58 looks keys up by their first match */
    const int n = snprintf(msg, sizeof(msg), "$config_mqtt_data${\"topic\":\"%s\",\"retain\":%s,\"payload\":%.*s}$",
                           topicSuffix, retain ? "true" : "false", (int)payloadLen, payloadJson);
    if (n <= 0 || (size_t)n >= sizeof(msg)) return false;
    if (!send(msg, (size_t)n)) return false;
    _published++;
    return true;
}

void N58Link::queryStatus()
{
    _lastQueryMs = millis();
    send("$query_mqtt_status$");
}

void N58Link::rebootModule()
{
    _modemReady = false;
    _mqtt = Mqtt::Unknown;
    _dataCall = false;
    send("$n58_reboot$");
}

void N58Link::update()
{
    if (!_started) return;
    const uint32_t now = millis();

    while (_port.available()) {
        const int b = _port.read();
        if (b < 0) break;
        _lastByteMs = now;
        _lastRxMs = now;
        _rxTotal++;
        if (_len >= RX_SIZE) {               /* no complete message fits: start over */
            _dropped++;
            _len = 0;
        }
        _buf[_len++] = (char)b;
    }
    _buf[_len] = '\0';

    parse(_len > 0 && now - _lastByteMs >= TEXT_IDLE_MS);

    /* Until the N58 has answered, say hello once a second (it may be booting or not listening yet). */
    if (!_peerSeen && now - _lastHelloMs >= HELLO_PERIOD_MS) sendHello();

    /* Ask for the MQTT state until the N58 has answered once (it only reports on request). */
    if (_mqtt == Mqtt::Unknown && now - _lastQueryMs >= QUERY_RETRY_MS) queryStatus();
}

void N58Link::sendHello()
{
    _lastHelloMs = millis();
    char msg[128];
    const int n = snprintf(msg, sizeof(msg), "$hello${\"role\":\"esp\",\"proto\":1,\"boot\":%lu,\"fw\":\"%s\"}$",
                           (unsigned long)_bootId, _fw);
    if (n > 0 && (size_t)n < sizeof(msg)) send(msg, (size_t)n);
}

/* The credentials are in this frame: it is never printed, not even with trace on. */
void N58Link::sendConfig()
{
    if (!_cfgBuilder) return;
    char frame[1024];
    const size_t n = _cfgBuilder(frame, sizeof(frame), _cfgCtx);
    if (n == 0 || n >= sizeof(frame)) {
        Serial.println("n58: cannot build the MQTT settings");
        return;
    }
    const bool t = _trace;
    _trace = false;
    send(frame, n);
    _trace = t;
    Serial.printf("n58: sent MQTT settings (%u bytes)\n", (unsigned)n);
}

void N58Link::pushConfig()
{
    if (!_peerSeen) return;
    sendConfig();
}

/* The N58 started again (new boot id): it has lost its settings and its MQTT state. */
void N58Link::peerRestarted()
{
    _hsReady = false;
    _mqtt = Mqtt::Unknown;
    _dataCall = false;
    _lastQueryMs = millis();
}

void N58Link::peerHello(const char *body, size_t len, bool isAck)
{
    JsonDocument d;
    const uint32_t boot = (!deserializeJson(d, body, len) && d["boot"].is<uint32_t>()) ? d["boot"].as<uint32_t>() : 0;
    if (!isAck) {
        char msg[128];
        const int n = snprintf(msg, sizeof(msg),
                               "$hello_ack${\"role\":\"esp\",\"proto\":1,\"boot\":%lu,\"peer_boot\":%lu}$",
                               (unsigned long)_bootId, (unsigned long)boot);
        if (n > 0 && (size_t)n < sizeof(msg)) send(msg, (size_t)n);
    }
    /* A missing boot id counts as a restart; the same id again is only a retry. */
    if (boot == 0 || boot != _peerBoot || !_peerSeen) {
        if (_peerSeen) Serial.println("n58: the N58 restarted");
        _peerBoot = boot;
        peerRestarted();
    }
    _peerSeen = true;
}

void N58Link::consume(size_t n)
{
    if (n >= _len) {
        _len = 0;
    } else {
        memmove(_buf, _buf + n, _len - n);
        _len -= n;
    }
    _buf[_len] = '\0';
}

/* idle = the line has been quiet for TEXT_IDLE_MS, so whatever is buffered is complete. */
void N58Link::parse(bool idle)
{
    for (;;) {
        size_t skip = 0;
        while (skip < _len && (_buf[skip] == '\r' || _buf[skip] == '\n' || _buf[skip] == ' ' || _buf[skip] == '\0')) skip++;
        if (skip) consume(skip);
        if (_len == 0) return;

        if (_buf[0] == '$') {
            /* "$name$" or "$name${json}$": the name ends at the second '$'. */
            char *second = (char *)memchr(_buf + 1, '$', _len - 1);
            if (!second) {
                if (millis() - _lastByteMs > STALE_MS) { _dropped++; consume(_len); }
                return;                              /* wait for the rest */
            }
            const size_t nameLen = (size_t)(second - _buf) + 1;      /* includes both '$' */
            if (nameLen == _len && !idle) return;                    /* a body may still follow */

            /* A message with a body is "$name$" immediately followed by JSON, which ends at the next '$'.
             * Recognising it by the '{' (not by the name) keeps new message types from corrupting the stream. */
            const bool hasBody = nameLen < _len && (_buf[nameLen] == '{' || _buf[nameLen] == '[');
            if (hasBody) {
                char *close = (char *)memchr(_buf + nameLen, '$', _len - nameLen);
                if (!close) {
                    if (millis() - _lastByteMs > STALE_MS) { _dropped++; consume(_len); }
                    return;
                }
                handleFrame(_buf + 1, nameLen - 2, _buf + nameLen, (size_t)(close - (_buf + nameLen)));
                consume((size_t)(close - _buf) + 1);
                continue;
            }
            handleDollar(_buf, nameLen);
            consume(nameLen);
            continue;
        }

        /* Plain text: up to CR/LF, the next '$', or silence. */
        size_t end = 0;
        while (end < _len && _buf[end] != '\r' && _buf[end] != '\n' && _buf[end] != '$') end++;
        if (end == _len && !idle) return;            /* may still be growing */
        handleText(_buf, end);
        consume(end);
    }
}

bool N58Link::signalDbm(int &dbm, uint32_t nowMs) const
{
    if (_csqMs == 0 || _csq > 31 || nowMs - _csqMs > 60000UL) return false;
    dbm = -113 + 2 * (int)_csq;
    return true;
}

uint8_t N58Link::signalBars(uint32_t nowMs) const
{
    int dbm;
    if (!mqttConnected() || !signalDbm(dbm, nowMs)) return 0;
    if (dbm >= -75) return 4;      /* same bands as the cloud dashboard: >= -75 good */
    if (dbm >= -85) return 3;      /* >= -85 fair */
    if (dbm >= -95) return 2;
    return 1;
}

bool N58Link::online(uint32_t nowMs) const
{
    return _hsReady && mqttConnected() && _lastRxMs != 0 && nowMs - _lastRxMs < 30000;
}

bool N58Link::utcNow(uint32_t &epoch) const
{
    if (_epoch == 0) return false;
    epoch = _epoch + (millis() - _epochMs) / 1000;
    return true;
}

void N58Link::handleDollar(const char *msg, size_t len)
{
    if (_trace) Serial.printf("n58 << %.*s\n", (int)len, msg);
    if (len == strlen("$modem_ready$") && memcmp(msg, "$modem_ready$", len) == 0) {
        _modemReady = true;
        _mqtt = Mqtt::Unknown;                       /* the module restarted: its MQTT state is new */
        Serial.println("n58: modem ready");
        queryStatus();
        return;
    }
    Serial.printf("n58: unknown message %.*s\n", (int)len, msg);
}

void N58Link::handleText(const char *line, size_t len)
{
    if (len == 0) return;
    if (_trace) Serial.printf("n58 << %.*s\n", (int)len, line);

    auto is = [&](const char *s) { return len >= strlen(s) && strncmp(line, s, strlen(s)) == 0; };

    if (is("MQTT Sub ok")) {
        _modemReady = true;
        _mqtt = Mqtt::Subscribed;
        _problem[0] = '\0';
    } else if (is("MQTT connected")) {
        _modemReady = true;
        _mqtt = Mqtt::Connected;
        _problem[0] = '\0';
    } else if (is("MQTT not connected") || is("MQTT disconnect ok")) {
        _mqtt = Mqtt::NotConnected;
    } else if (is("DATA CALL CONNECTED")) {
        _dataCall = true;
    } else if (is("DATA CALL DISCONNECTED")) {
        _dataCall = false;
    } else if (is("N58 reboot starting")) {
        _modemReady = false;
        _mqtt = Mqtt::Unknown;
        _dataCall = false;
    } else if (is("PLEASE CONFIGURE THE MQTT CREDENTIALS")) {
        strlcpy(_problem, "the N58 has no MQTT credentials", sizeof(_problem));
    }
    Serial.printf("n58: %.*s\n", (int)len, line);
}

/* name is without the '$' signs. $mqtt_down$ is handled here; the rest goes to the frame handler. */
void N58Link::handleFrame(const char *name, size_t nameLen, const char *body, size_t bodyLen)
{
    if (_trace) Serial.printf("n58 << $%.*s$ %.*s\n", (int)nameLen, name, (int)bodyLen, body);
    if (nameLen == strlen("mqtt_down") && memcmp(name, "mqtt_down", nameLen) == 0) {
        handleDown(body, bodyLen);
        return;
    }
    if (nameLen == 5 && memcmp(name, "hello", 5) == 0) { peerHello(body, bodyLen, false); return; }
    if (nameLen == 9 && memcmp(name, "hello_ack", 9) == 0) { peerHello(body, bodyLen, true); return; }
    if (nameLen == 3 && memcmp(name, "sig", 3) == 0) {
        JsonDocument d;
        if (deserializeJson(d, body, bodyLen)) return;
        _csq = d["csq"] | 99;
        _csqMs = millis() | 1;                       /* never 0, that means "no report yet" */
        return;
    }
    if (nameLen == 4 && memcmp(name, "time", 4) == 0) {
        JsonDocument d;
        if (deserializeJson(d, body, bodyLen)) return;
        const uint32_t e = d["epoch"] | 0UL;
        if (e < 1704067200UL) return;                /* before 2024: not a real time */
        _epoch = e;
        _epochMs = millis();
        if (_trace) Serial.printf("n58: time %lu\n", (unsigned long)e);
        return;
    }
    if (nameLen == 7 && memcmp(name, "cfg_req", 7) == 0) {
        JsonDocument d;
        if (deserializeJson(d, body, bodyLen)) return;
        _peerSeen = true;
        _hsReady = false;                            /* it is (still) collecting its settings */
        for (JsonVariantConst v : d["need"].as<JsonArrayConst>()) {
            const char *part = v | "";
            if (!strcmp(part, "mqtt")) sendConfig();
        }
        return;
    }
    if (nameLen == 7 && memcmp(name, "cfg_ack", 7) == 0) {
        JsonDocument d;
        if (deserializeJson(d, body, bodyLen)) return;
        const char *part = d["part"] | "";
        if (d["ok"] | false) {
            Serial.printf("n58: %s settings accepted\n", part);
            _problem[0] = '\0';
        } else {
            Serial.printf("n58: %s settings REJECTED: %s\n", part, d["err"] | "?");
            snprintf(_problem, sizeof(_problem), "settings rejected: %s", d["err"] | "?");
        }
        return;
    }
    if (nameLen == 8 && memcmp(name, "hs_ready", 8) == 0) {
        _hsReady = true;
        _peerSeen = true;
        Serial.println("n58: handshake complete");
        queryStatus();
        return;
    }
    char copy[24];
    const size_t n = nameLen < sizeof(copy) - 1 ? nameLen : sizeof(copy) - 1;
    memcpy(copy, name, n);
    copy[n] = '\0';
    if (_frameHandler) {
        _frameHandler(copy, body, bodyLen, _frameCtx);
    } else {
        Serial.printf("n58: unhandled message $%s$ (%u bytes)\n", copy, (unsigned)bodyLen);
    }
}

/* body is {"topic":"<full topic>","payload":<json value or string>} */
void N58Link::handleDown(const char *body, size_t len)
{
    _downCount++;

    JsonDocument env;
    if (deserializeJson(env, body, len) || !env["topic"].is<const char *>()) {
        _badDown++;
        Serial.printf("n58: MQTT down, bad envelope (%u bytes): %.*s\n", (unsigned)len, (int)len, body);
        return;
    }

    const char *topic = env["topic"];
    String payload;
    JsonVariantConst p = env["payload"];
    if (p.is<const char *>()) payload = p.as<const char *>();      /* sender published plain text */
    else serializeJson(p, payload);                                /* object, array, number, ... */

    strlcpy(_lastTopic, topic, sizeof(_lastTopic));
    Serial.printf("n58: MQTT down  topic=%s  payload(%u)=%s\n", topic, (unsigned)payload.length(), payload.c_str());

    if (_downHandler) _downHandler(topic, payload.c_str(), payload.length(), _downCtx);
}

const char *N58Link::mqttName(Mqtt m)
{
    switch (m) {
        case Mqtt::NotConnected: return "not connected";
        case Mqtt::Connected:    return "connected";
        case Mqtt::Subscribed:   return "connected + subscribed";
        default:                 return "unknown";
    }
}

void N58Link::printStatus(Print &out, uint32_t nowMs) const
{
    out.printf("n58: modem %s, MQTT %s, data call %s, handshake %s\n", _modemReady ? "ready" : "not ready",
               mqttName(_mqtt), _dataCall ? "up" : "unknown/down",
               _hsReady ? "complete" : _peerSeen ? "in progress" : "waiting for the N58");
    if (_problem[0]) out.printf("     problem: %s\n", _problem);
    uint32_t e;
    if (utcNow(e)) out.printf("     UTC %lu (from NTP via the N58)\n", (unsigned long)e);
    else out.println("     UTC unknown (no $time$ yet)");
    out.printf("     rx %lu bytes, tx %lu bytes, %lu downlink messages (%lu bad), %lu dropped, last rx %s\n",
               (unsigned long)_rxTotal, (unsigned long)_txTotal, (unsigned long)_downCount, (unsigned long)_badDown,
               (unsigned long)_dropped,
               _lastRxMs ? (String((nowMs - _lastRxMs) / 1000) + " s ago").c_str() : "never");
}
