#pragma once

#include "effects/backends/effectprocessor.h"
#include "util/class.h"
#include "util/samplebuffer.h"
#include "util/types.h"

class EngineFilterBiquad1Low;
class EngineFilterBiquad1High;

struct FilterGroupState : public EffectState {
    FilterGroupState(const mixxx::EngineParameters& engineParameters);
    ~FilterGroupState() override;

    void setFilters(mixxx::audio::SampleRate sampleRate, double lowFreq, double highFreq);

    mixxx::SampleBuffer m_buffer;
    EngineFilterBiquad1Low* m_pLowFilter;
    EngineFilterBiquad1High* m_pHighFilter;

    double m_loFreq;
    double m_q;
    double m_hiFreq;
};

class FilterEffect : public EffectProcessorImpl<FilterGroupState> {
  public:
    explicit FilterEffect(bool audibleEnds = false) : m_audibleEnds(audibleEnds) {}
    ~FilterEffect() override = default;

    static QString getId();
    static EffectManifestPointer getManifest();

    void loadEngineEffectParameters(
            const QMap<QString, EngineEffectParameterPointer>& parameters) override;

    void processChannel(
            FilterGroupState* pState,
            const CSAMPLE* pInput,
            CSAMPLE* pOutput,
            const mixxx::EngineParameters& engineParameters,
            const EffectEnableState enableState,
            const GroupFeatureState& groupFeatures) override;

  protected:
    static EffectManifestPointer createManifest(bool audibleEnds);

  private:
    const bool m_audibleEnds;
    QString debugString() const {
        return getId();
    }

    EngineEffectParameterPointer m_pLPF;
    EngineEffectParameterPointer m_pQ;
    EngineEffectParameterPointer m_pHPF;

    DISALLOW_COPY_AND_ASSIGN(FilterEffect);
};

// Separate from Beat FX/general Filter, whose full-range behavior is retained.
class CraniumColorFilterEffect final : public FilterEffect {
  public:
    CraniumColorFilterEffect() : FilterEffect(true) {}
    static QString getId() { return QStringLiteral("org.cranium.effects.colorfilter"); }
    static EffectManifestPointer getManifest() { return createManifest(true); }
    static constexpr double kLowPassMinimum = 80;
    static constexpr double kHighPassMaximum = 8000;
};
