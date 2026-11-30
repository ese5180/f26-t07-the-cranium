#pragma once

#include "engine/craniumoutputlimiter.h"

// Output-only volume: no boost, linked channels, no allocation or locks.
// Five milliseconds of gain ramp avoids clicks without adding audio latency.
class CraniumMasterLevel {
  public:
    explicit CraniumMasterLevel(bool enabled = true, float level = 1)
            : m_enabled(enabled), m_gain(amplitude(level)), m_target(m_gain) {}
    void process(float* data, int frames, int sampleRate, int stride, int channels, float level) {
        if (!m_enabled || frames <= 0) return;
        const float target = amplitude(level);
        if (target != m_target) {
            m_target = target;
            m_remaining = std::max(1, sampleRate / 200);
            m_step = (m_target - m_gain) / m_remaining;
        }
        for (int frame = 0; frame < frames; ++frame) {
            if (m_remaining > 0) {
                m_gain = std::clamp(m_gain + m_step, 0.0f, 1.0f);
                if (--m_remaining == 0) m_gain = m_target;
            }
            for (int channel = 0; channel < channels; ++channel)
                data[frame * stride + channel] *= m_gain;
        }
    }
  private:
    static float amplitude(float level) {
        const float bounded = std::clamp(CraniumOutputLimiter::finiteOrZero(level), 0.0f, 1.0f);
        return bounded * bounded; // -12 dB around halfway, unity at maximum.
    }
    bool m_enabled;
    float m_gain = 1, m_target = 1, m_step = 0;
    int m_remaining = 0;
};
