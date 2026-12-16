/*
 * Dispenser.h - pump/valve control and measuring (ARCHITECTURE.md section 8).
 *
 * Two modes behind one interface, chosen by the "mode" setting:
 *   Flow  - count flow-sensor pulses, stop at ml x pulsesPerLitre / 1000; no pulses for 3 s -> NO_FLOW.
 *   Timed - run the pump for ml x msPerMl (no fault detection, add the level switch).
 * Safety in both: hard timeout = 2 x the expected time (expected = ml x msPerMl), output OFF at boot and on every
 * stop, optional tank level switch -> LOW_WATER. Settings are kept in NVS (Preferences namespace "disp").
 */
#pragma once

#include <Arduino.h>

class Dispenser {
public:
    enum class Mode : uint8_t { Flow, Timed };
    enum class Result : uint8_t { Idle, Running, Done, NoFlow, Timeout, LowWater, Aborted };

    struct Settings {
        Mode mode = Mode::Flow;
        uint16_t pulsesPerLitre = 450;  /* YF-S201 nominal; calibrate per machine            */
        uint16_t msPerMl = 30;          /* nominal flow (2 L/min); timed mode and the timeout */
        bool levelSwitch = false;       /* tank float switch fitted                           */
        bool levelLowIsHigh = false;    /* switch input level that means "tank low"           */
    };

    static constexpr uint32_t NO_FLOW_MS = 3000;
    static constexpr uint32_t MIN_TIMEOUT_MS = 10000;

    /* Call first thing in setup(): pump output OFF before anything else runs. */
    static void outputOffEarly();

    void begin();                       /* loads the settings, attaches the pulse interrupt */
    /* false if already running or the tank is low. maxMs (0 = none) caps the hard timeout, so the machine always
     * gives up before the cloud does (catalog.ts maxDispenseMs). */
    bool start(uint16_t ml, uint32_t maxMs = 0);
    void update();                      /* call every loop: measures, stops on target or fault */
    void abort();                       /* stop now; result Aborted                         */

    bool running() const { return _result == Result::Running; }
    Result result() const { return _result; }
    uint8_t percent() const;            /* 0..100 of the target                             */
    uint16_t dispensedMl() const;       /* measured (flow) or estimated from the time run (timed) */
    uint32_t durationMs() const { return (_result == Result::Running ? millis() : _stopMs) - _startMs; }
    uint32_t pulses() const;
    bool waterOk() const;               /* true when no level switch is fitted            */

    const Settings &settings() const { return _s; }
    void setSettings(const Settings &s); /* saved to NVS; refused while running            */
    void printStatus(Print &out) const;

    static const char *resultName(Result r);
    static const char *failReason(Result r);   /* the cloud's reason code for a failed result */

private:
    Settings _s;
    Mode _runMode = Mode::Flow;          /* mode and rate of the last run, so its numbers stay right after a settings change */
    uint16_t _runPpl = 450, _runMsPerMl = 30;
    Result _result = Result::Idle;
    uint16_t _targetMl = 0;
    uint32_t _targetPulses = 0;
    uint32_t _expectedMs = 0;
    uint32_t _timeoutMs = 0;
    uint32_t _startMs = 0;
    uint32_t _stopMs = 0;
    uint32_t _startPulses = 0;
    uint32_t _lastPulses = 0;
    uint32_t _lastPulseMs = 0;
    uint32_t _endPulses = 0;            /* counter at stop, so late pulses do not count */

    void stop(Result r);
    void pumpOn(bool on);
};
