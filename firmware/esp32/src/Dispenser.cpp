#include "Dispenser.h"

#include <Preferences.h>

#include "board.h"

static volatile uint32_t g_pulses = 0;

static void IRAM_ATTR onPulse()
{
    g_pulses = g_pulses + 1;   /* only this ISR writes it */
}

static uint32_t readPulses()
{
    noInterrupts();
    const uint32_t p = g_pulses;
    interrupts();
    return p;
}

void Dispenser::outputOffEarly()
{
    digitalWrite(PUMP_RELAY_PIN, LOW);
    pinMode(PUMP_RELAY_PIN, OUTPUT);
    digitalWrite(PUMP_RELAY_PIN, LOW);
}

void Dispenser::pumpOn(bool on)
{
    digitalWrite(PUMP_RELAY_PIN, on ? HIGH : LOW);
}

void Dispenser::begin()
{
    outputOffEarly();

    Preferences p;
    if (p.begin("disp", true)) {
        _s.mode = p.getUChar("mode", 0) == 1 ? Mode::Timed : Mode::Flow;
        _s.pulsesPerLitre = p.getUShort("ppl", _s.pulsesPerLitre);
        _s.msPerMl = p.getUShort("msml", _s.msPerMl);
        _s.levelSwitch = p.getBool("lvl", _s.levelSwitch);
        _s.levelLowIsHigh = p.getBool("lvlhi", _s.levelLowIsHigh);
        p.end();
    }
    if (_s.pulsesPerLitre == 0) _s.pulsesPerLitre = 450;
    if (_s.msPerMl == 0) _s.msPerMl = 30;

    pinMode(FLOW_SENSOR_PIN, INPUT);      /* GPIO34 has no internal pull-up: the sensor board needs one */
    attachInterrupt(digitalPinToInterrupt(FLOW_SENSOR_PIN), onPulse, FALLING);
    pinMode(LEVEL_SWITCH_PIN, INPUT);
}

void Dispenser::setSettings(const Settings &s)
{
    if (running()) return;
    _s = s;
    if (_s.pulsesPerLitre == 0) _s.pulsesPerLitre = 450;
    if (_s.msPerMl == 0) _s.msPerMl = 30;
    Preferences p;
    if (p.begin("disp", false)) {
        p.putUChar("mode", _s.mode == Mode::Timed ? 1 : 0);
        p.putUShort("ppl", _s.pulsesPerLitre);
        p.putUShort("msml", _s.msPerMl);
        p.putBool("lvl", _s.levelSwitch);
        p.putBool("lvlhi", _s.levelLowIsHigh);
        p.end();
    }
}

bool Dispenser::waterOk() const
{
    if (!_s.levelSwitch) return true;
    const bool high = digitalRead(LEVEL_SWITCH_PIN) == HIGH;
    return high != _s.levelLowIsHigh;
}

bool Dispenser::start(uint16_t ml, uint32_t maxMs)
{
    if (running() || ml == 0) return false;
    if (!waterOk()) {
        _result = Result::LowWater;
        return false;
    }
    _targetMl = ml;
    _runMode = _s.mode;
    _runPpl = _s.pulsesPerLitre;
    _runMsPerMl = _s.msPerMl;
    _targetPulses = ((uint32_t)ml * _s.pulsesPerLitre + 500) / 1000;
    if (_targetPulses == 0) _targetPulses = 1;
    _expectedMs = (uint32_t)ml * _s.msPerMl;
    _timeoutMs = max(2 * _expectedMs, MIN_TIMEOUT_MS);
    if (maxMs && _timeoutMs > maxMs) _timeoutMs = maxMs;
    _startMs = millis();
    _stopMs = _startMs;
    _startPulses = readPulses();
    _lastPulses = _startPulses;
    _lastPulseMs = _startMs;
    _endPulses = _startPulses;
    _result = Result::Running;
    pumpOn(true);
    return true;
}

void Dispenser::stop(Result r)
{
    pumpOn(false);
    _endPulses = readPulses();
    _stopMs = millis();
    _result = r;
}

void Dispenser::abort()
{
    if (running()) stop(Result::Aborted);
}

void Dispenser::update()
{
    if (!running()) return;
    const uint32_t now = millis();
    const uint32_t elapsed = now - _startMs;

    if (_runMode == Mode::Flow) {
        const uint32_t p = readPulses();
        if (p != _lastPulses) {
            _lastPulses = p;
            _lastPulseMs = now;
        }
        if (p - _startPulses >= _targetPulses) return stop(Result::Done);
        if (now - _lastPulseMs >= NO_FLOW_MS) return stop(Result::NoFlow);
    } else if (elapsed >= _expectedMs) {
        return stop(Result::Done);
    }
    if (elapsed >= _timeoutMs) return stop(Result::Timeout);
    if (!waterOk()) return stop(Result::LowWater);
}

uint32_t Dispenser::pulses() const
{
    return (running() ? readPulses() : _endPulses) - _startPulses;
}

uint16_t Dispenser::dispensedMl() const
{
    if (_result == Result::Idle) return 0;
    uint32_t ml;
    if (_runMode == Mode::Flow) {
        ml = (pulses() * 1000 + _runPpl / 2) / _runPpl;
    } else {
        ml = durationMs() / _runMsPerMl;
    }
    if (_result == Result::Done && _runMode == Mode::Timed) ml = _targetMl;
    return (uint16_t)min<uint32_t>(ml, 0xFFFF);
}

uint8_t Dispenser::percent() const
{
    if (_result == Result::Done) return 100;
    if (_result == Result::Idle || _targetMl == 0) return 0;
    uint32_t pct;
    if (_runMode == Mode::Flow) pct = _targetPulses ? pulses() * 100 / _targetPulses : 0;
    else pct = _expectedMs ? durationMs() * 100 / _expectedMs : 0;
    return (uint8_t)min<uint32_t>(pct, 100);
}

const char *Dispenser::resultName(Result r)
{
    switch (r) {
        case Result::Idle:     return "idle";
        case Result::Running:  return "running";
        case Result::Done:     return "done";
        case Result::NoFlow:   return "no flow";
        case Result::Timeout:  return "timeout";
        case Result::LowWater: return "low water";
        case Result::Aborted:  return "aborted";
    }
    return "?";
}

const char *Dispenser::failReason(Result r)
{
    switch (r) {
        case Result::NoFlow:   return "NO_FLOW";
        case Result::Timeout:  return "TIMEOUT";
        case Result::LowWater: return "LOW_WATER";
        default:               return "HW_FAULT";
    }
}

void Dispenser::printStatus(Print &out) const
{
    out.printf("dispenser: %s mode, %u pulses/L, %u ms/ml, level switch %s%s, tank %s\n",
               _s.mode == Mode::Flow ? "flow" : "timed", _s.pulsesPerLitre, _s.msPerMl,
               _s.levelSwitch ? "on" : "off", _s.levelSwitch ? (_s.levelLowIsHigh ? " (HIGH = low)" : " (LOW = low)") : "",
               waterOk() ? "ok" : "LOW");
    out.printf("dispenser: %s, target %u ml, %u ml / %lu pulses in %lu ms (%u%%), sensor total %lu pulses\n",
               resultName(_result), _targetMl, dispensedMl(), (unsigned long)pulses(), (unsigned long)durationMs(),
               percent(), (unsigned long)readPulses());
}
