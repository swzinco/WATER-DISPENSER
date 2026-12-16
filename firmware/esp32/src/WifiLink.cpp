#include "WifiLink.h"

#include <WiFi.h>
#include <time.h>

static const char WILL_PAYLOAD[] = "{\"online\":false}";
static const uint32_t WIFI_RETRY_MS = 60000;     /* still no WiFi after this: start the connection over */
static const time_t VALID_EPOCH = 1704067200;   /* 2024-01-01: anything earlier is "clock not set" */

void WifiLink::begin(const Settings &s)
{
    snprintf(_prefix, sizeof(_prefix), "wd/%s", s.deviceId);
    snprintf(_uri, sizeof(_uri), "mqtt://%s:%u", s.mqttHost, s.mqttPort);
    strlcpy(_clientId, s.deviceId, sizeof(_clientId));
    strlcpy(_user, s.mqttUser, sizeof(_user));
    strlcpy(_pass, s.mqttPass, sizeof(_pass));
    snprintf(_willTopic, sizeof(_willTopic), "%s/status", _prefix);
    snprintf(_cmdTopic, sizeof(_cmdTopic), "%s/cmd", _prefix);

    WiFi.persistent(false);                      /* our own Settings keep the network, not the WiFi driver */
    WiFi.mode(WIFI_STA);
    WiFi.setHostname(s.deviceId);
    WiFi.setAutoReconnect(true);
    WiFi.begin(s.wifiSsid, s.wifiPass);
    Serial.printf("wifi: connecting to \"%s\"\n", s.wifiSsid);

    configTime(0, 0, "pool.ntp.org", "time.google.com", "in.pool.ntp.org");

    if (!s.mqttHost[0]) {
        Serial.println("mqtt: no broker set (setup page), not connecting");
        return;
    }
    _rx = xQueueCreate(4, sizeof(Msg));

    esp_mqtt_client_config_t c = {};
    c.broker.address.uri = _uri;
    c.credentials.client_id = _clientId;
    c.credentials.username = _user;
    c.credentials.authentication.password = _pass;
    c.session.keepalive = 60;
    c.session.last_will.topic = _willTopic;
    c.session.last_will.msg = WILL_PAYLOAD;
    c.session.last_will.msg_len = sizeof(WILL_PAYLOAD) - 1;
    c.session.last_will.qos = 1;
    c.session.last_will.retain = 1;
    c.network.reconnect_timeout_ms = 5000;
    c.network.timeout_ms = 10000;
    c.buffer.size = 1024;
    _client = esp_mqtt_client_init(&c);
    if (!_client) {
        Serial.println("mqtt: client init failed");
        return;
    }
    esp_mqtt_client_register_event(_client, MQTT_EVENT_ANY, onEvent, this);
    _started = esp_mqtt_client_start(_client) == ESP_OK;
    Serial.printf("mqtt: %s %s as %s\n", _started ? "broker" : "could not start for", _uri, _user);
}

/* MQTT task */
void WifiLink::onEvent(void *arg, esp_event_base_t, int32_t id, void *data)
{
    WifiLink *self = static_cast<WifiLink *>(arg);
    esp_mqtt_event_handle_t e = static_cast<esp_mqtt_event_handle_t>(data);
    switch ((esp_mqtt_event_id_t)id) {
        case MQTT_EVENT_CONNECTED:
            self->_connects = self->_connects + 1;
            esp_mqtt_client_subscribe_single(self->_client, self->_cmdTopic, 1);
            self->_mqttUp = true;
            break;
        case MQTT_EVENT_DISCONNECTED:
            self->_mqttUp = false;
            break;
        case MQTT_EVENT_DATA: {
            /* Commands are small: a message split over several events (longer than the buffer) is dropped. */
            if (e->current_data_offset != 0 || e->data_len != e->total_data_len || e->topic_len <= 0 ||
                (size_t)e->topic_len > MAX_TOPIC || (size_t)e->data_len > MAX_PAYLOAD) {
                self->_dropped = self->_dropped + 1;
                break;
            }
            Msg &m = self->_cbMsg;
            memcpy(m.topic, e->topic, e->topic_len);
            m.topic[e->topic_len] = '\0';
            memcpy(m.payload, e->data, e->data_len);
            m.payload[e->data_len] = '\0';
            m.len = (uint16_t)e->data_len;
            if (xQueueSend(self->_rx, &m, 0) != pdTRUE) self->_dropped = self->_dropped + 1;
            break;
        }
        default:
            break;
    }
}

void WifiLink::update()
{
    const uint32_t now = millis();
    if (WiFi.status() == WL_CONNECTED) {
        _wifiLostMs = 0;
    } else if (_wifiLostMs == 0) {
        _wifiLostMs = now | 1;
    } else if (now - _wifiLostMs >= WIFI_RETRY_MS) {
        Serial.println("wifi: still not connected, starting over");
        WiFi.disconnect();
        WiFi.begin();                            /* the network given in begin() */
        _wifiLostMs = now | 1;
    }

    while (_rx && xQueueReceive(_rx, &_msg, 0) == pdTRUE) {
        _received++;
        if (_handler) _handler(_msg.topic, _msg.payload, _msg.len, _ctx);
    }
}

bool WifiLink::online(uint32_t) const
{
    return _mqttUp && WiFi.status() == WL_CONNECTED;
}

bool WifiLink::publish(const char *topicSuffix, const char *payloadJson, size_t payloadLen, bool retain)
{
    if (!_client || !_mqttUp || payloadLen > MAX_PAYLOAD) return false;
    char topic[MAX_TOPIC + 1];
    const int n = snprintf(topic, sizeof(topic), "%s/%s", _prefix, topicSuffix);
    if (n <= 0 || (size_t)n >= sizeof(topic)) return false;
    /* store = true: kept in the outbox and sent again after a reconnect until the broker confirms (QoS 1) */
    if (esp_mqtt_client_enqueue(_client, topic, payloadJson, (int)payloadLen, 1, retain ? 1 : 0, true) < 0) return false;
    _published++;
    return true;
}

bool WifiLink::signalDbm(int &dbm, uint32_t) const
{
    if (WiFi.status() != WL_CONNECTED) return false;
    dbm = WiFi.RSSI();
    return dbm != 0;
}

uint8_t WifiLink::signalBars(uint32_t nowMs) const
{
    int dbm;
    if (!online(nowMs) || !signalDbm(dbm, nowMs)) return 0;
    if (dbm >= -60) return 4;
    if (dbm >= -70) return 3;
    if (dbm >= -80) return 2;
    return 1;
}

bool WifiLink::utcNow(uint32_t &epoch) const
{
    const time_t t = time(nullptr);
    if (t < VALID_EPOCH) return false;
    epoch = (uint32_t)t;
    return true;
}

void WifiLink::printStatus(Print &out, uint32_t nowMs) const
{
    const bool up = WiFi.status() == WL_CONNECTED;
    out.printf("wifi: %s", up ? "connected" : "NOT connected");
    if (up) out.printf(" to \"%s\", %d dBm, IP %s", WiFi.SSID().c_str(), WiFi.RSSI(), WiFi.localIP().toString().c_str());
    out.println();
    out.printf("mqtt: %s %s, connects %lu, received %lu, published %lu, dropped %lu\n", _mqttUp ? "connected to" : "NOT connected to",
               _uri, (unsigned long)_connects, (unsigned long)_received, (unsigned long)_published, (unsigned long)_dropped);
    uint32_t t;
    if (utcNow(t)) out.printf("time: %lu (UTC s)\n", (unsigned long)t);
    else out.println("time: not set yet (NTP)");
    (void)nowMs;
}
