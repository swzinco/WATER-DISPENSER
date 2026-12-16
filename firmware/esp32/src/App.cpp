#include "App.h"

#include <ArduinoJson.h>
#include <Preferences.h>

#include "dwin_layout.h"

static const char *const STATE_NAMES[] = {"STARTING", "WELCOME", "CHOOSE", "QR", "DISPENSING", "THANK_YOU", "OUT_OF_SERVICE"};

/* The cloud's T_max per volume (cloud/src/catalog.ts maxDispenseMs). */
static uint32_t cloudMaxMs(uint16_t ml)
{
    return ml <= 250 ? 60000 : ml <= 500 ? 90000 : 150000;
}

void App::begin(Net &net)
{
    _net = &net;
    loadOrders();
    enter(State::Starting);
}

void App::holdOutOfService(bool on)
{
    _hold = on;
    if (on && _state != State::OutOfService && _state != State::Dispensing) enter(State::OutOfService);
}

bool App::networkOk(uint32_t nowMs) const
{
    return _net && !_hold && _net->online(nowMs);
}

const char *App::stateName() const
{
    switch (_state) {
        case State::Starting:     return "STARTING";
        case State::Qr:           return "BUSY";      /* a customer is paying */
        case State::Dispensing:   return "DISPENSING";
        case State::OutOfService: return "OUT_OF_SERVICE";
        default:                  return "IDLE";
    }
}

void App::showPage()
{
    switch (_state) {
        case State::Starting:     _dwin.setPage(PAGE_STARTING); break;
        case State::Welcome:      _dwin.setPage(PAGE_WELCOME); break;
        case State::Choose:       _dwin.setPage(PAGE_CHOOSE); break;
        case State::ThankYou:     _dwin.setPage(PAGE_THANK_YOU); break;
        case State::OutOfService: _dwin.setPage(PAGE_OUT_OF_SERVICE); break;
        case State::Qr:
            /* values are written before the page switch, so the page never shows an old one */
            _dwin.writeVp(VP_COUNTDOWN, QR_SECONDS);
            _countdownShown = QR_SECONDS;
            _dwin.setPage(_qrMl == 250 ? PAGE_QR_250 : _qrMl == 500 ? PAGE_QR_500 : PAGE_QR_1000);
            break;
        case State::Dispensing:
            _progressShown = _disp.percent();
            _dwin.writeVp(VP_PROGRESS, (uint16_t)_progressShown);
            _dwin.setPage(PAGE_DISPENSING);
            break;
    }
}

void App::enter(State s, uint16_t ml)
{
    _state = s;
    _qrMl = (s == State::Qr) ? ml : 0;
    _enteredMs = millis();
    _lastTouchMs = _enteredMs;
    Serial.printf("app: %s%s\n", STATE_NAMES[(int)s], s == State::Qr ? (ml == 250 ? " 250 ml" : ml == 500 ? " 500 ml" : " 1000 ml") : "");
    showPage();
}

void App::onKey(uint16_t code)
{
    _lastTouchMs = millis();
    switch (_state) {
        case State::Welcome:
            if (code == KEY_START) enter(State::Choose);
            break;
        case State::Choose:
            if (code == KEY_ML250) enter(State::Qr, 250);
            else if (code == KEY_ML500) enter(State::Qr, 500);
            else if (code == KEY_ML1000) enter(State::Qr, 1000);
            else if (code == KEY_BACK) enter(State::Welcome);
            break;
        case State::Qr:
            if (code == KEY_BACK) enter(State::Choose);
            break;
        default:
            break;                                        /* the other pages have no buttons */
    }
}

/* ------------------------------------------------------------------ orders */

void App::dispenseCommand(const char *orderId, long ml, uint32_t expiresAt)
{
    const size_t idLen = orderId ? strlen(orderId) : 0;
    if (idLen == 0 || idLen > ORDER_ID_MAX || memchr(orderId, '$', idLen)) {
        Serial.println("order: dispense command without a usable orderId, ignored");
        return;                                           /* nothing to answer it with */
    }
    Serial.printf("order %s: dispense %ld ml, expires %lu\n", orderId, ml, (unsigned long)expiresAt);

    if (ml != 250 && ml != 500 && ml != 1000) {
        Serial.println("order: not a size we sell");
        return sendFailed(orderId, "BAD_COMMAND", 0);
    }
    if (isRecent(orderId)) {
        Serial.println("order: already handled");
        return sendFailed(orderId, "DUPLICATE", 0);
    }
    uint32_t now;
    if (_net->utcNow(now)) {
        if (now > expiresAt) {
            Serial.printf("order: expired %lu s ago\n", (unsigned long)(now - expiresAt));
            return sendFailed(orderId, "EXPIRED", 0);
        }
    } else {
        Serial.println("order: no network time yet, cannot check expiry; accepting");
    }
    if (_disp.running()) {
        Serial.println("order: busy with another one");
        return sendFailed(orderId, "BUSY", 0);
    }
    if (!_disp.waterOk()) {
        Serial.println("order: tank low");
        return sendFailed(orderId, "LOW_WATER", 0);
    }

    /* Accepted: remember it before the water runs, so a repeat is never dispensed twice. */
    remember(orderId);
    saveActive(orderId);
    sendAck(orderId);
    if (!_disp.start((uint16_t)ml, cloudMaxMs((uint16_t)ml) - RESULT_MARGIN_MS)) {
        Serial.printf("order: dispenser would not start (%s)\n", Dispenser::resultName(_disp.result()));
        saveActive("");
        return sendFailed(orderId, _disp.result() == Dispenser::Result::LowWater ? "LOW_WATER" : "HW_FAULT", 0);
    }
    strlcpy(_orderId, orderId, sizeof(_orderId));
    _orderMl = (uint16_t)ml;
    enter(State::Dispensing);
}

bool App::localDispense(uint16_t ml)
{
    if (_disp.running() || ml == 0) return false;
    if (!_disp.start(ml)) return false;
    _orderId[0] = '\0';
    _orderMl = ml;
    Serial.printf("test: dispensing %u ml (no order, nothing sent to the cloud)\n", ml);
    enter(State::Dispensing);
    return true;
}

void App::abortDispense()
{
    _disp.abort();
}

void App::finishDispense()
{
    const Dispenser::Result r = _disp.result();
    const uint16_t ml = _disp.dispensedMl();
    const uint32_t ms = _disp.durationMs();
    Serial.printf("%s %s: %s, %u of %u ml, %lu pulses, %lu ms\n", _orderId[0] ? "order" : "test",
                  _orderId[0] ? _orderId : "", Dispenser::resultName(r), ml, _orderMl,
                  (unsigned long)_disp.pulses(), (unsigned long)ms);
    if (_orderId[0]) {
        if (r == Dispenser::Result::Done) sendDone(_orderId, ml, ms);
        else sendFailed(_orderId, Dispenser::failReason(r), ml);
        saveActive("");
    }
    _orderId[0] = '\0';
    if (r == Dispenser::Result::Done) {
        _dwin.writeVp(VP_PROGRESS, 100);
        enter(State::ThankYou);
    } else {
        enter(State::Welcome);                            /* the cloud refunds; Welcome goes on to Out of service if needed */
    }
}

/* -------------------------------------------------- recent orders in NVS */

void App::loadOrders()
{
    Preferences p;
    if (!p.begin("orders", false)) return;
    if (p.getBytesLength("ids") == sizeof(_recent)) p.getBytes("ids", _recent, sizeof(_recent));
    for (auto &id : _recent) id[ORDER_ID_MAX] = '\0';
    _recentNext = p.getUChar("next", 0) % RECENT_ORDERS;
    char active[ORDER_ID_MAX + 1] = "";
    p.getString("active", active, sizeof(active));
    p.end();
    if (active[0]) {
        /* The machine restarted in the middle of this order. How much ran out is unknown: report it failed so the
         * cloud refunds (if the cloud already timed it out, it ignores this). */
        Serial.printf("order %s: cut off by a restart, reporting it failed\n", active);
        sendFailed(active, "HW_FAULT", 0);
        saveActive("");
    }
}

bool App::isRecent(const char *orderId) const
{
    if (_orderId[0] && !strcmp(_orderId, orderId)) return true;
    for (const auto &id : _recent) {
        if (id[0] && !strcmp(id, orderId)) return true;
    }
    return false;
}

void App::remember(const char *orderId)
{
    strlcpy(_recent[_recentNext], orderId, ORDER_ID_MAX + 1);
    _recentNext = (_recentNext + 1) % RECENT_ORDERS;
    Preferences p;
    if (!p.begin("orders", false)) return;
    p.putBytes("ids", _recent, sizeof(_recent));
    p.putUChar("next", _recentNext);
    p.end();
}

void App::saveActive(const char *orderId)
{
    Preferences p;
    if (!p.begin("orders", false)) return;
    p.putString("active", orderId);
    p.end();
}

/* ------------------------------------------------------- events to cloud */

void App::sendAck(const char *orderId)
{
    JsonDocument d;
    d["type"] = "ack";
    d["orderId"] = orderId;
    char buf[EVT_LEN];
    queueEvent(buf, serializeJson(d, buf, sizeof(buf)));
}

void App::sendDone(const char *orderId, uint16_t ml, uint32_t durationMs)
{
    JsonDocument d;
    d["type"] = "done";
    d["orderId"] = orderId;
    d["ml"] = ml;
    d["durationMs"] = durationMs;
    char buf[EVT_LEN];
    queueEvent(buf, serializeJson(d, buf, sizeof(buf)));
}

void App::sendFailed(const char *orderId, const char *reason, uint16_t ml)
{
    JsonDocument d;
    d["type"] = "failed";
    d["orderId"] = orderId;
    d["reason"] = reason;
    d["ml"] = ml;
    char buf[EVT_LEN];
    queueEvent(buf, serializeJson(d, buf, sizeof(buf)));
}

void App::queueEvent(const char *json, size_t len)
{
    if (len == 0 || len >= EVT_LEN) return;
    if (_evtCount == EVT_SLOTS) {                         /* full: the oldest goes (the cloud times it out) */
        Serial.printf("evt: queue full, dropping %s\n", _evt[_evtHead]);
        _evtHead = (_evtHead + 1) % EVT_SLOTS;
        _evtCount--;
    }
    const uint8_t slot = (_evtHead + _evtCount) % EVT_SLOTS;
    memcpy(_evt[slot], json, len);
    _evt[slot][len] = '\0';
    _evtCount++;
    _evtTriedMs = 0;                                      /* try at once */
}

/* Sent from update(), never from inside the N58 callback. The N58 itself queues while MQTT is down; this queue
 * covers the time the N58 link is not up at all. */
void App::flushEvents(uint32_t nowMs)
{
    if (_evtCount == 0 || !_net || !_net->ready()) return;
    if (_evtTriedMs != 0 && nowMs - _evtTriedMs < 1000) return;
    while (_evtCount) {
        const char *e = _evt[_evtHead];
        if (!_net->publish("evt", e, strlen(e))) {
            _evtTriedMs = nowMs | 1;
            return;
        }
        Serial.printf("evt: %s\n", e);
        _evtHead = (_evtHead + 1) % EVT_SLOTS;
        _evtCount--;
    }
}

/* ------------------------------------------------------------------ update */

void App::updateNetworkIcon(uint32_t nowMs, bool force)
{
    const int bars = networkOk(nowMs) ? _net->signalBars(nowMs) : 0;
    if (force || bars != _barsShown) {
        _dwin.writeVp(VP_NETWORK, (uint16_t)bars);
        _barsShown = bars;
    }
}

void App::update()
{
    const uint32_t now = millis();
    _disp.update();
    flushEvents(now);

    const bool online = networkOk(now);
    if (online) _offlineSinceMs = 0;
    else if (_offlineSinceMs == 0) _offlineSinceMs = now | 1;
    const bool cannotSell = _hold || (!online && now - _offlineSinceMs >= OFFLINE_GRACE_MS) || !_disp.waterOk();

    /* The display (re)appeared, for example after its own power cycle: show the right page and values again. */
    const bool dwinAlive = _dwin.alive(now);
    if (dwinAlive && !_dwinWasAlive) {
        Serial.println("app: display connected, refreshing it");
        showPage();
        updateNetworkIcon(now, true);
    }
    _dwinWasAlive = dwinAlive;
    updateNetworkIcon(now, false);

    switch (_state) {
        case State::Starting:
            if (_hold) enter(State::OutOfService);
            else if (online) enter(State::Welcome);
            else if (now - _enteredMs >= STARTING_MAX_MS) enter(State::OutOfService);
            break;
        case State::Welcome:
            if (cannotSell) enter(State::OutOfService);
            break;
        case State::Choose:
            if (cannotSell) enter(State::OutOfService);
            else if (now - _lastTouchMs >= CHOOSE_IDLE_MS) enter(State::Welcome);
            break;
        case State::Qr: {
            /* a payment can still arrive while offline (the N58 reconnects), so the QR page runs its full time */
            const uint32_t gone = (now - _enteredMs) / 1000;
            const int left = gone >= QR_SECONDS ? 0 : (int)(QR_SECONDS - gone);
            if (left != _countdownShown) {
                _dwin.writeVp(VP_COUNTDOWN, (uint16_t)left);
                _countdownShown = left;
            }
            if (left == 0) enter(State::Choose);
            break;
        }
        case State::Dispensing: {
            if (!_disp.running()) {
                finishDispense();
                break;
            }
            const int pct = _disp.percent();
            if (pct != _progressShown) {
                _dwin.writeVp(VP_PROGRESS, (uint16_t)pct);
                _progressShown = pct;
            }
            break;
        }
        case State::ThankYou:
            if (now - _enteredMs >= THANK_YOU_MS) enter(State::Welcome);
            break;
        case State::OutOfService:
            if (online && _disp.waterOk()) enter(State::Welcome);
            break;
    }
}

void App::printStatus(Print &out, uint32_t nowMs) const
{
    out.printf("app: %s for %lu s, network %s, icon %d bars, %u event(s) waiting\n", STATE_NAMES[(int)_state],
               (unsigned long)((nowMs - _enteredMs) / 1000), networkOk(nowMs) ? "ok" : "DOWN", _barsShown, _evtCount);
    if (_state == State::Dispensing) out.printf("app: order %s, %u ml\n", _orderId[0] ? _orderId : "(test)", _orderMl);
    uint32_t utc;
    if (_net && _net->utcNow(utc)) out.printf("app: network time %lu (UTC s)\n", (unsigned long)utc);
    else out.println("app: no network time yet");
}
