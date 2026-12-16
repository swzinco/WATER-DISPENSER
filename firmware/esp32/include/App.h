/*
 * App.h - the machine's screen flow and orders (ARCHITECTURE.md section 10.1).
 *
 *   STARTING --network ok--> WELCOME --touch--> CHOOSE --size--> QR (90 s countdown)
 *   STARTING --60 s no network--> OUT_OF_SERVICE
 *   CHOOSE --Back or 30 s idle--> WELCOME          QR --Cancel or timeout--> CHOOSE
 *   WELCOME / CHOOSE --offline 10 s or tank low--> OUT_OF_SERVICE --online and tank ok--> WELCOME
 *   any state --dispense command accepted--> DISPENSING --done--> THANK_YOU (5 s) --> WELCOME
 *                                            DISPENSING --failed--> WELCOME (the cloud refunds)
 *
 * "Network ok" = the link (WiFi or N58, Net.h) says it is online. In setup mode the machine holds Out of service.
 *
 * A dispense command {"type":"dispense","orderId","ml","source","expiresAt"} is answered on wd/<id>/evt:
 *   failed BAD_COMMAND  ml not 250/500/1000, or no orderId
 *   failed DUPLICATE    the orderId is one of the last 20 accepted (kept in NVS)
 *   failed EXPIRED      now (N58 network time) is past expiresAt; without network time it is accepted
 *   failed BUSY         already dispensing (the cloud sends it again later)
 *   failed LOW_WATER    tank switch says low
 *   ack, then done {orderId, ml, durationMs} or failed {orderId, reason NO_FLOW|TIMEOUT|LOW_WATER|HW_FAULT, ml}
 * Results are kept and re-sent until the N58 takes them. An order cut off by a reset is reported as failed
 * HW_FAULT with ml 0 after the restart.
 */
#pragma once

#include <Arduino.h>

#include "Dispenser.h"
#include "Dwin.h"
#include "Net.h"

class App {
public:
    enum class State : uint8_t { Starting, Welcome, Choose, Qr, Dispensing, ThankYou, OutOfService };

    static constexpr uint32_t STARTING_MAX_MS = 60000;   /* no network by then: Out of service */
    static constexpr uint32_t CHOOSE_IDLE_MS = 30000;
    static constexpr uint32_t QR_SECONDS = 90;
    static constexpr uint32_t THANK_YOU_MS = 5000;
    static constexpr uint32_t OFFLINE_GRACE_MS = 10000;  /* short drops do not take the machine out of service */
    static constexpr uint32_t RESULT_MARGIN_MS = 10000;  /* give up this long before the cloud's T_max */
    static const uint8_t RECENT_ORDERS = 20;
    static const uint8_t ORDER_ID_MAX = 39;

    App(Dwin &dwin, Dispenser &disp) : _dwin(dwin), _disp(disp) {}
    void begin(Net &net);
    /* Setup mode: Out of service until the restart, nothing sold. */
    void holdOutOfService(bool on);
    void update();
    void onKey(uint16_t code);

    /* From wd/<id>/cmd. expiresAt is UTC seconds. */
    void dispenseCommand(const char *orderId, long ml, uint32_t expiresAt);
    /* Bench test from the console: dispenses with no order and sends nothing to the cloud. */
    bool localDispense(uint16_t ml);
    void abortDispense();

    State state() const { return _state; }
    const char *stateName() const;                   /* for the status message: IDLE, BUSY, DISPENSING, OUT_OF_SERVICE, STARTING */
    bool networkOk(uint32_t nowMs) const;
    void printStatus(Print &out, uint32_t nowMs) const;

    static void keyThunk(uint16_t code, void *ctx) { static_cast<App *>(ctx)->onKey(code); }

private:
    Dwin &_dwin;
    Net *_net = nullptr;
    Dispenser &_disp;
    State _state = State::Starting;
    uint32_t _enteredMs = 0;       /* when the current state began */
    uint32_t _lastTouchMs = 0;
    uint32_t _offlineSinceMs = 0;  /* 0 = online */
    uint16_t _qrMl = 0;
    int _countdownShown = -1;
    int _progressShown = -1;
    int _barsShown = -1;
    bool _dwinWasAlive = false;
    bool _hold = false;

    /* the order being dispensed ("" for a console test) */
    char _orderId[ORDER_ID_MAX + 1] = "";
    uint16_t _orderMl = 0;

    /* last accepted orderIds, a ring kept in NVS */
    char _recent[RECENT_ORDERS][ORDER_ID_MAX + 1] = {};
    uint8_t _recentNext = 0;

    /* events waiting for the N58 */
    static const uint8_t EVT_SLOTS = 6;
    static const size_t EVT_LEN = 160;
    char _evt[EVT_SLOTS][EVT_LEN] = {};
    uint8_t _evtHead = 0, _evtCount = 0;
    uint32_t _evtTriedMs = 0;

    void enter(State s, uint16_t ml = 0);
    void showPage();
    void updateNetworkIcon(uint32_t nowMs, bool force);
    void finishDispense();

    bool isRecent(const char *orderId) const;
    void remember(const char *orderId);
    void loadOrders();
    void saveActive(const char *orderId);

    void sendAck(const char *orderId);
    void sendDone(const char *orderId, uint16_t ml, uint32_t durationMs);
    void sendFailed(const char *orderId, const char *reason, uint16_t ml);
    void queueEvent(const char *json, size_t len);
    void flushEvents(uint32_t nowMs);
};
