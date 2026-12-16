/*
 * Dwin.h - DWIN T5L (DGUS II) display on a UART: page switch, VP writes, touch keys.
 *
 * Frames (CRC off): 5A A5 <len> <cmd> <data...>, len counts cmd + data.
 *   write VP     5A A5 05 82 <vp hi> <vp lo> <val hi> <val lo>      -> display answers 5A A5 03 82 4F 4B ("OK")
 *   page switch  5A A5 07 82 00 84 5A 01 00 <page>                   (write to system register 0x0084)
 *   read VP      5A A5 04 83 <vp hi> <vp lo> <words>                 -> 5A A5 <len> 83 <vp> <words> <data...>
 *   touch key    5A A5 06 83 10 00 01 <code hi> <code lo>            (auto-upload of VP 0x1000, sent by the display)
 *
 * update() must be called often from loop(); it never blocks. Every 2 s it reads the current page (register 0x0014):
 * the answer shows the display is connected, and which page it really shows.
 *
 * Touch keys arrive two ways: the display's auto-upload (when "touch auto-upload" is on in its CFG), and a read of
 * VP 0x1000 every 100 ms (works even when auto-upload is off, as on a display with factory settings). A key is
 * handled once: VP 0x1000 is set back to 0 after each key, and the same code again within 300 ms is ignored.
 */
#pragma once

#include <Arduino.h>

class Dwin {
public:
    static const uint32_t POLL_MS = 2000;        /* page read, doubles as the "display connected" check */
    static const uint32_t ALIVE_MS = 6000;       /* no answer for this long = display not connected */
    static const uint32_t STALE_MS = 100;        /* an unfinished frame is dropped after this */
    static const uint32_t KEY_POLL_MS = 100;     /* read VP 0x1000 this often */
    static const uint32_t KEY_REPEAT_MS = 300;   /* the same key within this time counts once */

    Dwin(HardwareSerial &port, int8_t txPin, int8_t rxPin);
    void begin(uint32_t baud = 115200);
    void update();

    void setPage(uint8_t page);
    void writeVp(uint16_t vp, uint16_t value);
    void requestPage();

    /* Called once for every touch key with the key code. */
    typedef void (*KeyHandler)(uint16_t code, void *ctx);
    void onKey(KeyHandler handler, void *ctx) { _keyHandler = handler; _keyCtx = ctx; }

    bool alive(uint32_t nowMs) const { return _lastRxMs != 0 && nowMs - _lastRxMs < ALIVE_MS; }
    int page() const { return _page; }           /* last page the display reported, -1 = unknown */
    uint8_t requestedPage() const { return _wantPage; }

    void setTrace(bool on) { _trace = on; }
    void printStatus(Print &out, uint32_t nowMs) const;

private:
    HardwareSerial &_port;
    int8_t _txPin, _rxPin;

    uint8_t _buf[3 + 255];                       /* header + the largest length byte */
    size_t _len = 0;
    uint32_t _lastByteMs = 0, _lastRxMs = 0, _lastPollMs = 0, _lastKeyPollMs = 0;
    uint16_t _lastKey = 0;
    uint32_t _lastKeyMs = 0;
    uint32_t _frames = 0, _acks = 0, _keys = 0, _bad = 0;
    int _page = -1;
    uint8_t _wantPage = 0;
    bool _trace = false;
    bool _started = false;

    KeyHandler _keyHandler = nullptr;
    void *_keyCtx = nullptr;

    void send(const uint8_t *data, size_t len, bool quiet = false);
    void key(uint16_t code);
    void handleFrame(const uint8_t *f, size_t len);
};
