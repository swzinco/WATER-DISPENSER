#include "SetupPortal.h"

#include <WiFi.h>

static const uint32_t SCAN_EVERY_MS = 20000;

static String esc(const char *s)
{
    String o;
    for (; *s; s++) {
        switch (*s) {
            case '&': o += F("&amp;"); break;
            case '<': o += F("&lt;"); break;
            case '>': o += F("&gt;"); break;
            case '"': o += F("&quot;"); break;
            case '\'': o += F("&#39;"); break;
            default: o += *s;
        }
    }
    return o;
}

static const char PAGE_HEAD[] PROGMEM = R"HTML(<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Satvam machine setup</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f3f6f9;color:#1d2733}
header{background:#0b6fb8;color:#fff;padding:14px 18px}header h1{margin:0;font-size:20px}header p{margin:4px 0 0;font-size:13px;opacity:.85}
main{max-width:560px;margin:0 auto;padding:12px}
fieldset{background:#fff;border:1px solid #d9e1e8;border-radius:10px;margin:0 0 12px;padding:10px 14px 14px}
legend{font-weight:600;padding:0 6px}
label{display:block;font-size:13px;color:#4a5866;margin:10px 0 4px}
input,select{width:100%;box-sizing:border-box;padding:10px;border:1px solid #c4ced8;border-radius:8px;font-size:16px;background:#fff}
.row{display:flex;gap:10px}.row>div{flex:1}
.msg{padding:10px 12px;border-radius:8px;margin-bottom:12px}.ok{background:#e5f5ea;color:#17602e}.err{background:#fdecec;color:#a32020}
.hint{font-size:12px;color:#6b7885;margin-top:4px}
button{width:100%;padding:14px;font-size:17px;font-weight:600;border:0;border-radius:10px;background:#0b6fb8;color:#fff}
table{width:100%;font-size:13px;border-collapse:collapse}td{padding:3px 0}td:last-child{text-align:right;color:#4a5866}
</style></head><body>)HTML";

void SetupPortal::begin(Settings &s, Dispenser &disp, const char *fw)
{
    _s = &s;
    _disp = &disp;
    _fw = fw;
    snprintf(_apName, sizeof(_apName), "Satvam-%s-Setup", s.deviceId);

    WiFi.persistent(false);
    WiFi.mode(WIFI_AP_STA);                     /* STA side only for scanning networks */
    WiFi.softAP(_apName, s.apPass);
    delay(100);
    const IPAddress ip = WiFi.softAPIP();
    _dns.setErrorReplyCode(DNSReplyCode::NoError);
    _dns.start(53, "*", ip);                    /* every name -> us, so phones show the page by themselves */

    _web.on("/", HTTP_GET, [this]() { handleRoot(); });
    _web.on("/save", HTTP_POST, [this]() { handleSave(); });
    _web.onNotFound([this]() { redirect(); });
    _web.begin();

    WiFi.scanNetworks(true);
    _scanMs = millis();
    Serial.printf("setup: hotspot \"%s\" (password in the setup settings), page http://%s\n", _apName, ip.toString().c_str());
}

void SetupPortal::update()
{
    _dns.processNextRequest();
    _web.handleClient();
    const uint32_t now = millis();
    if (now - _scanMs >= SCAN_EVERY_MS && WiFi.scanComplete() != WIFI_SCAN_RUNNING) {
        WiFi.scanNetworks(true);
        _scanMs = now;
    }
}

void SetupPortal::redirect()
{
    _web.sendHeader("Location", String("http://") + WiFi.softAPIP().toString() + "/", true);
    _web.send(302, "text/plain", "");
}

void SetupPortal::handleRoot()
{
    sendPage("", false);
}

void SetupPortal::sendPage(const String &message, bool error)
{
    const Settings &s = *_s;
    const Dispenser::Settings &d = _disp->settings();
    String h;
    h.reserve(6000);
    h += FPSTR(PAGE_HEAD);
    h += F("<header><h1>Satvam water machine setup</h1><p>Machine ");
    h += esc(s.deviceId);
    h += F(" &middot; firmware ");
    h += esc(_fw);
    h += F("</p></header><main>");
    if (message.length()) {
        h += F("<div class=\"msg ");
        h += error ? F("err") : F("ok");
        h += F("\">");
        h += message;
        h += F("</div>");
    }
    h += F("<form method=\"post\" action=\"/save\">");

    /* WiFi: a plain drop-down (phones' setup-page browsers often ignore <datalist>), plus "Other" to type a name.
     * Same name from several access points: listed once, with the strongest signal. */
    h += F("<fieldset><legend>WiFi</legend><label>Network</label><select name=\"ssidsel\" id=\"ssidsel\" onchange=\"document.getElementById('other').style.display=this.value=='~other'?'block':'none'\">");
    const int n = WiFi.scanComplete();
    String names[20];
    int rssi[20];
    int count = 0;
    for (int i = 0; i < n; i++) {
        const String ssid = WiFi.SSID(i);
        if (!ssid.length()) continue;
        int k = 0;
        while (k < count && names[k] != ssid) k++;
        if (k < count) {
            if (WiFi.RSSI(i) > rssi[k]) rssi[k] = WiFi.RSSI(i);
        } else if (count < 20) {
            names[count] = ssid;
            rssi[count] = WiFi.RSSI(i);
            count++;
        }
    }
    bool savedListed = false;
    for (int k = 0; k < count; k++) {
        const bool sel = names[k] == s.wifiSsid;
        savedListed |= sel;
        h += F("<option value=\"");
        h += esc(names[k].c_str());
        h += '"';
        if (sel) h += F(" selected");
        h += '>';
        h += esc(names[k].c_str());
        h += rssi[k] >= -60 ? F(" (strong)") : rssi[k] >= -70 ? F(" (good)") : rssi[k] >= -80 ? F(" (fair)") : F(" (weak)");
        h += F("</option>");
    }
    if (s.wifiSsid[0] && !savedListed) {
        h += F("<option value=\"");
        h += esc(s.wifiSsid);
        h += F("\" selected>");
        h += esc(s.wifiSsid);
        h += F(" (saved, not in range)</option>");
    }
    if (!s.wifiSsid[0] && count == 0) h += F("<option value=\"\" selected>No networks found yet</option>");
    h += F("<option value=\"~other\">Other (type the name)...</option></select>");
    h += F("<div id=\"other\" style=\"display:none\"><label>Network name</label><input name=\"ssid\" maxlength=\"32\" autocomplete=\"off\"></div><div class=\"hint\">");
    h += n >= 0 ? String(count) + F(" networks found. Not listed? <a href=\"/\">Reload</a> in a few seconds, or choose Other. 2.4 GHz only.")
                : String(F("Searching for networks... <a href=\"/\">reload</a> in a few seconds."));
    h += F("</div><label>Password</label><input name=\"wpass\" type=\"password\" maxlength=\"64\" placeholder=\"");
    h += s.wifiPass[0] ? F("saved; leave empty to keep it") : F("none saved");
    h += F("\" autocomplete=\"new-password\"></fieldset>");

    /* Cloud */
    h += F("<fieldset><legend>Cloud</legend><label>Machine ID</label><input name=\"id\" maxlength=\"15\" required pattern=\"[A-Za-z0-9_\\-]{1,15}\" value=\"");
    h += esc(s.deviceId);
    h += F("\"><div class=\"row\"><div><label>Broker address</label><input name=\"host\" maxlength=\"63\" value=\"");
    h += esc(s.mqttHost);
    h += F("\"></div><div style=\"flex:.45\"><label>Port</label><input name=\"port\" type=\"number\" min=\"1\" max=\"65535\" value=\"");
    h += String(s.mqttPort);
    h += F("\"></div></div><label>Broker user</label><input name=\"user\" maxlength=\"31\" value=\"");
    h += esc(s.mqttUser);
    h += F("\"><label>Broker password</label><input name=\"mpass\" type=\"password\" maxlength=\"64\" placeholder=\"");
    h += s.mqttPass[0] ? F("saved; leave empty to keep it") : F("none saved");
    h += F("\" autocomplete=\"new-password\"><label>Connect through</label><select name=\"net\"><option value=\"wifi\"");
    if (s.useWifi) h += F(" selected");
    h += F(">WiFi</option><option value=\"n58\"");
    if (!s.useWifi) h += F(" selected");
    h += F(">4G (N58 module)</option></select></fieldset>");

    /* Dispenser */
    h += F("<fieldset><legend>Dispenser</legend><label>Measuring</label><select name=\"mode\"><option value=\"flow\"");
    if (d.mode == Dispenser::Mode::Flow) h += F(" selected");
    h += F(">Flow sensor</option><option value=\"timed\"");
    if (d.mode == Dispenser::Mode::Timed) h += F(" selected");
    h += F(">Timed</option></select><div class=\"row\"><div><label>Pulses per litre</label><input name=\"ppl\" type=\"number\" min=\"1\" max=\"60000\" value=\"");
    h += String(d.pulsesPerLitre);
    h += F("\"></div><div><label>ms per ml</label><input name=\"msml\" type=\"number\" min=\"1\" max=\"1000\" value=\"");
    h += String(d.msPerMl);
    h += F("\"></div></div><div class=\"hint\">ms per ml: the timed mode's rate, and the time limit in both modes (2 &times;)</div>");
    h += F("<label>Tank level switch</label><select name=\"level\"><option value=\"off\"");
    if (!d.levelSwitch) h += F(" selected");
    h += F(">Not fitted</option><option value=\"low\"");
    if (d.levelSwitch && !d.levelLowIsHigh) h += F(" selected");
    h += F(">Fitted: input LOW = tank low</option><option value=\"high\"");
    if (d.levelSwitch && d.levelLowIsHigh) h += F(" selected");
    h += F(">Fitted: input HIGH = tank low</option></select></fieldset>");

    /* Hotspot */
    h += F("<fieldset><legend>This setup hotspot</legend><label>New hotspot password</label><input name=\"appass\" type=\"password\" minlength=\"8\" maxlength=\"32\" placeholder=\"leave empty to keep the current one\" autocomplete=\"new-password\"></fieldset>");

    h += F("<button type=\"submit\">Save</button></form>");
    h += F("<p class=\"hint\">When you are done, press the machine's setup button once to switch to normal mode.</p></main></body></html>");
    _web.sendHeader("Cache-Control", "no-store");
    _web.send(error ? 400 : 200, "text/html; charset=utf-8", h);
}

void SetupPortal::handleSave()
{
    Settings s = *_s;
    Dispenser::Settings d = _disp->settings();
    String err;

    const String sel = _web.arg("ssidsel");
    const String ssid = (sel.length() && sel != "~other") ? sel : _web.arg("ssid");
    const String wpass = _web.arg("wpass"), id = _web.arg("id"), host = _web.arg("host");
    const String user = _web.arg("user"), mpass = _web.arg("mpass"), appass = _web.arg("appass");
    const long port = _web.arg("port").toInt(), ppl = _web.arg("ppl").toInt(), msml = _web.arg("msml").toInt();

    if (!ssid.length() || ssid.length() > 32) err += F("WiFi network: 1 to 32 characters.<br>");
    if (wpass.length() && (wpass.length() < 8 || wpass.length() > 64)) err += F("WiFi password: 8 to 64 characters.<br>");
    if (!Settings::validId(id.c_str())) err += F("Machine ID: 1 to 15 letters, digits, - or _.<br>");
    if (!host.length() || host.length() > 63) err += F("Broker address: 1 to 63 characters.<br>");
    if (port < 1 || port > 65535) err += F("Port: 1 to 65535.<br>");
    if (user.length() > 31) err += F("Broker user: at most 31 characters.<br>");
    if (mpass.length() > 64) err += F("Broker password: at most 64 characters.<br>");
    if (appass.length() && (appass.length() < 8 || appass.length() > 32)) err += F("Hotspot password: 8 to 32 characters.<br>");
    if (ppl < 1 || ppl > 60000) err += F("Pulses per litre: 1 to 60000.<br>");
    if (msml < 1 || msml > 1000) err += F("ms per ml: 1 to 1000.<br>");
    if (_web.arg("net") == "n58" && (host.indexOf('$') >= 0 || user.indexOf('$') >= 0 || mpass.indexOf('$') >= 0 || id.indexOf('$') >= 0))
        err += F("4G: the broker settings cannot contain a $ sign.<br>");
    if (err.length()) {
        sendPage(String(F("Not saved:<br>")) + err, true);
        return;
    }

    strlcpy(s.wifiSsid, ssid.c_str(), sizeof(s.wifiSsid));
    if (wpass.length()) strlcpy(s.wifiPass, wpass.c_str(), sizeof(s.wifiPass));
    strlcpy(s.deviceId, id.c_str(), sizeof(s.deviceId));
    strlcpy(s.mqttHost, host.c_str(), sizeof(s.mqttHost));
    s.mqttPort = (uint16_t)port;
    strlcpy(s.mqttUser, user.length() ? user.c_str() : id.c_str(), sizeof(s.mqttUser));
    if (mpass.length()) strlcpy(s.mqttPass, mpass.c_str(), sizeof(s.mqttPass));
    if (appass.length()) strlcpy(s.apPass, appass.c_str(), sizeof(s.apPass));
    s.useWifi = _web.arg("net") != "n58";

    d.mode = _web.arg("mode") == "timed" ? Dispenser::Mode::Timed : Dispenser::Mode::Flow;
    d.pulsesPerLitre = (uint16_t)ppl;
    d.msPerMl = (uint16_t)msml;
    const String level = _web.arg("level");
    d.levelSwitch = level == "low" || level == "high";
    d.levelLowIsHigh = level == "high";

    *_s = s;
    _s->save();
    _disp->setSettings(d);
    Serial.println("setup: settings saved (press the setup button for normal mode)");
    _s->printTo(Serial);
    sendPage(String(F("Saved. Press the machine's setup button once to switch to normal mode; it then connects to <b>")) +
                 esc(s.wifiSsid) + F("</b>."),
             false);
}
