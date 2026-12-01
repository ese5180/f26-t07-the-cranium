#include <QtTest>
#include <QStackedWidget>
#include <QTextDocument>

#include "test/mixxxtest.h"
#include "effects/backends/builtin/filtereffect.h"
#include "effects/backends/builtin/reverbeffect.h"
#include "effects/backends/builtin/echoeffect.h"
#include "effects/backends/builtin/tremoloeffect.h"
#include "engine/effects/engineeffectparameter.h"
#include "engine/effects/engineeffectsmanager.h"
#include <vector>
#include "widget/wrx3beatfx.h"
#include "widget/weffectselector.h"
#include "skin/legacy/skincontext.h"
#include "widget/wwidgetgroup.h"
#include "widget/wnumber.h"
#include "widget/craniumperformancedefaults.h"
#include "widget/wrx3shortcut.h"
#include "control/controlpushbutton.h"
#include <QThread>

namespace {
QString readoutText(WLabel* label) {
    QTextDocument text;
    text.setHtml(label->text());
    return text.toPlainText();
}

// Render the real built-in DSP using values selected by the actual RX3 widget.
// This catches a lit/working pad that feeds no audio into its processor.
template<class Processor,class State>
std::vector<CSAMPLE> renderFx(const EffectSlotPointer& slot,int sampleRate,int frames,
        GroupFeatureState features,std::function<CSAMPLE(int)> source) {
    const mixxx::EngineParameters engineParameters(mixxx::audio::SampleRate(sampleRate),256);
    QMap<QString,EngineEffectParameterPointer> parameters;
    const auto processorManifest=Processor::getManifest();
    for(const auto& manifest:processorManifest->parameters()) {
        auto parameter=EngineEffectParameterPointer(new EngineEffectParameter(manifest));
        if(auto selected=rx3FxParameter(slot,manifest->id())) parameter->setValue(selected->getValue());
        parameters.insert(manifest->id(),parameter);
    }
    Processor processor;processor.loadEngineEffectParameters(parameters);
    State state(engineParameters);
    std::vector<CSAMPLE> result;result.reserve(frames*2+512);
    mixxx::SampleBuffer input(512),output(512);
    for(int offset=0;offset<frames;offset+=256) {
        for(int i=0;i<256;++i) input[2*i]=input[2*i+1]=source(offset+i);
        if(features.beat_length) features.beat_fraction_buffer_end=std::fmod((offset+256.0)/sampleRate/features.beat_length->seconds,1.0);
        processor.processChannel(&state,input.data(),output.data(),engineParameters,
                offset?EffectEnableState::Enabled:EffectEnableState::Enabling,features);
        result.insert(result.end(),output.data(),output.data()+512);
    }
    return result;
}

}

class Rx3BeatFxTest : public MixxxTest {
  protected:
    void SetUp() override {
        factory = std::make_shared<ChannelHandleFactory>();
        effects = std::make_unique<EffectsManager>(config(), factory);
        effects->registerInputChannel(ChannelHandleAndGroup(
                factory->getOrCreateHandle("[MasterOutput]"), "[MasterOutput]"));
        for (const auto& group : {QString("[Master]"), QString("[Channel1]"), QString("[Channel2]")})
            effects->registerInputChannel(ChannelHandleAndGroup(factory->getOrCreateHandle(group), group));
        effects->registerOutputChannel(ChannelHandleAndGroup(
                factory->getOrCreateHandle("[MasterOutput]"), "[MasterOutput]"));
        effects->setup();
        slot = effects->getEffectChain(WRx3BeatFx::unitGroup())->getEffectSlot(0);
        slot->loadEffectWithDefaults(nullptr);
        ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(), "enabled"), 0);
    }
    void TearDown() override { slot.clear(); effects.reset(); factory.reset(); }
    void load(const QString& id) {
        const auto manifest = effects->getBackendManager()->getManifestFromUniqueId(id);
        ASSERT_TRUE(manifest) << qPrintable(id);
        slot->loadEffectWithDefaults(manifest);
    }
    QPushButton* bank(WRx3BeatFx& panel, int index) {
        return panel.findChild<QPushButton*>(QString("RX3BankSlot%1").arg(index + 1));
    }
    double enabled() { return ControlObject::get(ConfigKey(WRx3BeatFx::unitGroup(), "enabled")); }
    std::vector<std::unique_ptr<ControlObject>> craniumDecks() {
        std::vector<std::unique_ptr<ControlObject>> controls;
        for (int deck=1;deck<=2;++deck) {
            const auto group=QString("[Channel%1]").arg(deck);
            effects->addDeck(ChannelHandleAndGroup(factory->getOrCreateHandle(group),group));
            for (const auto& key : {"keylock","quantize"}) {
                auto button=std::make_unique<ControlPushButton>(ConfigKey(group,key));
                button->setButtonMode(ControlPushButton::TOGGLE);
                button->set(0);controls.push_back(std::move(button));
            }
            controls.push_back(std::make_unique<ControlObject>(ConfigKey(group,"rx3_quantize_beats"),true,false,false,1));
        }
        return controls;
    }
    void choose(WRx3BeatFx& panel, int index, const QString& effectId) {
        panel.window()->show(); panel.resize(1240, 60); panel.show();
        QTest::mouseClick(bank(panel, index), Qt::LeftButton);
        QCoreApplication::processEvents();
        QMenu* menu = nullptr;
        for (auto* candidate : panel.findChildren<QMenu*>("RX3BankEffectMenu"))
            if (candidate->isVisible()) menu = candidate;
        ASSERT_TRUE(menu);
        const auto manifest = effects->getBackendManager()->getManifestFromUniqueId(effectId);
        ASSERT_TRUE(manifest);
        QAction* selected = nullptr;
        for (auto* action : menu->actions())
            if (action->data().toString() == manifest->uniqueId()) selected = action;
        ASSERT_TRUE(selected);
        QTest::mouseClick(menu, Qt::LeftButton, Qt::NoModifier, menu->actionGeometry(selected).center());
        QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
        QCoreApplication::processEvents();
    }
    std::shared_ptr<ChannelHandleFactory> factory;
    std::unique_ptr<EffectsManager> effects;
    EffectSlotPointer slot;
};

TEST_F(Rx3BeatFxTest, ControllerCyclesVisibleBeatFxAndWrapsEveryPress) {
    QWidget parent;
    WRx3BeatFx panel(config(), effects.get(), &parent);
    WEffectSelector selector(&parent, effects.get()); selector.setObjectName("RX3BeatFxSelector");
    SkinContext context(config(), QString()); QDomDocument node;
    ASSERT_TRUE(node.setContent(QString("<EffectSelector><EffectRack>1</EffectRack><EffectUnit>1</EffectUnit><Effect>1</Effect></EffectSelector>")));
    selector.setup(node.documentElement(), context);
    const auto list=rx3BeatFxManifests(effects->getBackendManager()); ASSERT_EQ(8,list.size());
    auto pulse=[](const QString& key) {ControlObject::set(ConfigKey("[RX3BeatFx]",key),1);ControlObject::set(ConfigKey("[RX3BeatFx]",key),0);};
    for(int i=0;i<list.size()*2;++i) {
        pulse("select_next"); ASSERT_TRUE(slot->isLoaded());
        EXPECT_EQ(list[i%list.size()]->uniqueId(),slot->getManifest()->uniqueId());
        EXPECT_EQ(slot->getManifest()->uniqueId(),selector.currentData().toString());
        EXPECT_EQ(0,enabled());
    }
    // Use a real GUI selection, then ensure hardware follows that selection.
    ASSERT_TRUE(QMetaObject::invokeMethod(&selector,"slotEffectSelected",Q_ARG(int,3)));
    pulse("select_previous"); EXPECT_EQ(list[1]->uniqueId(),slot->getManifest()->uniqueId());
}

TEST_F(Rx3BeatFxTest, ControllerSelectionPreservesRoutingAmountAndActiveState) {
    QWidget parent; WRx3BeatFx panel(config(), effects.get(), &parent);
    auto pulse=[](const QString& key) {ControlObject::set(ConfigKey("[RX3BeatFx]",key),1);ControlObject::set(ConfigKey("[RX3BeatFx]",key),0);};
    pulse("toggle"); EXPECT_EQ(0,enabled()); // No phantom enable on an empty slot.
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(),"mix"),.73);
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(),"group_[Master]_enable"),0);
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(),"group_[Channel1]_enable"),1);
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(),"group_[Channel2]_enable"),0);
    pulse("select_next");
    EXPECT_DOUBLE_EQ(.73,ControlObject::get(ConfigKey(WRx3BeatFx::unitGroup(),"mix")));
    EXPECT_EQ(1,ControlObject::get(ConfigKey(WRx3BeatFx::unitGroup(),"group_[Channel1]_enable")));
    EXPECT_EQ(0,ControlObject::get(ConfigKey(WRx3BeatFx::unitGroup(),"group_[Master]_enable")));
    pulse("toggle"); EXPECT_EQ(1,enabled());
    EXPECT_EQ(1,ControlObject::get(ConfigKey(slot->getGroup(),"enabled")));
    ControlObject::set(ConfigKey("[EffectRack1_EffectUnit2]","enabled"),1);
    pulse("select_next"); EXPECT_EQ(1,enabled());
    EXPECT_EQ(1,ControlObject::get(ConfigKey(slot->getGroup(),"enabled")));
    pulse("toggle"); EXPECT_EQ(0,enabled());
    EXPECT_EQ(0,ControlObject::get(ConfigKey(slot->getGroup(),"enabled")));
    EXPECT_EQ(1,ControlObject::get(ConfigKey("[EffectRack1_EffectUnit2]","enabled")));
}

TEST_F(Rx3BeatFxTest, FourRegistrationsPersistWithoutReplacingOccupiedSlots) {
    QWidget parent;
    WRx3BeatFx panel(config(), effects.get(), &parent);
    EXPECT_EQ(4, panel.findChildren<QPushButton*>(QRegularExpression("RX3BankSlot[1-4]")).size());
    const QStringList ids{"org.mixxx.effects.echo", "org.mixxx.effects.reverb",
            "org.mixxx.effects.phaser", "org.mixxx.effects.flanger"};
    for (int index = 0; index < 4; ++index) {
        choose(panel, index, ids[index]);
        EXPECT_EQ(slot->getManifest()->uniqueId(), panel.bankId(index));
        EXPECT_EQ(0, enabled()); // Registration alone does not start an effect.
    }
    const auto saved = panel.bankId(0);
    bank(panel, 0)->click();
    EXPECT_EQ(saved, panel.bankId(0));
    EXPECT_EQ(saved, slot->getManifest()->uniqueId());
    EXPECT_EQ(1, enabled());
    saveAndReloadConfig();
    WRx3BeatFx restored(config(), effects.get(), &parent);
    for (int index = 0; index < 4; ++index) EXPECT_EQ(panel.bankId(index), restored.bankId(index));
}

TEST_F(Rx3BeatFxTest, DeleteClearsOnlyTheChosenRegistrationAndUnavailableSlotIsRetained) {
    config()->setValue(ConfigKey("[RX3BeatFxBank]", "slot4"), QStringLiteral("missing.external.effect BuiltIn"));
    QWidget parent;
    WRx3BeatFx panel(config(), effects.get(), &parent);
    load("org.mixxx.effects.echo");
    choose(panel, 0, "org.mixxx.effects.echo");
    choose(panel, 1, "org.mixxx.effects.echo");
    const auto current = slot->getManifest()->uniqueId();
    auto* remove = panel.findChild<QPushButton*>("RX3BankDelete");
    remove->click(); bank(panel, 0)->click();
    EXPECT_TRUE(panel.bankId(0).isEmpty());
    EXPECT_EQ(current, panel.bankId(1));
    EXPECT_EQ(current, slot->getManifest()->uniqueId());
    EXPECT_EQ(0, enabled());
    EXPECT_FALSE(remove->isChecked());
    bank(panel, 3)->click();
    EXPECT_EQ("missing.external.effect BuiltIn", panel.bankId(3));
    EXPECT_EQ(current, slot->getManifest()->uniqueId());
    remove->click(); bank(panel, 3)->click();
    EXPECT_TRUE(panel.bankId(3).isEmpty());
}

TEST_F(Rx3BeatFxTest, XPadChangesEffectTimeAndIsMomentaryWithoutChangingDeckLoops) {
    ControlObject loop(ConfigKey("[Channel1]", "loop_enabled"), false, false, false, 1);
    ControlObject size(ConfigKey("[Channel1]", "beatloop_size"), false, false, false, 8);
    ControlObject play(ConfigKey("[Channel1]", "play"), false, false, false, 1);
    ControlObject color(ConfigKey("[QuickEffectRack1_[Channel1]]", "super1"), false, false, false, 0.3);
    ControlObject::set(ConfigKey("[EffectRack1_EffectUnit2]", "enabled"), 1);
    QWidget parent;
    WRx3BeatFx panel(config(), effects.get(), &parent);
    panel.resize(1240, 60); parent.resize(1280, 80); parent.show(); panel.show();
    load("org.mixxx.effects.echo");
    auto* pad = panel.findChild<QSlider*>("RX3XPadSlider");
    QCoreApplication::processEvents();
    ASSERT_TRUE(pad->isEnabled());
    EXPECT_EQ("delay_time", panel.parameterId());
    const double before = WRx3BeatFx::parameterForId(slot, "delay_time")->getValue();
    QTest::mousePress(pad, Qt::LeftButton, Qt::NoModifier, QPoint(pad->width() / 4, 20));
    EXPECT_EQ(1, enabled());
    QMouseEvent move(QEvent::MouseMove, QPointF(pad->width() * 3 / 4, 20),
            pad->mapToGlobal(QPoint(pad->width() * 3 / 4, 20)), Qt::NoButton,
            Qt::LeftButton, Qt::NoModifier);
    QCoreApplication::sendEvent(pad, &move);
    EXPECT_GT(WRx3BeatFx::parameterForId(slot, "delay_time")->getValue(), before);
    QTest::mouseRelease(pad, Qt::LeftButton, Qt::NoModifier, QPoint(pad->width() * 3 / 4, 20));
    EXPECT_EQ(0, enabled());
    EXPECT_EQ(1, loop.get()); EXPECT_EQ(8, size.get()); EXPECT_EQ(1, play.get());
    EXPECT_DOUBLE_EQ(0.3, color.get());
    EXPECT_EQ(1, ControlObject::get(ConfigKey("[EffectRack1_EffectUnit2]", "enabled")));
    // Touching an effect already enabled by the bank still turns it off on release.
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(), "enabled"), 1);
    QTest::mousePress(pad, Qt::LeftButton, Qt::NoModifier, QPoint(pad->width() / 4, 20));
    QTest::mouseRelease(pad, Qt::LeftButton, Qt::NoModifier, QPoint(pad->width() / 4, 20));
    EXPECT_EQ(0, enabled());
}

TEST_F(Rx3BeatFxTest, ParameterSelectionIsContextualAndControllerChangesRefreshXPad) {
    QWidget parent;
    WRx3BeatFx panel(config(), effects.get(), &parent);
    auto* pad = panel.findChild<QSlider*>("RX3XPadSlider");
    EXPECT_FALSE(pad->isEnabled());
    for (const auto& pair : QList<QPair<QString, QString>>{
                 {"org.mixxx.effects.echo", "delay_time"}, {"org.mixxx.effects.reverb", "decay"},
                 {"org.mixxx.effects.phaser", "lfo_period"}, {"org.mixxx.effects.flanger", "speed"},
                 {"org.mixxx.effects.filter", "lpf"}, {"org.mixxx.effects.pitchshift", "pitch"},
                 {"org.mixxx.effects.distortion", "drive"}}) {
        load(pair.first);
        ASSERT_TRUE(slot->isLoaded());
        EXPECT_EQ(pair.second, panel.parameterId());
        ASSERT_TRUE(pad->isEnabled());
        pad->setValue(750);
        auto parameter = WRx3BeatFx::parameterForId(slot, pair.second);
        ASSERT_TRUE(parameter);
        const double value = parameter->getValue();
        pad->setValue(250);
        EXPECT_NE(parameter->getValue(), value);
        EXPECT_EQ(0, enabled());
    }
    load("org.mixxx.effects.echo");
    ControlObject::set(ConfigKey(slot->getGroup(), "parameter1"), 1.5);
    EXPECT_NEAR(375, pad->value(), 1);
    slot->loadEffectWithDefaults(nullptr);
    EXPECT_FALSE(pad->isEnabled());
}

TEST_F(Rx3BeatFxTest, StatusBeatFxSwitchDoesNotEnableDisableOrReplaceEffect) {
    QStackedWidget pages;
    pages.addWidget(new QWidget);
    auto* panel = new WRx3BeatFx(config(), effects.get(), &pages);
    pages.addWidget(panel); pages.resize(1280, 80); pages.show();
    load("org.mixxx.effects.echo");
    const auto id = slot->getManifest()->uniqueId();
    for (int state : {0, 1}) {
        ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(), "enabled"), state);
        for (int repeat = 0; repeat < 3; ++repeat) {
            pages.setCurrentIndex(1); QCoreApplication::processEvents();
            pages.setCurrentIndex(0); QCoreApplication::processEvents();
            EXPECT_EQ(state, enabled());
            EXPECT_EQ(id, slot->getManifest()->uniqueId());
        }
    }
}

TEST_F(Rx3BeatFxTest, HidingPressedXPadCancelsMomentaryEffectAndReadoutFollowsTime) {
    QWidget parent;
    auto* time = new WLabel(&parent); time->setObjectName("RX3BeatFxMilliseconds");
    auto* beat = new WLabel(&parent); beat->setObjectName("RX3BeatFxBeat");
    ControlObject bpm(ConfigKey("[RX3Display]", "master_bpm"), false, false, false, 120);
    WRx3BeatFx panel(config(), effects.get(), &parent);
    parent.resize(1280, 100); panel.resize(1240, 60); parent.show(); panel.show();
    load("org.mixxx.effects.echo");
    ControlObject::set(ConfigKey(slot->getGroup(), "parameter1"), 1);
    EXPECT_EQ("1 BEAT", readoutText(beat)); EXPECT_EQ("500 msec", readoutText(time));
    bpm.set(100); EXPECT_EQ("600 msec", readoutText(time));
    time->resize(180, 30); beat->resize(180, 30);
    QCoreApplication::processEvents();
    EXPECT_EQ("600 msec", readoutText(time)); EXPECT_EQ("1 BEAT", readoutText(beat));
    auto* pad = panel.findChild<QSlider*>("RX3XPadSlider");
    QCoreApplication::processEvents();
    QTest::mousePress(pad, Qt::LeftButton, Qt::NoModifier, QPoint(pad->width() / 4, 20));
    EXPECT_EQ(1, enabled());
    panel.hide();
    EXPECT_EQ(0, enabled());
    EXPECT_FALSE(pad->isSliderDown());
    const auto output = qEnvironmentVariable("NAUTIC_RX3_PANEL_QA_DIR");
    if (!output.isEmpty()) {
        const auto skin = qEnvironmentVariable("NAUTIC_RX3_SKIN_PATH");
        QFile xml(skin + "/beffect.xml"), css(skin + "/style.qss");
        ASSERT_TRUE(xml.open(QIODevice::ReadOnly)); ASSERT_TRUE(css.open(QIODevice::ReadOnly));
        QDomDocument doc; ASSERT_TRUE(doc.setContent(xml.readAll()));
        QWidget canvas; canvas.setObjectName("SidePanel_Container");
        canvas.setStyleSheet(QString::fromUtf8(css.readAll()));
        SkinContext context(config(), skin);
        std::function<QWidget*(QDomElement, QWidget*)> create;
        create = [&](QDomElement node, QWidget* owner) -> QWidget* {
            QWidget* widget = nullptr;
            const auto name = node.firstChildElement("ObjectName").text();
            if (node.tagName() == "WidgetGroup") {
                auto* group = new WWidgetGroup(owner); group->setObjectName(name);
                group->setup(node, context); widget = group;
                const auto children = node.firstChildElement("Children");
                for (auto child = children.firstChildElement(); !child.isNull(); child = child.nextSiblingElement())
                    group->layout()->addWidget(create(child, group));
            } else if (node.tagName() == "PushButton") {
                auto* button = new QPushButton(owner); widget = button;
                button->setText(node.firstChildElement("State").firstChildElement("Text").text());
                button->setProperty("displayValue", name == "RX3FxMaster" || button->text() == "BEAT FX" ? 1 : 0);
            } else if (node.tagName() == "EffectSelector") {
                auto* selector = new WEffectSelector(owner, effects.get()); widget = selector;
                selector->setObjectName(name); selector->setup(node, context);
            } else if (node.tagName() == "Number") {
                auto* number = new WNumber(owner); widget = number;
                number->setObjectName(name); number->setup(node, context); number->setValue(87);
            } else {
                auto* label = new WLabel(owner); widget = label;
                label->setObjectName(name); label->setup(node, context);
            }
            widget->setObjectName(name);
            const auto size = node.firstChildElement("Size").text().split(',');
            if (size.size() == 2) {
                if (size[0].endsWith('f')) widget->setFixedWidth(size[0].chopped(1).toInt());
                if (size[1].endsWith('f')) widget->setFixedHeight(size[1].chopped(1).toInt());
            }
            return widget;
        };
        auto* body = create(doc.documentElement().firstChildElement("WidgetGroup"), &canvas);
        body->setGeometry(0, 0, 184, 428); canvas.resize(184, 428);
        WRx3BeatFx bindings(config(), effects.get(), &canvas); bindings.hide();
        bpm.set(87); ControlObject::set(ConfigKey(slot->getGroup(), "parameter1"), 1);
        canvas.show(); body->show(); QCoreApplication::processEvents();
        ASSERT_TRUE(canvas.grab().save(output + "/beatfx-panel.png"));
    }
}

TEST_F(Rx3BeatFxTest, TouchSlideAndCancelAreMomentary) {
    QWidget parent;
    WRx3BeatFx panel(config(), effects.get(), &parent);
    parent.resize(1280, 100); panel.resize(1240, 60); parent.show(); panel.show();
    load("org.mixxx.effects.echo");
    auto* pad = panel.findChild<QSlider*>("RX3XPadSlider");
    QCoreApplication::processEvents();
    const auto renderDirectory = qEnvironmentVariable("RX3_XPAD_RENDER_DIR");
    auto capture = [pad, renderDirectory](const QString& name) {
        if (!renderDirectory.isEmpty()) {
            QDir().mkpath(renderDirectory);
            EXPECT_TRUE(pad->grab().save(renderDirectory + "/" + name + ".png"));
        }
    };
    capture("idle");
    auto* device = QTest::createTouchDevice(QInputDevice::DeviceType::TouchScreen);
    QTest::touchEvent(pad, device).press(0, QPoint(pad->width() / 4, 20), pad);
    QCoreApplication::processEvents();
    EXPECT_EQ(1, enabled());
    const auto parameter = WRx3BeatFx::parameterForId(slot, "delay_time");
    const double before = parameter->getValue();
    capture("pressed");
    QTest::touchEvent(pad, device).move(0, QPoint(pad->width() * 3 / 4, 20), pad);
    QCoreApplication::processEvents();
    EXPECT_GT(parameter->getValue(), before);
    QTouchEvent cancel(QEvent::TouchCancel, device);
    QCoreApplication::sendEvent(pad, &cancel);
    EXPECT_EQ(0, enabled());
    EXPECT_FALSE(pad->isSliderDown());
    capture("released");
}

TEST_F(Rx3BeatFxTest, ReadoutRespectsProcessorQuantizeTripletAndReciprocalRate) {
    QWidget parent;
    auto* time = new WLabel(&parent); time->setObjectName("RX3BeatFxMilliseconds");
    auto* beat = new WLabel(&parent); beat->setObjectName("RX3BeatFxBeat");
    ControlObject bpm(ConfigKey("[RX3Display]", "master_bpm"), false, false, false, 120);
    WRx3BeatFx panel(config(), effects.get(), &parent);
    auto setButton = [this](const QString& id, double value) {
        for (unsigned int index = 0; index < slot->numParameters(EffectParameterType::Button); ++index) {
            const auto button = slot->getEffectParameterSlot(EffectParameterType::Button, index);
            if (button->getManifest() && button->getManifest()->id() == id) {
                button->setParameter(value); return;
            }
        }
        FAIL() << "Missing button " << qPrintable(id);
    };
    load("org.mixxx.effects.echo");
    ControlObject::set(ConfigKey(slot->getGroup(), "parameter1"), 1);
    setButton("triplet", 1);
    EXPECT_EQ("0.333 BEAT", readoutText(beat));
    setButton("quantize", 0);
    EXPECT_EQ("1 BEAT", readoutText(beat));
    bpm.set(0);
    EXPECT_EQ("1 SEC", readoutText(beat)); EXPECT_EQ("1000 msec", readoutText(time));
    bpm.set(120);
    load("org.mixxx.effects.tremolo");
    ASSERT_EQ("rate", panel.parameterId());
    for (unsigned int index = 0; index < slot->numParameters(EffectParameterType::Knob); ++index) {
        const auto knob = slot->getEffectParameterSlot(EffectParameterType::Knob, index);
        if (knob->getManifest() && knob->getManifest()->id() == "rate")
            ControlObject::set(ConfigKey(slot->getGroup(), QString("parameter%1").arg(index + 1)), 2);
    }
    EXPECT_EQ("0.5 BEAT", readoutText(beat)); EXPECT_EQ("250 msec", readoutText(time));
    setButton("triplet", 1);
    EXPECT_EQ("0.167 BEAT", readoutText(beat));
    setButton("quantize", 0);
    EXPECT_EQ("0.5 BEAT", readoutText(beat));
}

TEST_F(Rx3BeatFxTest, XPadUsesFractionsForTimeAndGradientForContinuousParameters) {
    QWidget parent;
    auto* beat = new WLabel(&parent); beat->setObjectName("RX3BeatFxBeat");
    ControlObject bpm(ConfigKey("[RX3Display]", "master_bpm"), false, false, false, 120);
    WRx3BeatFx panel(config(), effects.get(), &parent);
    parent.resize(1280, 100); panel.resize(1240, 60); parent.show(); panel.show();
    auto* pad = dynamic_cast<WRx3XPad*>(panel.findChild<QWidget*>("RX3XPadSlider"));
    ASSERT_TRUE(pad);
    const auto renderDirectory = qEnvironmentVariable("RX3_XPAD_RENDER_DIR");
    auto capture = [pad, renderDirectory](const QString& name) {
        if (!renderDirectory.isEmpty()) {
            QDir().mkpath(renderDirectory);
            EXPECT_TRUE(pad->grab().save(renderDirectory + "/" + name + ".png"));
        }
    };
    EXPECT_EQ(WRx3XPad::Layout::Empty, pad->presentation());
    QCoreApplication::processEvents();
    capture("empty-idle");
    load("org.mixxx.effects.echo");
    QCoreApplication::processEvents();
    EXPECT_EQ(WRx3XPad::Layout::Beats, pad->presentation());
    ASSERT_EQ(8, pad->cells().size());
    EXPECT_EQ("1/16", pad->cells()[0].label);
    EXPECT_EQ("4", pad->cells()[7].label);
    EXPECT_TRUE(pad->cells()[0].enabled); EXPECT_TRUE(pad->cells()[7].enabled);
    const auto before = WRx3BeatFx::parameterForId(slot, "delay_time")->getValue();
    QTest::mousePress(pad, Qt::LeftButton, Qt::NoModifier, QPoint(2, 20));
    QTest::mouseRelease(pad, Qt::LeftButton, Qt::NoModifier, QPoint(2, 20));
    EXPECT_EQ(0, enabled());
    EXPECT_DOUBLE_EQ(0.0625, WRx3BeatFx::parameterForId(slot, "delay_time")->getValue());
    EXPECT_NE(before, WRx3BeatFx::parameterForId(slot, "delay_time")->getValue());
    QTest::mousePress(pad, Qt::LeftButton, Qt::NoModifier, QPoint(pad->width() * 3 / 16, 20));
    EXPECT_EQ(1, enabled()); EXPECT_EQ("0.125 BEAT", readoutText(beat));
    capture("echo-pressed");
    QTest::mouseRelease(pad, Qt::LeftButton, Qt::NoModifier, QPoint(pad->width() * 3 / 16, 20));
    load("org.mixxx.effects.reverb");
    EXPECT_EQ(WRx3XPad::Layout::Continuous, pad->presentation());
    capture("reverb-idle");
    const auto cutoff = WRx3BeatFx::parameterForId(slot, "decay");
    QTest::mousePress(pad, Qt::LeftButton, Qt::NoModifier, QPoint(pad->width() / 4, 20));
    const double first = cutoff->getValue();
    QMouseEvent move(QEvent::MouseMove, QPointF(pad->width() * 3 / 4, 20),
            pad->mapToGlobal(QPoint(pad->width() * 3 / 4, 20)), Qt::NoButton,
            Qt::LeftButton, Qt::NoModifier);
    QCoreApplication::sendEvent(pad, &move);
    EXPECT_NE(first, cutoff->getValue());
    capture("reverb-pressed");
    QTest::mouseRelease(pad, Qt::LeftButton, Qt::NoModifier, QPoint(pad->width() * 3 / 4, 20));
    EXPECT_EQ(0, enabled());
    capture("reverb-released");
    load("org.mixxx.effects.flanger");
    EXPECT_EQ(WRx3XPad::Layout::Continuous, pad->presentation());
    load("org.mixxx.effects.phaser");
    EXPECT_EQ(WRx3XPad::Layout::Beats, pad->presentation());
}

TEST_F(Rx3BeatFxTest, PitchCellsSetSemitonesAndEffectChangeCancelsHeldPad) {
    QWidget parent;
    auto* beat = new WLabel(&parent); beat->setObjectName("RX3BeatFxBeat");
    WRx3BeatFx panel(config(), effects.get(), &parent);
    parent.resize(1280, 100); panel.resize(1240, 60); parent.show(); panel.show();
    auto* pad = dynamic_cast<WRx3XPad*>(panel.findChild<QWidget*>("RX3XPadSlider"));
    load("org.mixxx.effects.pitchshift");
    QCoreApplication::processEvents();
    EXPECT_EQ(WRx3XPad::Layout::Pitch, pad->presentation());
    ASSERT_EQ(7, pad->cells().size());
    EXPECT_EQ("-12", pad->cells().first().label); EXPECT_EQ("+12", pad->cells().last().label);
    QTest::mousePress(pad, Qt::LeftButton, Qt::NoModifier, QPoint(pad->width() * 9 / 14, 20));
    EXPECT_EQ(1, enabled()); EXPECT_EQ("5 ST", readoutText(beat));
    EXPECT_EQ(1, WRx3BeatFx::parameterForId(slot, "range")->getValue());
    EXPECT_NEAR(5.0 / 12, WRx3BeatFx::parameterForId(slot, "pitch")->getValue(), 0.00001);
    const auto renderDirectory = qEnvironmentVariable("RX3_XPAD_RENDER_DIR");
    if (!renderDirectory.isEmpty()) EXPECT_TRUE(pad->grab().save(renderDirectory + "/pitch-pressed.png"));
    QMouseEvent move(QEvent::MouseMove, QPointF(pad->width() * 3 / 14, 20),
            pad->mapToGlobal(QPoint(pad->width() * 3 / 14, 20)), Qt::NoButton,
            Qt::LeftButton, Qt::NoModifier);
    QCoreApplication::sendEvent(pad, &move);
    EXPECT_EQ("-7 ST", readoutText(beat));
    EXPECT_NEAR(-7.0 / 12, WRx3BeatFx::parameterForId(slot, "pitch")->getValue(), 0.00001);
    load("org.mixxx.effects.echo");
    EXPECT_FALSE(pad->isSliderDown()); EXPECT_EQ(0, enabled());
    EXPECT_EQ(WRx3XPad::Layout::Beats, pad->presentation());
}

TEST_F(Rx3BeatFxTest, EmptyBankSlotOpensMouseChooserAndRegistersWithoutActivation) {
    QWidget parent;
    WRx3BeatFx panel(config(), effects.get(), &parent);
    parent.resize(1280, 100); panel.resize(1240, 60); parent.show(); panel.show();
    QCoreApplication::processEvents();
    for (int index = 0; index < 4; ++index) EXPECT_TRUE(bank(panel, index)->isEnabled());
    QTest::mouseClick(bank(panel, 2), Qt::LeftButton);
    QCoreApplication::processEvents();
    auto* menu = panel.findChild<QMenu*>("RX3BankEffectMenu");
    ASSERT_TRUE(menu); ASSERT_TRUE(menu->isVisible());
    QAction* echo = nullptr;
    for (auto* action : menu->actions())
        if (action->data().toString().startsWith("org.mixxx.effects.echo ")) echo = action;
    ASSERT_TRUE(echo);
    const auto id = echo->data().toString();
    QTest::mouseClick(menu, Qt::LeftButton, Qt::NoModifier, menu->actionGeometry(echo).center());
    QCoreApplication::processEvents();
    EXPECT_EQ(id, panel.bankId(2)); EXPECT_EQ(id, slot->getManifest()->uniqueId());
    EXPECT_EQ(0, enabled());
    EXPECT_EQ(0, ControlObject::get(ConfigKey(slot->getGroup(), "enabled")));
    QTest::mouseClick(bank(panel, 2), Qt::LeftButton);
    EXPECT_EQ(1, enabled());
    slot->loadEffectWithDefaults(nullptr);
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(), "enabled"), 0);
    QTest::mouseClick(bank(panel, 0), Qt::LeftButton);
    QCoreApplication::processEvents();
    menu = panel.findChild<QMenu*>("RX3BankEffectMenu");
    ASSERT_TRUE(menu); menu->close(); QCoreApplication::processEvents();
    EXPECT_TRUE(panel.bankId(0).isEmpty()); EXPECT_EQ(0, enabled());
}

TEST_F(Rx3BeatFxTest, EveryEmptySlotOffersOnlyPerformanceEffectsEvenWithAnEffectSelected) {
    QWidget parent;
    WRx3BeatFx panel(config(), effects.get(), &parent);
    parent.resize(1280, 100); panel.resize(1240, 60); parent.show(); panel.show();
    const QStringList ids{"org.mixxx.effects.echo", "org.mixxx.effects.reverb",
            "org.mixxx.effects.flanger", "org.mixxx.effects.pitchshift"};
    for (int index = 0; index < 4; ++index) {
        QTest::mouseClick(bank(panel, index), Qt::LeftButton);
        QCoreApplication::processEvents();
        auto* menu = panel.findChild<QMenu*>("RX3BankEffectMenu");
        ASSERT_TRUE(menu); ASSERT_TRUE(menu->isVisible());
        EXPECT_EQ(8, menu->actions().size());
        for (auto* action : menu->actions()) {
            const auto manifest = effects->getBackendManager()->getManifestFromUniqueId(action->data().toString());
            ASSERT_TRUE(manifest);
            EXPECT_TRUE(isRx3BeatFx(manifest));
            EXPECT_FALSE(manifest->name().contains("Loudness"));
        }
        menu->close(); QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
        choose(panel, index, ids[index]);
        EXPECT_EQ(effects->getBackendManager()->getManifestFromUniqueId(ids[index])->uniqueId(), panel.bankId(index));
        EXPECT_EQ(0, enabled());
    }
    bank(panel, 0)->click();
    EXPECT_EQ(1, enabled());
    for (int index = 1; index < 4; ++index) EXPECT_NE(panel.bankId(0), panel.bankId(index));
}

TEST_F(Rx3BeatFxTest, RegisteringThePlayingEffectPreservesParametersAndActivation) {
    QWidget parent;
    WRx3BeatFx panel(config(), effects.get(), &parent);
    load("org.mixxx.effects.echo");
    ControlObject::set(ConfigKey(slot->getGroup(), "parameter1"), 1.5);
    slot->setEnabled(true);
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(), "enabled"), 1);
    choose(panel, 0, "org.mixxx.effects.echo");
    EXPECT_EQ(1, enabled());
    EXPECT_EQ(1, ControlObject::get(ConfigKey(slot->getGroup(), "enabled")));
    EXPECT_DOUBLE_EQ(1.5, WRx3BeatFx::parameterForId(slot, "delay_time")->getValue());
}

TEST_F(Rx3BeatFxTest, Rx3SelectorIsCuratedWithoutRestrictingOtherSkins) {
    effects->getVisibleEffectsList()->setList(effects->getBackendManager()->getManifests());
    QWidget parent;
    WEffectSelector rx3(&parent, effects.get()), generic(&parent, effects.get());
    rx3.setObjectName("RX3BeatFxSelector");
    SkinContext context(config(), QString()); QDomDocument node;
    ASSERT_TRUE(node.setContent(QStringLiteral("<EffectSelector><EffectUnit>1</EffectUnit><Effect>1</Effect></EffectSelector>")));
    rx3.setup(node.documentElement(), context); generic.setup(node.documentElement(), context);
    EXPECT_EQ(9, rx3.count()); // Eight processors plus the no-effect item.
    EXPECT_GT(generic.count(), rx3.count());
    for (int index = 1; index < rx3.count(); ++index)
        EXPECT_TRUE(isRx3BeatFx(effects->getBackendManager()->getManifestFromUniqueId(rx3.itemData(index).toString())));
}

TEST_F(Rx3BeatFxTest, OldUtilityFavoriteOpensChooserAndCanBeRepairedIndependently) {
    const auto utility = effects->getBackendManager()->getManifestFromUniqueId("org.mixxx.effects.loudnesscontour");
    ASSERT_TRUE(utility);
    config()->setValue(ConfigKey("[RX3BeatFxBank]", "slot1"), utility->uniqueId());
    config()->setValue(ConfigKey("[RX3BeatFxBank]", "slot2"), utility->uniqueId());
    QWidget parent;
    WRx3BeatFx panel(config(), effects.get(), &parent);
    EXPECT_TRUE(bank(panel, 0)->text().isEmpty());
    EXPECT_TRUE(bank(panel, 0)->property("empty").toBool());
    EXPECT_EQ(utility->uniqueId(), panel.bankId(0));
    choose(panel, 0, "org.mixxx.effects.reverb");
    EXPECT_EQ("REVERB", bank(panel, 0)->text());
    EXPECT_EQ(utility->uniqueId(), panel.bankId(1));
    EXPECT_TRUE(bank(panel, 1)->text().isEmpty());
    EXPECT_TRUE(bank(panel, 1)->property("empty").toBool());
    EXPECT_EQ(0, enabled());
}

TEST_F(Rx3BeatFxTest, SelectedFavoriteAndBeatOutlineSurviveMomentaryXPadRelease) {
    QWidget parent;
    WRx3BeatFx panel(config(), effects.get(), &parent);
    parent.resize(1280, 100); panel.resize(1240, 60);
    choose(panel, 0, "org.mixxx.effects.echo");
    choose(panel, 1, "org.mixxx.effects.reverb");
    bank(panel, 0)->click();
    const auto echoId = panel.bankId(0);
    auto* pad = dynamic_cast<WRx3XPad*>(panel.findChild<QWidget*>("RX3XPadSlider"));
    ASSERT_TRUE(pad);
    const QPoint halfBeat(pad->width() * 7 / 16, 20);
    QTest::mousePress(pad, Qt::LeftButton, Qt::NoModifier, halfBeat);
    EXPECT_TRUE(bank(panel, 0)->property("selected").toBool());
    EXPECT_FALSE(bank(panel, 1)->property("selected").toBool());
    QTest::mouseRelease(pad, Qt::LeftButton, Qt::NoModifier, halfBeat);
    EXPECT_EQ(0, enabled()); // Momentary activation ends; selection remains.
    EXPECT_EQ(echoId, slot->getManifest()->uniqueId());
    EXPECT_TRUE(bank(panel, 0)->property("selected").toBool());
    EXPECT_FALSE(bank(panel, 1)->property("selected").toBool());
    EXPECT_DOUBLE_EQ(0.5, WRx3BeatFx::parameterForId(slot, "delay_time")->getValue());
    const auto image = pad->grab().toImage();
    const qreal ratio = image.devicePixelRatio();
    const auto color = [&](int x, int y) {
        return image.pixelColor(qRound(x * ratio), qRound(y * ratio));
    };
    EXPECT_EQ(QColor(Qt::white), color(halfBeat.x(), 1));
    EXPECT_NE(QColor(Qt::white), color(halfBeat.x(), 2));
    EXPECT_NE(QColor(Qt::white), color(pad->width() / 16, 1));
    const auto directory = qEnvironmentVariable("RX3_XPAD_RENDER_DIR");
    if (!directory.isEmpty()) EXPECT_TRUE(image.save(directory + "/echo-half-selected-released.png"));
    QTest::mousePress(pad, Qt::LeftButton, Qt::NoModifier, halfBeat);
    QTest::mouseRelease(pad, Qt::LeftButton, Qt::NoModifier, halfBeat);
    EXPECT_TRUE(bank(panel, 0)->property("selected").toBool());
    bank(panel, 1)->click();
    EXPECT_FALSE(bank(panel, 0)->property("selected").toBool());
    EXPECT_TRUE(bank(panel, 1)->property("selected").toBool());
}

TEST_F(Rx3BeatFxTest, BankReloadAndSelectorDiscardUnsafeInheritedMetaOnlyForNewEffects) {
    QWidget parent;
    WRx3BeatFx panel(config(),effects.get(),&parent);
    choose(panel,0,"org.mixxx.effects.filter");
    choose(panel,1,"org.mixxx.effects.reverb");
    choose(panel,2,"org.mixxx.effects.tremolo");
    for(double meta:{0.0,0.5,1.0}) {
        load("org.mixxx.effects.echo");slot->setMetaParameter(meta,true);
        panel.recallBank(0);
        EXPECT_DOUBLE_EQ(22050,rx3FxParameter(slot,"lpf")->getValue());
        EXPECT_DOUBLE_EQ(13,rx3FxParameter(slot,"hpf")->getValue());
        panel.recallBank(1);
        EXPECT_DOUBLE_EQ(1,rx3FxParameter(slot,"send_amount")->getValue());
        panel.recallBank(2);
        EXPECT_DOUBLE_EQ(1,rx3FxParameter(slot,"depth")->getValue());
    }
    EXPECT_DOUBLE_EQ(0.5,ControlObject::get(ConfigKey(WRx3BeatFx::unitGroup(),"mix")));
    panel.setAmount(0.7);EXPECT_DOUBLE_EQ(0.7,ControlObject::get(ConfigKey(WRx3BeatFx::unitGroup(),"mix")));
    WEffectSelector selector(&parent,effects.get());selector.setObjectName("RX3BeatFxSelector");
    SkinContext context(config(),QString());QDomDocument node;
    ASSERT_TRUE(node.setContent(QStringLiteral("<EffectSelector><EffectUnit>1</EffectUnit><Effect>1</Effect></EffectSelector>")));
    selector.setup(node.documentElement(),context);
    slot->setMetaParameter(0,true);
    const auto filter=effects->getBackendManager()->getManifestFromUniqueId("org.mixxx.effects.filter");
    const int index=selector.findData(filter->uniqueId());ASSERT_GT(index,0);
    selector.activated(index);
    EXPECT_EQ(0,enabled());EXPECT_DOUBLE_EQ(22050,rx3FxParameter(slot,"lpf")->getValue());
}

TEST_F(Rx3BeatFxTest, LongBankPressReplacesRegistrationWithoutReleaseRecall) {
    QWidget parent;WRx3BeatFx panel(config(),effects.get(),&parent);
    choose(panel,0,"org.mixxx.effects.echo");
    panel.setActive(false);
    QTest::mousePress(bank(panel,0),Qt::LeftButton);
    QTest::qWait(700);
    auto* menu=panel.findChild<QMenu*>("RX3BankEffectMenu");ASSERT_TRUE(menu);ASSERT_TRUE(menu->isVisible());
    QAction* replacement=nullptr;
    for(auto* action:menu->actions()) if(action->data().toString().startsWith("org.mixxx.effects.reverb ")) replacement=action;
    ASSERT_TRUE(replacement);
    QTest::mouseClick(menu,Qt::LeftButton,Qt::NoModifier,menu->actionGeometry(replacement).center());
    QTest::mouseRelease(bank(panel,0),Qt::LeftButton);
    EXPECT_EQ("REVERB",bank(panel,0)->text());EXPECT_EQ(0,enabled());
    panel.recallBank(0);EXPECT_EQ(1,enabled());
}

TEST_F(Rx3BeatFxTest, CommonControllerCommandsSupportBanksAmountAndExactPadPeriods) {
    QWidget parent;WRx3BeatFx panel(config(),effects.get(),&parent);
    const auto echo=effects->getBackendManager()->getManifestFromUniqueId("org.mixxx.effects.echo");
    panel.selectEffect(echo,false);
    ControlObject::set(ConfigKey("[RX3BeatFx]","bank_store"),2);
    EXPECT_EQ(echo->uniqueId(),panel.bankId(1));
    ControlObject::set(ConfigKey("[RX3BeatFx]","bank_recall"),2);EXPECT_EQ(1,enabled());
    ControlObject::set(ConfigKey("[RX3BeatFx]","amount"),0.6);EXPECT_DOUBLE_EQ(0.6,panel.amount());
    ControlObject::set(ConfigKey("[RX3BeatFx]","xpad_position"),0.001);
    ControlObject::set(ConfigKey("[RX3BeatFx]","xpad_hold"),1);
    EXPECT_EQ(1,enabled());EXPECT_DOUBLE_EQ(0.0625,rx3FxParameter(slot,"delay_time")->getValue());
    EXPECT_EQ(1,rx3FxParameter(slot,"rx3_exact_time")->getValue());
    ControlObject::set(ConfigKey("[RX3BeatFx]","xpad_hold"),0);EXPECT_EQ(0,enabled());
    ControlObject::set(ConfigKey("[RX3BeatFx]","bank_clear"),2);EXPECT_TRUE(panel.bankId(1).isEmpty());
    panel.selectEffect(effects->getBackendManager()->getManifestFromUniqueId("org.mixxx.effects.tremolo"),false);
    auto* pad=dynamic_cast<WRx3XPad*>(panel.findChild<QWidget*>("RX3XPadSlider"));
    EXPECT_TRUE(pad->cells()[0].enabled);EXPECT_TRUE(pad->cells()[4].enabled);
    panel.positionPad(4.5/8);EXPECT_NEAR(4.0/3,rx3FxParameter(slot,"rate")->getValue(),1e-9);
    panel.selectEffect(effects->getBackendManager()->getManifestFromUniqueId("org.mixxx.effects.phaser"),false);
    panel.positionPad(4.5/8);EXPECT_DOUBLE_EQ(0.75,rx3FxParameter(slot,"lfo_period")->getValue());
}

TEST_F(Rx3BeatFxTest, RenderedFilterRecallKeepsAudibleAudioAtEveryInheritedMetaPosition) {
    QWidget parent;WRx3BeatFx panel(config(),effects.get(),&parent);
    const auto filter=effects->getBackendManager()->getManifestFromUniqueId("org.mixxx.effects.filter");
    for(int sampleRate:{44100,48000,96000}) for(double meta:{0.0,0.5,1.0}) {
        load("org.mixxx.effects.echo");slot->setMetaParameter(meta,true);
        panel.selectEffect(filter,true);
        const auto audio=renderFx<FilterEffect,FilterGroupState>(slot,sampleRate,sampleRate/4,{},[sampleRate](int frame){return 0.25*std::sin(frame*2*3.141592653589793*1000/sampleRate);});
        double energy=0;for(auto value:audio) {ASSERT_TRUE(std::isfinite(value));energy+=value*value;}
        EXPECT_NEAR(std::sqrt(energy/audio.size()),0.25/std::sqrt(2.0),0.002);
    }
}

TEST_F(Rx3BeatFxTest, RenderedReverbXPadProducesWetAudioAndDecayTail) {
    QWidget parent;WRx3BeatFx panel(config(),effects.get(),&parent);
    panel.selectEffect(effects->getBackendManager()->getManifestFromUniqueId("org.mixxx.effects.reverb"),false);
    panel.positionPad(0.75);
    for(int sampleRate:{44100,48000}) {
        const auto audio=renderFx<ReverbEffect,ReverbGroupState>(slot,sampleRate,2*sampleRate,{},[sampleRate](int frame){return frame<sampleRate/5?0.25*std::sin(frame*2*3.141592653589793*1000/sampleRate):0;});
        double tail=0;for(int i=sampleRate;i<int(audio.size());++i) {ASSERT_TRUE(std::isfinite(audio[i]));tail+=audio[i]*audio[i];}
        EXPECT_GT(tail,0.01);
    }
}

TEST_F(Rx3BeatFxTest, RenderedEchoFirstRepeatMatchesExactPadTimeIncludingFourSlowBeats) {
    QWidget parent;WRx3BeatFx panel(config(),effects.get(),&parent);
    panel.selectEffect(effects->getBackendManager()->getManifestFromUniqueId("org.mixxx.effects.echo"),false);
    for(int sampleRate:{44100,48000}) for(const auto& setting:QList<QPair<double,double>>{{0.0625,120},{0.75,128},{4,40}}) {
        rx3SetFxParameter(slot,"delay_time",setting.first);
        rx3SetFxParameter(slot,"rx3_exact_time",1);rx3SetFxParameter(slot,"triplet",1);
        rx3SetFxParameter(slot,"feedback_amount",0);
        GroupFeatureState features;features.beat_length=GroupFeatureBeatLength{60/setting.second,1};
        const int delay=int(setting.first*60/setting.second*sampleRate);
        const int impulse=1024;
        const auto audio=renderFx<EchoEffect,EchoGroupState>(slot,sampleRate,delay+impulse+512,features,[](int frame){return frame==impulse?0.5:0;});
        EXPECT_NEAR(audio[2*(impulse+delay)],0.5,0.002) << setting.first << " beats @ " << setting.second;
        double before=0;for(int i=0;i<2*(impulse+delay);++i) before+=std::abs(audio[i]);
        EXPECT_LT(before,0.001);
    }
}

TEST_F(Rx3BeatFxTest, RenderedTremoloModulatesAtExactSixteenthAndThreeQuarterPeriods) {
    QWidget parent;WRx3BeatFx panel(config(),effects.get(),&parent);
    panel.selectEffect(effects->getBackendManager()->getManifestFromUniqueId("org.mixxx.effects.tremolo"),false);
    for(double beatPeriod:{0.0625,0.75}) {
        rx3SetFxParameter(slot,"rate",1/beatPeriod);rx3SetFxParameter(slot,"rx3_exact_time",1);
        rx3SetFxParameter(slot,"quantize",1);rx3SetFxParameter(slot,"triplet",1);
        GroupFeatureState features;features.beat_length=GroupFeatureBeatLength{0.5,1};
        const int sampleRate=48000,period=int(sampleRate*0.5*beatPeriod);
        const auto audio=renderFx<TremoloEffect,TremoloState>(slot,sampleRate,period*6+4096,features,[](int){return 0.5;});
        double minimum=1,maximum=0,error=0;const int start=period*4;
        for(int i=start;i<start+period;++i) {
            minimum=std::min(minimum,double(audio[2*i]));maximum=std::max(maximum,double(audio[2*i]));
            error+=std::abs(audio[2*i]-audio[2*(i+period)]);
        }
        EXPECT_GT(maximum-minimum,0.05);EXPECT_LT(error/period,0.001);
    }
}


TEST_F(Rx3BeatFxTest, EngineChainUsesManualTempoForEchoInsteadOfDeckTempo) {
    QWidget parent;WRx3BeatFx panel(config(),effects.get(),&parent);
    panel.selectEffect(effects->getBackendManager()->getManifestFromUniqueId("org.mixxx.effects.echo"),false);
    rx3SetFxParameter(slot,"delay_time",0.5);rx3SetFxParameter(slot,"rx3_exact_time",1);
    rx3SetFxParameter(slot,"feedback_amount",0);
    panel.setAmount(1);
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(),"group_[MasterOutput]_enable"),1);
    ControlObject::set(ConfigKey("[RX3BeatFx]","bpm_mode"),1);
    ControlObject::set(ConfigKey("[RX3BeatFx]","bpm_manual"),60);
    ControlObject::set(ConfigKey("[RX3BeatFx]","xpad_hold"),1);
    const auto handle=factory->getOrCreateHandle("[MasterOutput]");
    auto* engine=effects->getEngineEffectsManager();
    GroupFeatureState features;features.beat_length=GroupFeatureBeatLength{0.5,1}; // Deck: 120 BPM.
    mixxx::SampleBuffer buffer(512);
    std::vector<CSAMPLE> audio;
    for(int offset=0;offset<26000;offset+=256) {
        SampleUtil::clear(buffer.data(),512);
        if(offset==1024) buffer[0]=buffer[1]=0.5;
        features.beat_fraction_buffer_end=std::fmod((offset+256.0)/48000/0.5,1.0);
        engine->onCallbackStart();
        engine->processPostFaderInPlace(handle,handle,buffer.data(),512,mixxx::audio::SampleRate(48000),features);
        audio.insert(audio.end(),buffer.data(),buffer.data()+512);
    }
    // Manual 60 BPM makes 1/2 beat 500 ms; the supplied deck tempo would give 250 ms.
    EXPECT_NEAR(audio[2*(1024+24000)],0.5,0.002);
    EXPECT_NEAR(audio[2*(1024+12000)],0,0.002);
}


TEST_F(Rx3BeatFxTest, EngineChainAutoClockUsesDisplayedBpmWithoutDeckMetadata) {
    QWidget parent;WRx3BeatFx panel(config(),effects.get(),&parent);
    panel.selectEffect(effects->getBackendManager()->getManifestFromUniqueId("org.mixxx.effects.echo"),true);
    rx3SetFxParameter(slot,"delay_time",0.5);rx3SetFxParameter(slot,"rx3_exact_time",1);
    rx3SetFxParameter(slot,"feedback_amount",0);panel.setAmount(1);
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(),"group_[MasterOutput]_enable"),1);
    ControlObject::set(ConfigKey("[RX3BeatFx]","bpm"),120);
    const auto handle=factory->getOrCreateHandle("[MasterOutput]");
    auto* engine=effects->getEngineEffectsManager();
    mixxx::SampleBuffer buffer(512);std::vector<CSAMPLE> audio;
    for(int offset=0;offset<14000;offset+=256) {
        SampleUtil::clear(buffer.data(),512);
        if(offset==1024) buffer[0]=buffer[1]=0.5;
        engine->onCallbackStart();
        engine->processPostFaderInPlace(handle,handle,buffer.data(),512,mixxx::audio::SampleRate(48000),{});
        audio.insert(audio.end(),buffer.data(),buffer.data()+512);
    }
    EXPECT_NEAR(audio[2*(1024+12000)],0.5,0.002);
}

TEST_F(Rx3BeatFxTest, CraniumStartsWithPreparedReverbFilterAndBothDeckToggles) {
    auto controls=craniumDecks();
    ControlObject pitchEngine(ConfigKey("[App]","keylock_engine"),false,false,false,2);
    config()->setValue(ConfigKey("[Master]","keylock_engine"),2);
    QWidget parent;WRx3BeatFx panel(config(),effects.get(),&parent);panel.hide();
    load("org.mixxx.effects.echo");
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(),"mix"),0.37);
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(),"group_[Master]_enable"),0);
    ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(),"group_[Channel2]_enable"),1);
    ASSERT_TRUE(initializeCraniumPerformance(config(),effects.get()));
#if defined(Q_OS_LINUX) && defined(Q_PROCESSOR_ARM_64) && defined(__RUBBERBAND__)
    EXPECT_EQ(1,pitchEngine.get());
    EXPECT_EQ(1,config()->getValue<double>(ConfigKey("[Master]","keylock_engine")));
#endif
    ASSERT_TRUE(slot->isLoaded());EXPECT_EQ("org.mixxx.effects.reverb",slot->id());
    EXPECT_EQ(0,enabled());EXPECT_EQ(0,ControlObject::get(ConfigKey(slot->getGroup(),"enabled")));
    EXPECT_DOUBLE_EQ(.37,ControlObject::get(ConfigKey(WRx3BeatFx::unitGroup(),"mix")));
    EXPECT_EQ(1,ControlObject::get(ConfigKey(WRx3BeatFx::unitGroup(),"group_[Channel2]_enable")));
    for (int deck=1;deck<=2;++deck) {
        const auto group=QString("[Channel%1]").arg(deck);
        EXPECT_EQ(1,ControlObject::get(ConfigKey(group,"keylock")));
        EXPECT_EQ(1,ControlObject::get(ConfigKey(group,"quantize")));
        EXPECT_EQ(1,ControlObject::get(ConfigKey(group,"rx3_quantize_beats")));
        const auto quick=effects->getQuickEffectChain(group);
        ASSERT_TRUE(quick);EXPECT_EQ(CraniumColorFilterEffect::getId(),quick->getEffectSlot(0)->id());
        EXPECT_DOUBLE_EQ(.5,quick->getSuperParameter());
        EXPECT_EQ(1,ControlObject::get(ConfigKey(quick->group(),"enabled")));
        EXPECT_EQ(1,ControlObject::get(ConfigKey(quick->getEffectSlot(0)->getGroup(),"enabled")));
    }
    ControlObject::set(ConfigKey("[RX3BeatFx]","toggle"),1);
    ControlObject::set(ConfigKey("[RX3BeatFx]","toggle"),0);
    EXPECT_EQ(1,enabled());EXPECT_EQ(1,ControlObject::get(ConfigKey(slot->getGroup(),"enabled")));
}

TEST_F(Rx3BeatFxTest, CraniumRebuildDoesNotResetLiveEffectsOrDeckToggles) {
    struct UiServicesScope {
        UiServicesScope() { WaveformWidgetFactory::createInstance(); }
        ~UiServicesScope() { WaveformWidgetFactory::destroy(); }
    } uiServices;
    auto controls=craniumDecks();
    config()->setValue(ConfigKey("[RX3Settings]","quantize_beat"),0.5);
    ASSERT_TRUE(initializeCraniumPerformance(config(),effects.get()));
    EXPECT_DOUBLE_EQ(.5,ControlObject::get(ConfigKey("[Channel1]","rx3_quantize_beats")));
    ControlObject::set(ConfigKey("[Channel1]","quantize"),0);
    ControlObject::set(ConfigKey("[Channel2]","keylock"),0);
    config()->setValue(ConfigKey("[RX3Settings]","quantize1"),1);
    config()->setValue(ConfigKey("[RX3Settings]","quantize2"),0);
    QWidget canvas;
    auto* navigation=new QWidget(&canvas);
    navigation->setObjectName("CraniumTouchNavigation");
    // Rebuilding Settings must not restore stale saved values over live buttons.
    WRx3Shortcut shortcut(config(),effects.get(),&canvas);
    load("org.mixxx.effects.echo");
    EXPECT_FALSE(initializeCraniumPerformance(config(),effects.get()));
    EXPECT_EQ("org.mixxx.effects.echo",slot->id());
    EXPECT_EQ(0,ControlObject::get(ConfigKey("[Channel1]","quantize")));
    EXPECT_EQ(1,ControlObject::get(ConfigKey("[Channel2]","quantize")));
    EXPECT_EQ(0,ControlObject::get(ConfigKey("[Channel2]","keylock")));
    EXPECT_EQ(1,ControlObject::get(ConfigKey("[Channel1]","keylock")));
}

TEST_F(Rx3BeatFxTest, CraniumRejectsInvalidSavedQuantizeIntervalAndSelectsMasterIfUnrouted) {
    auto controls=craniumDecks();
    config()->setValue(ConfigKey("[RX3Settings]","quantize_beat"),9.0);
    for(const auto& group : {"[Master]","[Channel1]","[Channel2]"})
        ControlObject::set(ConfigKey(WRx3BeatFx::unitGroup(),QString("group_%1_enable").arg(group)),0);
    ASSERT_TRUE(initializeCraniumPerformance(config(),effects.get()));
    EXPECT_EQ(1,ControlObject::get(ConfigKey("[Channel1]","rx3_quantize_beats")));
    EXPECT_EQ(1,ControlObject::get(ConfigKey(WRx3BeatFx::unitGroup(),"group_[Master]_enable")));
}

TEST_F(Rx3BeatFxTest, HiddenBindingsProcessEveryControllerThreadPressInStableOrder) {
    auto controls=craniumDecks();
    QWidget parent;WRx3BeatFx panel(config(),effects.get(),&parent);panel.hide();
    ASSERT_TRUE(initializeCraniumPerformance(config(),effects.get()));
    const auto list=rx3BeatFxManifests(effects->getBackendManager());ASSERT_EQ(8,list.size());
    EXPECT_EQ("org.mixxx.effects.reverb",list[0]->id());EXPECT_EQ("org.mixxx.effects.echo",list[1]->id());
    int transitions=0;
    QObject::connect(slot.data(),&EffectSlot::effectChanged,&parent,[&]{if(slot->isLoaded())++transitions;});
    auto* worker=QThread::create([]{
        ControlProxy next("[RX3BeatFx]","select_next");
        ControlProxy beat("[RX3BeatFx]","step");
        for(int press=0;press<103;++press) {
            next.set(1);next.set(0);
            if(press%3==0){beat.set(1);beat.set(0);}
        }
    });
    worker->start();ASSERT_TRUE(worker->wait(5000));delete worker;
    QCoreApplication::processEvents();
    EXPECT_EQ(103,transitions);
    EXPECT_EQ(list[103%8]->id(),slot->id());
    EXPECT_EQ(0,enabled());
    EXPECT_FALSE(panel.isVisible());
}

TEST_F(Rx3BeatFxTest, CraniumColorKnobFeedsRealLowAndHighPassProcessors) {
    auto controls=craniumDecks();ASSERT_TRUE(initializeCraniumPerformance(config(),effects.get()));
    const auto quick=effects->getQuickEffectChain("[Channel1]");
    const auto filter=quick->getEffectSlot(0);
    const auto rms=[](const std::vector<CSAMPLE>& samples){double energy=0;for(size_t i=4096;i<samples.size();++i)energy+=samples[i]*samples[i];return std::sqrt(energy/(samples.size()-4096));};
    const auto tone=[](double hz){return [hz](int frame){return CSAMPLE(.25*std::sin(2*M_PI*hz*frame/48000));};};
    GroupFeatureState features;
    quick->setSuperParameter(.25,true);
    const auto lowPass=rms(renderFx<CraniumColorFilterEffect,FilterGroupState>(filter,48000,8192,features,tone(100)));
    const auto blockedHigh=rms(renderFx<CraniumColorFilterEffect,FilterGroupState>(filter,48000,8192,features,tone(5000)));
    EXPECT_GT(lowPass,blockedHigh*3);
    quick->setSuperParameter(.75,true);
    const auto highPass=rms(renderFx<CraniumColorFilterEffect,FilterGroupState>(filter,48000,8192,features,tone(5000)));
    const auto blockedLow=rms(renderFx<CraniumColorFilterEffect,FilterGroupState>(filter,48000,8192,features,tone(100)));
    EXPECT_GT(highPass,blockedLow*3);
    quick->setSuperParameter(.5,true);
    EXPECT_NEAR(22050,rx3FxParameter(filter,"lpf")->getValue(),1);
    EXPECT_NEAR(13,rx3FxParameter(filter,"hpf")->getValue(),1);
}

#include "engine/enginepregain.h"
#include "engine/craniumoutputlimiter.h"
#include "engine/enginevumeter.h"
#include "effects/backends/builtin/biquadfullkilleqeffect.h"
TEST_F(Rx3BeatFxTest, CraniumUnityTrimRetainsLevelAndBoostedTwoDeckMixIsProtected) {
    ControlObject protection(ConfigKey("[App]","cranium_audio_protection"),false,false,false,1);
    ControlObject passthrough(ConfigKey("[Channel1]","passthrough"),false,false,false,0);
    EnginePregain pregain("[Channel1]");pregain.setSpeedAndScratching(1,false);
    ControlObject::set(ConfigKey("[Channel1]","pregain"),1);
    ControlObject::set(ConfigKey("[ReplayGain]","ReplayGainEnabled"),0);
    std::vector<float> warm(512,0);pregain.process(warm.data(),warm.size());
    std::vector<float> input(16384);for(int i=0;i<8192;++i)input[2*i]=input[2*i+1]=.98f*std::sin(2*3.14159265*60*i/48000);
    const auto original=input;pregain.process(input.data(),input.size());
    for(size_t i=0;i<input.size();++i)EXPECT_FLOAT_EQ(original[i],input[i]);
    load("org.mixxx.effects.biquadfullkilleq");
    rx3FxParameter(slot,"low")->setValue(2); // logarithmic EQ: 3/4 = +6 dB
    rx3FxParameter(slot,"mid")->setValue(1);rx3FxParameter(slot,"high")->setValue(1);
    GroupFeatureState features;
    auto eq=renderFx<BiquadFullKillEQEffect,BiquadFullKillEQEffectGroupState>(slot,48000,8192,features,[&](int i){return input[2*i];});
    for(auto& value:eq)value*=2; // worst-case aligned two-deck overlap, no crossfader attenuation
    CraniumOutputLimiter limiter;limiter.process(eq.data(),8192,48000);
    EXPECT_LT(limiter.minimumGain(),.5f);
    for(float value:eq)EXPECT_LE(std::abs(value),CraniumOutputLimiter::kCeiling+1e-6);
}
TEST_F(Rx3BeatFxTest, CraniumPeakMeterReportsTrueAmplitudeInsteadOfEarlySaturatedVuScale) {
    ControlObject protection(ConfigKey("[App]","cranium_audio_protection"),false,false,false,1);
    ControlObject sampleRate(ConfigKey("[App]","samplerate"),false,false,false,48000);
    EngineVuMeter meter("[TestCraniumMeter]");std::vector<float> signal(4096,.25f);meter.process(signal.data(),signal.size());
    EXPECT_TRUE(std::all_of(signal.begin(),signal.end(),[](float value){return value==.25f;}));
    EXPECT_NEAR(.25,ControlObject::get(ConfigKey("[TestCraniumMeter]","cranium_peak")),1e-6);
    EXPECT_EQ(0,ControlObject::get(ConfigKey("[TestCraniumMeter]","peak_indicator")));
    std::fill(signal.begin(),signal.end(),1.1f);meter.process(signal.data(),signal.size());
    EXPECT_TRUE(std::all_of(signal.begin(),signal.end(),[](float value){return value==1.1f;}));
    EXPECT_NEAR(1.1,ControlObject::get(ConfigKey("[TestCraniumMeter]","cranium_peak")),1e-6);
    EXPECT_EQ(1,ControlObject::get(ConfigKey("[TestCraniumMeter]","peak_indicator")));
}

TEST_F(Rx3BeatFxTest, ColorFilterEndpointsKeepBassAndTrebleWithGradualTwelveDbRolloff) {
    auto controls=craniumDecks();ASSERT_TRUE(initializeCraniumPerformance(config(),effects.get()));
    const auto quick=effects->getQuickEffectChain("[Channel1]");
    const auto filter=quick->getEffectSlot(0);
    const auto gain=[&](int rate,double hz) {
        const auto tone=[=](int frame){return CSAMPLE(.25*std::sin(2*M_PI*hz*frame/rate));};
        const auto output=renderFx<CraniumColorFilterEffect,FilterGroupState>(filter,rate,rate,{},tone);
        double inputEnergy=0,outputEnergy=0;
        for(size_t i=rate/5;i<output.size()/2;++i) {
            const double input=tone(int(i));
            inputEnergy+=input*input;outputEnergy+=double(output[2*i])*output[2*i];
        }
        return std::sqrt(outputEnergy/inputEnergy);
    };
    for(int rate:{44100,48000,96000}) {
        quick->setSuperParameter(0,true);
        EXPECT_DOUBLE_EQ(80,rx3FxParameter(filter,"lpf")->getValue());
        EXPECT_DOUBLE_EQ(13,rx3FxParameter(filter,"hpf")->getValue());
        EXPECT_GT(gain(rate,40),.90);
        EXPECT_NEAR(std::sqrt(.5),gain(rate,80),.025);
        EXPECT_GT(gain(rate,160),.15); // Gradual rolloff, not brickwall removal.
        EXPECT_LT(gain(rate,160),.30);
        EXPECT_LT(gain(rate,1000),.02);
        quick->setSuperParameter(1,true);
        EXPECT_DOUBLE_EQ(8000,rx3FxParameter(filter,"hpf")->getValue());
        EXPECT_DOUBLE_EQ(22050,rx3FxParameter(filter,"lpf")->getValue());
        EXPECT_GT(gain(rate,12000),.85);
        EXPECT_NEAR(std::sqrt(.5),gain(rate,8000),.025);
        EXPECT_GT(gain(rate,4000),.05);
        EXPECT_LT(gain(rate,4000),.30);
        EXPECT_LT(gain(rate,200),.005);
        quick->setSuperParameter(.5,true);
        for(double hz:{40,1000,12000})EXPECT_NEAR(1,gain(rate,hz),1e-6);
    }
}

TEST_F(Rx3BeatFxTest, ColorFilterWholeKnobSweepIsMonotonicAndPreservesOtherDeckAndBeatFilter) {
    auto controls=craniumDecks();ASSERT_TRUE(initializeCraniumPerformance(config(),effects.get()));
    const auto first=effects->getQuickEffectChain("[Channel1]");
    const auto second=effects->getQuickEffectChain("[Channel2]");
    const auto filter=first->getEffectSlot(0);
    double previousLow=80,previousHigh=13;
    for(int i=0;i<=1024;++i) {
        first->setSuperParameter(i/1024.0,true);
        const double low=rx3FxParameter(filter,"lpf")->getValue();
        const double high=rx3FxParameter(filter,"hpf")->getValue();
        EXPECT_GE(low,previousLow);EXPECT_GE(high,previousHigh);
        EXPECT_GE(low,80);EXPECT_LE(high,8000);
        if(i<=512){EXPECT_EQ(13,high);}else{EXPECT_EQ(22050,low);}
        EXPECT_DOUBLE_EQ(.5,second->getSuperParameter());
        previousLow=low;previousHigh=high;
    }
    const auto original=effects->getBackendManager()->getManifestFromUniqueId(FilterEffect::getId());
    load(FilterEffect::getId());
    slot->setMetaParameter(0,true);
    EXPECT_DOUBLE_EQ(13,rx3FxParameter(slot,"lpf")->getValue());
    slot->setMetaParameter(1,true);
    EXPECT_DOUBLE_EQ(22050,rx3FxParameter(slot,"hpf")->getValue());
    EXPECT_TRUE(original); // Generic/Beat FX filter still has its full range.
}

TEST_F(Rx3BeatFxTest, RealColorEffectChainHasNoDryLeakAtEndsAndCenterIsUnchanged) {
    auto controls=craniumDecks();ASSERT_TRUE(initializeCraniumPerformance(config(),effects.get()));
    const auto quick=effects->getQuickEffectChain("[Channel1]");
    const auto input=factory->getOrCreateHandle("[Channel1]");
    const auto output=factory->getOrCreateHandle("[MasterOutput]");
    auto* engine=effects->getEngineEffectsManager();
    const auto source=[](int frame){return CSAMPLE(.15*std::sin(2*M_PI*40*frame/48000)+.15*std::sin(2*M_PI*12000*frame/48000));};
    for(double position:{0.0,0.5,1.0}) {
        quick->setSuperParameter(position,true);
        mixxx::SampleBuffer buffer(512);double error=0,lowSin=0,lowCos=0,highSin=0,highCos=0;int count=0;
        for(int offset=0;offset<48000;offset+=256) {
            for(int i=0;i<256;++i)buffer[2*i]=buffer[2*i+1]=source(offset+i);
            engine->onCallbackStart();
            engine->processPostFaderInPlace(input,output,buffer.data(),512,mixxx::audio::SampleRate(48000),{});
            if(offset<12000)continue;
            for(int i=0;i<256;++i) {
                const int frame=offset+i;const double value=buffer[2*i];
                const double delta=value-source(frame);error+=delta*delta;
                lowSin+=value*std::sin(2*M_PI*40*frame/48000);lowCos+=value*std::cos(2*M_PI*40*frame/48000);
                highSin+=value*std::sin(2*M_PI*12000*frame/48000);highCos+=value*std::cos(2*M_PI*12000*frame/48000);
                EXPECT_FLOAT_EQ(buffer[2*i],buffer[2*i+1]);++count;
            }
        }
        const double low=2*std::hypot(lowSin,lowCos)/count,high=2*std::hypot(highSin,highCos)/count;
        if(position==0){EXPECT_GT(low,.13);EXPECT_LT(high,.001);}
        if(position==1){EXPECT_GT(high,.12);EXPECT_LT(low,.001);}
        if(position==.5){EXPECT_LT(std::sqrt(error/count),1e-6);}
    }
}

TEST_F(Rx3BeatFxTest, NeutralTrimAndEqPreserveOutputLevelAndUnalteredPeakMeasurements) {
    ControlObject protection(ConfigKey("[App]","cranium_audio_protection"),false,false,false,1);
    ControlObject passthrough(ConfigKey("[Channel1]","passthrough"),false,false,false,0);
    ControlObject sampleRate(ConfigKey("[App]","samplerate"),false,false,false,48000);
    EnginePregain pregain("[Channel1]");pregain.setSpeedAndScratching(1,false);
    ControlObject::set(ConfigKey("[Channel1]","pregain"),1);
    ControlObject::set(ConfigKey("[ReplayGain]","ReplayGainEnabled"),0);
    std::vector<float> warm(512,0);pregain.process(warm.data(),warm.size());
    const auto source=[](int frame){return CSAMPLE(.18*std::sin(2*M_PI*60*frame/48000)+.12*std::sin(2*M_PI*1000*frame/48000)+.08*std::sin(2*M_PI*8000*frame/48000));};
    constexpr int frames=48128;
    std::vector<float> input(frames*2);for(int i=0;i<frames;++i)input[2*i]=input[2*i+1]=source(i);
    const auto original=input;pregain.process(input.data(),input.size());
    EXPECT_EQ(original,input);
    ControlObject::set(ConfigKey(kMixerProfile,kLowEqFrequency),250);
    ControlObject::set(ConfigKey(kMixerProfile,kHighEqFrequency),2500);
    load("org.mixxx.effects.biquadfullkilleq");
    for(const auto& id:{"low","mid","high"})rx3FxParameter(slot,id)->setValue(1);
    const auto eq=renderFx<BiquadFullKillEQEffect,BiquadFullKillEQEffectGroupState>(slot,48000,frames,{},[&](int frame){return input[2*frame];});
    ASSERT_EQ(input.size(),eq.size());
    // The full-kill EQ has an all-pass crossover even at unity. Compare
    // steady-state level, rather than requiring identical waveform phase.
    double before=0,after=0;
    for(int frame=12000;frame<48000;++frame) {
        before+=double(input[2*frame])*input[2*frame];
        after+=double(eq[2*frame])*eq[2*frame];
    }
    const double gainDb=10*std::log10(after/before);
    qInfo()<<"Neutral trim/EQ gain (dB):"<<gainDb;
    EXPECT_NEAR(0,gainDb,.05);
    EngineVuMeter meter("[NeutralDeckMeter]");auto metered=eq;meter.process(metered.data(),metered.size());
    EXPECT_EQ(eq,metered);
    EXPECT_GT(ControlObject::get(ConfigKey("[NeutralDeckMeter]","cranium_peak")),.25);
    auto output=eq;CraniumOutputLimiter limiter;limiter.process(output.data(),frames,48000);
    EXPECT_EQ(1,limiter.minimumGain());const int delay=limiter.delayFrames();
    for(int frame=delay;frame<frames;++frame)for(int channel=0;channel<2;++channel)
        EXPECT_NEAR(eq[2*(frame-delay)+channel],output[2*frame+channel],1e-7);
}
