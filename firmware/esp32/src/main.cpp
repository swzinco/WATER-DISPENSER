/*
 * Satvam water dispenser - ESP32 firmware.
 *
 * Network: the ESP32's own WiFi (demo) or 4G through the N58 (from the TrackBot gateway), chosen on the setup page.
 * DWIN display with the whole screen flow, dispensing, and the cloud's commands: dispense (App.h lists the
 * answers), config (dispenser settings) and ping. Retained status on wd/<id>/status.
 *
 * Setup mode: one press of the BOOT button (or console "setup") switches between normal mode and setup mode; nothing
 * else switches it. Setup mode = hotspot "Satvam-<id>-Setup" with a settings page at http://192.168.4.1
 * (SetupPortal.h), display on Out of service. Save stores the settings and stays in setup mode; press the button
 * again for normal mode. A machine with WiFi chosen but no network saved starts in setup mode.
 * Status LED: on = online, off = offline, blinking = setup mode.
 * Watchdog: if loop() stops running for 5 s the ESP32 restarts (and the pump output is off from the first line of
 * setup()). The restart reason goes into the status message as "boot".
 *
 * Console (USB, 115200), one command per line:
 *   net | cfg | setup | restart         link status | settings (no passwords) | enter/leave setup mode | restart
 *   freeze                              hang on purpose: the watchdog must restart the ESP32 within 5 s
 *   n58 | n58 q | n58 reboot            N58 link status | ask the MQTT state | restart the module   (4G only)
 *   n58 trace on|off | n58 raw <text>  show every line to/from the N58 | send text to it as typed (4G only)
 *   dwin | dwin trace on|off            display status | show every frame to/from the display
 *   page <n> | key <hex>                show a page directly | act as if a touch key was pressed (e.g. key 20)
 *   app | status                        screen flow state | publish the status now
 *   disp                                dispenser settings and last result
 *   disp mode flow|timed | disp ppl <n> | disp msml <n> | disp level off|low|high
 *   disp vlead <ms> | disp vlag <ms>    valve opens <ms> before the pump starts | closes <ms> after it stops
 *   pump on|off | valve on|off          by hand, for testing and priming (not while dispensing; off after 30 s)
 *                                       mode | flow-sensor pulses per litre | ms per ml | tank switch (level = "low")
 *   test <ml> | stop                    bench dispense without an order (nothing sent to the cloud) | stop the pump
 */
#include <Arduino.h>
#include <ArduinoJson.h>
#include <esp_system.h>

#include "App.h"
#include "board.h"
#include "Dispenser.h"
#include "Dwin.h"
#include "build_stamp.h"
#include "N58Link.h"
#include "SetupPortal.h"
#include "Settings.h"
#include "WifiLink.h"

#if !__has_include("device_config.h")
#warning "include/device_config.h is missing: first-boot defaults come from device_config.example.h"
#endif

#define FW_VERSION "0.1.0"
static const uint32_t STATUS_PERIOD_MS = 60000;

static Settings cfg;
static N58Link n58(N58_UART_NUM == 1 ? Serial1 : Serial2, N58_TX_PIN, N58_RX_PIN);
static WifiLink wifi;
static Net *net = &wifi;
static SetupPortal portal;
static bool setupMode = false;
static const char *bootReason = "?";
static Dwin dwin(DWIN_UART_NUM == 2 ? Serial2 : Serial1, DWIN_TX_PIN, DWIN_RX_PIN);
static Dispenser dispenser;
static App app(dwin, dispenser);

/* ------------------------------------------------- N58 settings (handshake) */

/* The N58 keeps no settings: it asks for them at every handshake. The result is the whole "$cfg_mqtt$<json>$" frame. */
static size_t buildN58Config(char *out, size_t cap, void *)
{
    const String prefix = String("wd/") + cfg.deviceId;
    JsonDocument d;
    d["enabled"] = true;
    d["host"] = cfg.mqttHost;
    d["port"] = cfg.mqttPort;
    d["tls"] = false;
    d["client_id"] = cfg.deviceId;
    d["username"] = cfg.mqttUser;
    d["password"] = cfg.mqttPass;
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

static const char *resetReasonName(esp_reset_reason_t r)
{
    switch (r) {
        case ESP_RST_POWERON:  return "power-on";
        case ESP_RST_EXT:      return "reset pin";
        case ESP_RST_SW:       return "restart";        /* setup button, console, or a deliberate restart */
        case ESP_RST_PANIC:    return "crash";
        case ESP_RST_INT_WDT:
        case ESP_RST_TASK_WDT:
        case ESP_RST_WDT:      return "watchdog";
        case ESP_RST_BROWNOUT: return "brown-out";      /* supply voltage dipped */
        case ESP_RST_DEEPSLEEP: return "deep sleep";
        default:               return "other";
    }
}

static void publishStatus()
{
    JsonDocument d;
    d["online"] = true;
    d["state"] = app.stateName();
    d["fw"] = FW_VERSION;
    int dbm;
    if (net->signalDbm(dbm, millis())) d["rssi"] = dbm;
    d["uptime"] = millis() / 1000;
    d["net"] = net->name();
    d["boot"] = bootReason;
    char buf[N58Link::MAX_PAYLOAD + 1];
    const size_t n = serializeJson(d, buf, sizeof(buf));
    if (net->publish("status", buf, n, true)) Serial.printf("status published: %s\n", buf);
}

/* {"type":"config", any of "mode":"flow"|"timed", "pulsesPerLitre", "msPerMl", "levelSwitch", "levelLowIsHigh",
 *  "valveLeadMs", "valveLagMs"} */
static void applyConfig(JsonDocument &d)
{
    Dispenser::Settings s = dispenser.settings();
    const char *mode = d["mode"] | "";
    if (!strcmp(mode, "flow")) s.mode = Dispenser::Mode::Flow;
    else if (!strcmp(mode, "timed")) s.mode = Dispenser::Mode::Timed;
    const long ppl = d["pulsesPerLitre"] | 0L;
    if (ppl > 0 && ppl <= 60000) s.pulsesPerLitre = (uint16_t)ppl;
    const long msml = d["msPerMl"] | 0L;
    if (msml > 0 && msml <= 1000) s.msPerMl = (uint16_t)msml;
    if (d["levelSwitch"].is<bool>()) s.levelSwitch = d["levelSwitch"];
    if (d["levelLowIsHigh"].is<bool>()) s.levelLowIsHigh = d["levelLowIsHigh"];
    const long lead = d["valveLeadMs"] | -1L;
    if (lead >= 0 && lead <= Dispenser::MAX_VALVE_DELAY_MS) s.valveLeadMs = (uint16_t)lead;
    const long lag = d["valveLagMs"] | -1L;
    if (lag >= 0 && lag <= Dispenser::MAX_VALVE_DELAY_MS) s.valveLagMs = (uint16_t)lag;
    if (dispenser.running()) {
        Serial.println("config: not while dispensing, ignored");
        return;
    }
    dispenser.setSettings(s);
    dispenser.printStatus(Serial);
}

/* wd/<id>/cmd */
static void onCommand(const char *topic, const char *payload, size_t len, void *)
{
    JsonDocument d;
    if (deserializeJson(d, payload, len)) {
        Serial.printf("cmd: not JSON on %s\n", topic);
        return;
    }
    const char *type = d["type"] | "";
    Serial.printf("cmd: %s\n", type);
    if (!strcmp(type, "dispense")) {
        app.dispenseCommand(d["orderId"] | "", d["ml"] | 0L, d["expiresAt"] | 0UL);
    } else if (!strcmp(type, "config")) {
        applyConfig(d);
    } else if (!strcmp(type, "ping")) {
        static const char pong[] = "{\"type\":\"pong\"}";
        net->publish("evt", pong, sizeof(pong) - 1);
    }
}

/* ------------------------------------------------- setup mode, button, LED */

static void enterOrLeaveSetup()
{
    if (dispenser.running()) {
        Serial.println("setup: not while dispensing");
        return;
    }
    Settings::requestSetup(!setupMode);
    Serial.printf("setup: restarting in %s mode\n", setupMode ? "normal" : "setup");
    Serial.flush();
    delay(100);
    ESP.restart();
}

/* One press = switch mode. Debounced; acts on release, so GPIO0 is high again at the restart (held low it would
 * start the ROM loader instead of the firmware). */
static void pollButton(uint32_t now)
{
    static bool stableDown = false;
    static bool lastRaw = false;
    static uint32_t changedMs = 0;
    const bool raw = digitalRead(SETUP_BUTTON_PIN) == LOW;
    if (raw != lastRaw) {
        lastRaw = raw;
        changedMs = now;
        return;
    }
    if (raw == stableDown || now - changedMs < SETUP_DEBOUNCE_MS) return;
    stableDown = raw;
    if (stableDown) Serial.printf("setup: button pressed, release to switch to %s mode\n", setupMode ? "normal" : "setup");
    else enterOrLeaveSetup();
}

static void updateLed(uint32_t now)
{
    bool on;
    if (digitalRead(SETUP_BUTTON_PIN) == LOW && now % 200 < 100) on = true;  /* quick flicker while the button is down */
    else if (setupMode) on = (now / 500) % 2;
    else on = app.networkOk(now);
    digitalWrite(STATUS_LED_PIN, on ? HIGH : LOW);
}

/* ---------------------------------------------------------------- console */

static void handleCommand(String line)
{
    line.trim();
    if (line.length() == 0) return;
    if (line == "net") {
        Serial.printf("network: %s%s\n", setupMode ? "none (setup mode), configured " : "", net->name());
        if (!setupMode) net->printStatus(Serial, millis());
    } else if (line == "cfg") {
        cfg.printTo(Serial);
    } else if (line == "setup") {
        enterOrLeaveSetup();
    } else if (line == "restart") {
        ESP.restart();
    } else if (line == "freeze") {
        Serial.println("freeze: hanging loop() on purpose; the watchdog should restart the ESP32 within 5 s");
        Serial.flush();
        for (;;) {}                  /* watchdog test */
    } else if (line.startsWith("n58") && cfg.useWifi) {
        Serial.println("n58: not in use (network is WiFi; choose 4G on the setup page)");
    } else if (line == "n58") {
        n58.printStatus(Serial, millis());
    } else if (line == "n58 q") {
        n58.queryStatus();
    } else if (line == "n58 reboot") {
        n58.rebootModule();
    } else if (line == "n58 trace on" || line == "n58 trace off") {
        n58.setTrace(line == "n58 trace on");
    } else if (line.startsWith("n58 raw ")) {
        n58.send(line.substring(8).c_str());     /* send exactly what was typed, e.g. $query_mqtt_status$ */
    } else if (line == "dwin") {
        dwin.printStatus(Serial, millis());
    } else if (line == "dwin trace on" || line == "dwin trace off") {
        dwin.setTrace(line == "dwin trace on");
    } else if (line.startsWith("page ")) {
        dwin.setPage((uint8_t)line.substring(5).toInt());
    } else if (line.startsWith("key ")) {
        app.onKey((uint16_t)strtoul(line.substring(4).c_str(), nullptr, 16));
    } else if (line == "app") {
        app.printStatus(Serial, millis());
    } else if (line == "status") {
        publishStatus();
    } else if (line == "disp") {
        dispenser.printStatus(Serial);
    } else if (line.startsWith("disp ")) {
        Dispenser::Settings s = dispenser.settings();
        const String arg = line.substring(5);
        if (arg == "mode flow") s.mode = Dispenser::Mode::Flow;
        else if (arg == "mode timed") s.mode = Dispenser::Mode::Timed;
        else if (arg.startsWith("ppl ")) s.pulsesPerLitre = (uint16_t)arg.substring(4).toInt();
        else if (arg.startsWith("msml ")) s.msPerMl = (uint16_t)arg.substring(5).toInt();
        else if (arg == "level off") s.levelSwitch = false;
        else if (arg == "level low") { s.levelSwitch = true; s.levelLowIsHigh = false; }
        else if (arg == "level high") { s.levelSwitch = true; s.levelLowIsHigh = true; }
        else if (arg.startsWith("vlead ")) s.valveLeadMs = (uint16_t)arg.substring(6).toInt();
        else if (arg.startsWith("vlag ")) s.valveLagMs = (uint16_t)arg.substring(5).toInt();
        else { Serial.println("disp mode flow|timed | disp ppl <n> | disp msml <n> | disp level off|low|high | disp vlead <ms> | disp vlag <ms>"); return; }
        if (dispenser.running()) { Serial.println("not while dispensing"); return; }
        dispenser.setSettings(s);
        dispenser.printStatus(Serial);
    } else if (line.startsWith("test ")) {
        if (!app.localDispense((uint16_t)line.substring(5).toInt())) Serial.println("test: cannot start (busy, 0 ml or tank low)");
    } else if (line == "stop") {
        app.abortDispense();
    } else if (line == "pump on" || line == "pump off" || line == "valve on" || line == "valve off") {
        const bool on = line.endsWith(" on");
        const bool pump = line.startsWith("pump") ? on : dispenser.pumpIsOn();
        const bool valve = line.startsWith("valve") ? on : dispenser.valveIsOpen();
        if (!dispenser.manual(pump, valve)) { Serial.println("not while dispensing"); return; }
        if (pump && !valve) Serial.println("note: pump on with the valve closed pushes against it; open the valve too");
        dispenser.printStatus(Serial);
    } else {
        Serial.println("commands: net | cfg | setup | restart | n58 | n58 q | n58 reboot | n58 trace on|off | n58 raw <text>");
        Serial.println("          dwin | dwin trace on|off");
        Serial.println("          page <n> | key <hex> | app | status");
        Serial.println("          disp | disp mode flow|timed | disp ppl <n> | disp msml <n> | disp level off|low|high");
        Serial.println("          disp vlead <ms> | disp vlag <ms> | pump on|off | valve on|off | test <ml> | stop");
    }
}

/* ------------------------------------------------------------ setup/loop */

void setup()
{
    Dispenser::outputOffEarly();     /* pump and valve OFF before anything else */
    pinMode(STATUS_LED_PIN, OUTPUT);
    pinMode(SETUP_BUTTON_PIN, INPUT_PULLUP);
    Serial.begin(115200);
    delay(200);

    cfg.load();
    bootReason = resetReasonName(esp_reset_reason());
    Serial.printf("\nSatvam water dispenser ESP32 %s (built %s), machine %s, started after: %s\n", FW_VERSION, BUILD_STAMP,
                  cfg.deviceId, bootReason);
    cfg.printTo(Serial);
    setupMode = Settings::setupRequested() || (cfg.useWifi && !cfg.wifiSsid[0]);

    dispenser.begin();
    dispenser.printStatus(Serial);

    net = cfg.useWifi ? static_cast<Net *>(&wifi) : static_cast<Net *>(&n58);
    dwin.onKey(App::keyThunk, &app);
    dwin.begin();
    app.begin(*net);

    if (setupMode) {
        if (!Settings::setupRequested()) Serial.println("setup: no WiFi network saved yet");
        app.holdOutOfService(true);
        portal.begin(cfg, dispenser, FW_VERSION);
        enableLoopWDT();
        return;
    }
    net->onDown(onCommand, nullptr);
    if (cfg.useWifi) {
        wifi.begin(cfg);
    } else {
        n58.onConfigRequest(buildN58Config, nullptr);
        n58.setFirmware(FW_VERSION);
        n58.begin();             /* starts the handshake: hello every second until the N58 answers */
        n58.queryStatus();       /* the N58 may have booted before us */
    }
    enableLoopWDT();             /* from here loop() must come round at least every 5 s */
}

void loop()
{
    static String line;
    static bool wasConnected = false;
    static uint32_t lastStatusMs = 0;

    const uint32_t now = millis();
    if (setupMode) portal.update();
    else net->update();
    dwin.update();
    app.update();
    pollButton(now);
    updateLed(now);

    /* Retained status: at once after MQTT (re)connects (it overwrites the last will's "offline"), on every state
     * change, then every 60 s. */
    static const char *lastState = "";
    const bool connected = !setupMode && net->online(now);
    const bool stateChanged = strcmp(lastState, app.stateName()) != 0;
    lastState = app.stateName();
    if (connected && (!wasConnected || stateChanged || millis() - lastStatusMs >= STATUS_PERIOD_MS)) {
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
