#include "Dwin.h"

#include "dwin_layout.h"

static const uint16_t REG_PAGE_SWITCH = 0x0084;  /* write 5A 01 00 <page> */
static const uint16_t REG_PAGE_NOW = 0x0014;     /* read: the page shown */

Dwin::Dwin(HardwareSerial &port, int8_t txPin, int8_t rxPin) : _port(port), _txPin(txPin), _rxPin(rxPin) {}

void Dwin::begin(uint32_t baud)
{
    _port.begin(baud, SERIAL_8N1, _rxPin, _txPin);
    _len = 0;
    _started = true;
    Serial.printf("dwin: UART TX GPIO%d RX GPIO%d, %lu baud\n", _txPin, _rxPin, (unsigned long)baud);
    writeVp(VP_KEY, 0);      /* a touch from before our start is still stored there: it must not count */
    requestPage();
}

void Dwin::send(const uint8_t *data, size_t len, bool quiet)
{
    if (!_started) return;
    if (_trace && !quiet) {
        Serial.print("dwin >>");
        for (size_t i = 0; i < len; i++) Serial.printf(" %02X", data[i]);
        Serial.println();
    }
    _port.write(data, len);
}

void Dwin::setPage(uint8_t page)
{
    const uint8_t f[] = {0x5A, 0xA5, 0x07, 0x82, REG_PAGE_SWITCH >> 8, REG_PAGE_SWITCH & 0xFF, 0x5A, 0x01, 0x00, page};
    _wantPage = page;
    send(f, sizeof(f));
}

void Dwin::writeVp(uint16_t vp, uint16_t value)
{
    const uint8_t f[] = {0x5A, 0xA5, 0x05, 0x82, (uint8_t)(vp >> 8), (uint8_t)vp, (uint8_t)(value >> 8), (uint8_t)value};
    send(f, sizeof(f));
}

void Dwin::requestPage()
{
    const uint8_t f[] = {0x5A, 0xA5, 0x04, 0x83, REG_PAGE_NOW >> 8, REG_PAGE_NOW & 0xFF, 0x01};
    _lastPollMs = millis();
    send(f, sizeof(f));
}

void Dwin::update()
{
    if (!_started) return;
    const uint32_t now = millis();

    if (_len > 0 && now - _lastByteMs > STALE_MS) {      /* half a frame and then silence: drop it */
        _bad++;
        _len = 0;
    }
    while (_port.available()) {
        const int b = _port.read();
        if (b < 0) break;
        _lastByteMs = now;
        /* sync on 5A A5 */
        if (_len == 0 && b != 0x5A) { _bad++; continue; }
        if (_len == 1 && b != 0xA5) { _bad++; _len = (b == 0x5A) ? 1 : 0; continue; }
        _buf[_len++] = (uint8_t)b;
        if (_len >= 3) {
            const size_t total = 3 + (size_t)_buf[2];
            if (_buf[2] == 0) { _bad++; _len = 0; continue; }
            if (_len == total) {
                handleFrame(_buf, total);
                _len = 0;
            }
        }
    }

    if (now - _lastPollMs >= POLL_MS) requestPage();
    if (now - _lastKeyPollMs >= KEY_POLL_MS) {
        static const uint8_t f[] = {0x5A, 0xA5, 0x04, 0x83, VP_KEY >> 8, VP_KEY & 0xFF, 0x01};
        _lastKeyPollMs = now;
        send(f, sizeof(f), true);                       /* not traced: 10 a second */
    }
}

void Dwin::key(uint16_t code)
{
    const uint32_t now = millis();
    writeVp(VP_KEY, 0);                                 /* consumed: the next read shows 0 until the next touch */
    if (code == _lastKey && now - _lastKeyMs < KEY_REPEAT_MS) return;   /* same touch, seen by poll and upload */
    _lastKey = code;
    _lastKeyMs = now;
    _keys++;
    if (_keyHandler) _keyHandler(code, _keyCtx);
    else Serial.printf("dwin: key 0x%04X\n", code);
}

void Dwin::handleFrame(const uint8_t *f, size_t len)
{
    const bool keyIdle = len == 9 && f[3] == 0x83 && f[4] == (VP_KEY >> 8) && f[5] == (VP_KEY & 0xFF) && f[7] == 0 && f[8] == 0;
    if (_trace && !keyIdle) {
        Serial.print("dwin <<");
        for (size_t i = 0; i < len; i++) Serial.printf(" %02X", f[i]);
        Serial.println();
    }
    _frames++;
    _lastRxMs = millis();
    const uint8_t cmd = f[3];

    if (cmd == 0x82) {                                  /* answer to a write: 4F 4B = "OK" */
        if (len == 6 && f[4] == 0x4F && f[5] == 0x4B) _acks++;
        else _bad++;
        return;
    }
    if (cmd == 0x83 && len >= 9) {                      /* VP data: <vp hi> <vp lo> <words> <data...> */
        const uint16_t vp = ((uint16_t)f[4] << 8) | f[5];
        const uint16_t value = ((uint16_t)f[7] << 8) | f[8];
        if (vp == VP_KEY) {
            if (value != 0) key(value);
        } else if (vp == REG_PAGE_NOW) {
            _page = value;
        }
        return;
    }
    _bad++;
}

void Dwin::printStatus(Print &out, uint32_t nowMs) const
{
    out.printf("dwin: %s, page shown %d (asked %u), %lu frames, %lu OK, %lu keys, %lu bad bytes/frames\n",
               alive(nowMs) ? "connected" : "NOT answering", _page, _wantPage, (unsigned long)_frames,
               (unsigned long)_acks, (unsigned long)_keys, (unsigned long)_bad);
}
