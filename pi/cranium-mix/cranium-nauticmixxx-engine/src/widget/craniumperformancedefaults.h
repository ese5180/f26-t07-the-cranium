#pragma once

#include "control/controlobject.h"
#include "effects/chains/quickeffectchain.h"
#include "effects/effectsmanager.h"
#include "effects/presets/effectchainpreset.h"
#include "widget/rx3beatfxeffects.h"

// After deck controls and saved settings exist. Runtime changes survive later
// skin reloads and controller reconnects, while every new launch starts ready.
inline bool initializeCraniumPerformance(UserSettingsPointer config, EffectsManager* effects) {
    config->setValue(ConfigKey("[Cranium]","AudioProtection"),true);
    if(ControlObject::exists(ConfigKey("[App]","cranium_audio_protection")))
        ControlObject::set(ConfigKey("[App]","cranium_audio_protection"),1);
    if (!effects) return false;
    const auto backend = effects->getBackendManager();
    const auto reverb = backend->getManifestFromUniqueId("org.mixxx.effects.reverb");
    const auto filter = backend->getManifestFromUniqueId("org.cranium.effects.colorfilter");
    const auto unit = effects->getEffectChain("[EffectRack1_EffectUnit1]");
    if (!reverb || !filter || !unit || !unit->getEffectSlot(0)) return false;
    for (int deck = 1; deck <= 2; ++deck) {
        const auto group = QString("[Channel%1]").arg(deck);
        if (!effects->getQuickEffectChain(group) ||
                !ControlObject::exists(ConfigKey(group, "keylock")) ||
                !ControlObject::exists(ConfigKey(group, "quantize"))) return false;
    }
    if (!effects->claimCraniumStartupDefaults()) return false;
#if defined(Q_OS_LINUX) && defined(Q_PROCESSOR_ARM_64)
    // The prior profile selected R3/Finer. Two always-on keylocked decks are
    // too expensive for this appliance. R2 preserves MT with a lower CPU cost.
#ifdef __RUBBERBAND__
    constexpr double pitchEngine=1; // RubberBandFaster
#else
    constexpr double pitchEngine=0; // SoundTouch
#endif
    config->setValue(ConfigKey("[Master]","keylock_engine"),pitchEngine);
    if(ControlObject::exists(ConfigKey("[App]","keylock_engine")))
        ControlObject::set(ConfigKey("[App]","keylock_engine"),pitchEngine);
#endif
    QList<QPair<ConfigKey, double>> routes;
    for (const auto& group : {QString("[Master]"), QString("[Channel1]"), QString("[Channel2]")}) {
        const ConfigKey key("[EffectRack1_EffectUnit1]", "group_" + group + "_enable");
        if (ControlObject::exists(key)) routes.append({key, ControlObject::get(key)});
    }
    // Ready for ON/OFF, without an unexpectedly audible effect on startup.
    rx3LoadBeatFx(unit->getEffectSlot(0), reverb);
    for (const auto& slot : unit->getEffectSlots()) rx3SetBeatFxEnabled(slot, false);
    bool routed = false;
    for (const auto& route : routes) {
        ControlObject::set(route.first, route.second);
        routed = routed || route.second > 0;
    }
    if (!routed) ControlObject::set(ConfigKey("[EffectRack1_EffectUnit1]", "group_[Master]_enable"), 1);
    double beats = config->getValue(ConfigKey("[RX3Settings]", "quantize_beat"), 1.0);
    if (!QList<double>{0.125, 0.25, 0.5, 1.0}.contains(beats)) beats = 1.0;
    for (int deck = 1; deck <= 2; ++deck) {
        const auto group = QString("[Channel%1]").arg(deck);
        ControlObject::set(ConfigKey(group, "keylock"), 1);
        ControlObject::set(ConfigKey(group, "quantize"), 1);
        if (ControlObject::exists(ConfigKey(group, "rx3_quantize_beats")))
            ControlObject::set(ConfigKey(group, "rx3_quantize_beats"), beats);
        const auto quick = effects->getQuickEffectChain(group);
        quick->loadChainPreset(EffectChainPresetPointer::create(filter));
        ControlObject::set(ConfigKey(quick->group(), "super1"), 0.5);
        ControlObject::set(ConfigKey(quick->group(), "enabled"), 1);
        rx3SetBeatFxEnabled(quick->getEffectSlot(0), true);
    }
    return true;
}
