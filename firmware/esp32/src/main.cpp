/*
 * Satvam water dispenser - ESP32 firmware.
 *
 * Stage 1: the N58 link only (from the TrackBot gateway). The ESP32 sends the MQTT settings to the N58 at
 * every handshake, publishes its retained status, answers cloud pings and prints every command it receives.
 * DWIN display, dispenser and the order state machine come next (ARCHITECTURE.md section 10).
 *
 * Console (USB, 115200), one command per line:
 *   n58 | n58 q | n58 reboot            N58 link status | ask the MQTT state | restart the module
 *   n58 trace on|off | n58 raw <text>  show every line to/from the N58 | send text to it as typed
 *   status                              publish the status now
 */
#include <Arduino.h>
#include <ArduinoJson.h>

#include "board.h"
#include "build_stamp.h"
#include "N58Link.h"

#if __has_include("device_config.h")
#include "device_config.h"
#else
#warning "include/device_config.h is missing: building with the placeholders of device_config.example.h"
#include "device_config.example.h"
#endif

#define FW_VERSION "0.1.0"
static const uint32_t STATUS_PERIOD_MS = 60000;

static N58Link n58(N58_UART_NUM == 1 ? Serial1 : Serial2, N58_TX_PIN, N58_RX_PIN);

/* ------------------------------------------------- N58 settings (handshake) */

/* The N58 keeps no settings: it asks for them at every handshake. The result is the whole "$cfg_mqtt$<json>$" frame. */
static size_t buildN58Config(char *out, size_t cap, void *)
{
    const String prefix = String("wd/") + DEVICE_ID;
    JsonDocument d;
    d["enabled"] = true;
    d["host"] = MQTT_HOST;
    d["port"] = MQTT_PORT;
    d["tls"] = MQTT_TLS;
    d["client_id"] = DEVICE_ID;
    d["username"] = MQTT_USERNAME;
    d["password"] = MQTT_PASSWORD;
    d["qos"] = 1;
    d["keepalive_s"] = 60;
    d["subscribe"].to<JsonArray>().add(prefix + "/cmd");
    d["publish_prefix"] = prefix;
    d["will_topic"] = prefix + "/status";            /* the broker sets "offline" when the link drops */
    d["will_payload"] = "{\"online\":false}";
    d["will_retain"] = true;

    const int head = snprintf(out, cap, "$cfg_mqtt$");
    if (head <= 0 || (size_t)head >= cap) return 0;
    const size_t body = serializeJson(d, out + head, cap - head - 2);
    if (body == 0 || head + body + 2 > cap) return 0;
    /* The N58 cuts frames at '$' (it does unescape \" inside strings, so quotes are fine). */
    if (memchr(out + head, '$', body)) {
        Serial.println("n58: the MQTT settings contain a '$' and cannot be sent");
        return 0;
    }
    out[head + body] = '$';
    out[head + body + 1] = '\0';
    return head + body + 1;
}

/* ------------------------------------------------- status and commands */

static void publishStatus()
{
    JsonDocument d;
    d["online"] = true;
    d["state"] = "IDLE";                             /* the order state machine fills this in later */
    d["fw"] = FW_VERSION;
    int dbm;
    if (n58.signalDbm(dbm, millis())) d["rssi"] = dbm;
    d["uptime"] = millis() / 1000;
    char buf[N58Link::MAX_PAYLOAD + 1];
    const size_t n = serializeJson(d, buf, sizeof(buf));
    if (n58.publish("status", buf, n, true)) Serial.printf("status published: %s\n", buf);
}

/* wd/<id>/cmd. Only "ping" is answered so far; dispense and config come with the order state machine. */
static void onCommand(const char *topic, const char *payload, size_t len, void *)
{
    JsonDocument d;
    if (deserializeJson(d, payload, len)) {
        Serial.printf("cmd: not JSON on %s\n", topic);
        return;
    }
    const char *type = d["type"] | "";
    Serial.printf("cmd: %s\n", type);
    if (!strcmp(type, "ping")) {
        static const char pong[] = "{\"type\":\"pong\"}";
        n58.publish("evt", pong, sizeof(pong) - 1);
    }
}

/* ---------------------------------------------------------------- console */

static void handleCommand(String line)
{
    line.trim();
    if (line.length() == 0) return;
    if (line == "n58") {
        n58.printStatus(Serial, millis());
    } else if (line == "n58 q") {
        n58.queryStatus();
    } else if (line == "n58 reboot") {
        n58.rebootModule();
    } else if (line == "n58 trace on" || line == "n58 trace off") {
        n58.setTrace(line == "n58 trace on");
    } else if (line.startsWith("n58 raw ")) {
        n58.send(line.substring(8).c_str());     /* send exactly what was typed, e.g. $query_mqtt_status$ */
    } else if (line == "status") {
        publishStatus();
    } else {
        Serial.println("commands: n58 | n58 q | n58 reboot | n58 trace on|off | n58 raw <text> | status");
    }
}

/* ------------------------------------------------------------ setup/loop */

void setup()
{
    Serial.begin(115200);
    delay(200);
    Serial.printf("\nSatvam water dispenser ESP32 %s (built %s), machine %s\n", FW_VERSION, BUILD_STAMP, DEVICE_ID);

    n58.onDown(onCommand, nullptr);
    n58.onConfigRequest(buildN58Config, nullptr);
    n58.setFirmware(FW_VERSION);
    n58.begin();             /* starts the handshake: hello every second until the N58 answers */
    n58.queryStatus();       /* the N58 may have booted before us */
}

void loop()
{
    static String line;
    static bool wasConnected = false;
    static uint32_t lastStatusMs = 0;

    n58.update();

    /* Retained status: at once after MQTT (re)connects (it overwrites the last will's "offline"), then every 60 s. */
    const bool connected = n58.ready() && n58.mqttConnected();
    if (connected && (!wasConnected || millis() - lastStatusMs >= STATUS_PERIOD_MS)) {
        publishStatus();
        lastStatusMs = millis();
    }
    wasConnected = connected;

    while (Serial.available()) {
        const char c = (char)Serial.read();
        if (c == '\n' || c == '\r') {
            handleCommand(line);
            line = "";
        } else if (line.length() < 200) {
            line += c;
        }
    }
}
