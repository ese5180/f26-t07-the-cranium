#include <gtest/gtest.h>
#include <gmock/gmock.h>

#include <QScopedPointer>

#include "controllers/midi/portmidicontroller.h"
#include "controllers/midi/portmididevice.h"
#include "test/mixxxtest.h"

using ::testing::_;
using ::testing::DoAll;
using ::testing::NotNull;
using ::testing::Return;
using ::testing::Sequence;
using ::testing::SetArrayArgument;

class MockPortMidiController : public PortMidiController {
  public:
    MockPortMidiController(const PmDeviceInfo* inputDeviceInfo,
            const PmDeviceInfo* outputDeviceInfo,
            int inputDeviceIndex,
            int outputDeviceIndex)
            : PortMidiController(inputDeviceInfo,
                      outputDeviceInfo,
                      inputDeviceIndex,
                      outputDeviceIndex) {
    }
    ~MockPortMidiController() override {
    }

    void sendShortMsg(unsigned char status, unsigned char byte1, unsigned char byte2) override {
        PortMidiController::sendShortMsg(status, byte1, byte2);
    }

    void sendSysexMsg(const QList<int>& data, unsigned int length) {
        PortMidiController::sendSysexMsg(data, length);
    }

    MOCK_METHOD4(receivedShortMessage,
            void(unsigned char, unsigned char, unsigned char, mixxx::Duration));
    MOCK_METHOD2(receive, void(const QByteArray&, mixxx::Duration));

    // These tests are unrelated to scripting.
    MOCK_METHOD0(startEngine, void());
    MOCK_METHOD0(stopEngine, void());
    MOCK_METHOD0(applyMapping, bool());
};

class MockPortMidiDevice : public PortMidiDevice {
  public:
    MockPortMidiDevice(PmDeviceInfo* info, int index)
            : PortMidiDevice(info, index) {
    }

    MOCK_CONST_METHOD0(isOpen, bool());
    MOCK_METHOD1(openInput, PmError(int32_t));
    MOCK_METHOD0(openOutput, PmError());
    MOCK_METHOD0(close, PmError());
    MOCK_METHOD0(poll, PmError());
    MOCK_METHOD2(read, int(PmEvent*, int32_t));
    MOCK_METHOD1(writeShort, PmError(int32_t));
    MOCK_METHOD1(writeSysEx, PmError(unsigned char*));
};

class PortMidiControllerTest : public MixxxTest {
  protected:
    PortMidiControllerTest()
            : m_mockInput(new MockPortMidiDevice(&m_inputDeviceInfo, 0)),
              m_mockOutput(new MockPortMidiDevice(&m_outputDeviceInfo, 0)) {
        // PmDeviceInfo::name is non const since portmidi 2.0.1
        // We maintain the memory here in place of Pm_GetDeviceInfo()
        char inputDeviceName[] = "Test Input Device";
        char outputDeviceName[] = "Test Output Device";
        constexpr const char interf[] = "Test";
        m_inputDeviceInfo.name = inputDeviceName;
        m_inputDeviceInfo.interf = interf;
        m_inputDeviceInfo.input = 1;
        m_inputDeviceInfo.output = 0;
        m_inputDeviceInfo.opened = 0;

        m_outputDeviceInfo.name = outputDeviceName;
        m_outputDeviceInfo.interf = interf;
        m_outputDeviceInfo.input = 0;
        m_outputDeviceInfo.output = 1;
        m_outputDeviceInfo.opened = 0;

        m_pController.reset(new MockPortMidiController(
                &m_inputDeviceInfo, &m_outputDeviceInfo, 0, 0));
        m_pController->setPortMidiInputDevice(m_mockInput);
        m_pController->setPortMidiOutputDevice(m_mockOutput);
        ON_CALL(*m_pController, applyMapping()).WillByDefault(Return(true));
    }

    void openDevice() {
        m_pController->open();
    }

    void closeDevice() {
        m_pController->close();
    }

    void pollDevice() {
        m_pController->poll();
    }

    PmDeviceInfo m_inputDeviceInfo;
    PmDeviceInfo m_outputDeviceInfo;
    MockPortMidiDevice* m_mockInput;
    MockPortMidiDevice* m_mockOutput;
    QScopedPointer<MockPortMidiController> m_pController;
};

PmEvent MakeEvent(PmMessage message, PmTimestamp timestamp) {
    PmEvent event;
    event.message = message;
    event.timestamp = timestamp;
    return event;
}

MATCHER_P(ByteArrayEquals, value,
          "Checks that the non-NULL terminated argument array exactly equals "
          "the provided byte container.") {
    for (int i = 0; i < value.size(); ++i) {
        if (arg[i] != value.at(i))
            return false;
    }
    return true;
}

TEST_F(PortMidiControllerTest, OpenClose) {
    Sequence input;
    ON_CALL(*m_mockInput, isOpen())
            .WillByDefault(Return(false));
    EXPECT_CALL(*m_mockInput, openInput(MIXXX_PORTMIDI_BUFFER_LEN))
            .InSequence(input)
            .WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_mockInput, isOpen())
            .InSequence(input)
            .WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockInput, close())
            .InSequence(input)
            .WillOnce(Return(pmNoError));

    Sequence output;
    ON_CALL(*m_mockOutput, isOpen())
            .WillByDefault(Return(false));
    EXPECT_CALL(*m_mockOutput, openOutput())
            .WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_mockOutput, isOpen())
            .InSequence(output)
            .WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockOutput, close())
            .InSequence(output)
            .WillOnce(Return(pmNoError));

    openDevice();
    EXPECT_TRUE(m_pController->isOpen());
    closeDevice();
    EXPECT_FALSE(m_pController->isOpen());
};

TEST_F(PortMidiControllerTest, WriteShort) {
    // Note that Pm_WriteShort takes an int32_t formatted as 0x00B2B1SS where SS
    // is the status byte, B1 is the first message byte and B2 is the second
    // message byte.
    Sequence output;
    EXPECT_CALL(*m_mockOutput, isOpen())
            .WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockOutput, writeShort(0x403C90))
            .InSequence(output)
            .WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_mockOutput, writeShort(0xFFFFFF))
            .InSequence(output)
            .WillOnce(Return(pmBadData));
    EXPECT_CALL(*m_mockOutput, writeShort(0x403C80))
            .InSequence(output)
            .WillOnce(Return(pmNoError));

    m_pController->sendShortMsg(0x90, 0x3C, 0x40);
    m_pController->sendShortMsg(0xFF, 0xFF, 0xFF);
    m_pController->sendShortMsg(0x80, 0x3C, 0x40);
};

TEST_F(PortMidiControllerTest, WriteSysex) {
    QList<int> sysex;
    sysex.append(0xF0);
    sysex.append(0x12);
    sysex.append(0xF7);

    EXPECT_CALL(*m_mockOutput, isOpen())
            .WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockOutput, writeSysEx(ByteArrayEquals(sysex)))
            .WillOnce(Return(pmNoError));
    m_pController->sendSysexMsg(sysex, sysex.length());
};

TEST_F(PortMidiControllerTest, WriteSysex_Malformed) {
    QList<int> sysex;
    sysex.append(0xF0);
    sysex.append(0x12);

    EXPECT_CALL(*m_mockOutput, isOpen())
            .WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockOutput, writeSysEx(_))
            .Times(0);
    m_pController->sendSysexMsg(sysex, sysex.length());
};


TEST_F(PortMidiControllerTest, Poll_Read_Basic) {
    std::vector<PmEvent> messages;
    messages.push_back(MakeEvent(0x403C90, 0x0));
    messages.push_back(MakeEvent(0x403C80, 0x1));

    Sequence read;
    EXPECT_CALL(*m_mockInput, isOpen())
            .WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockInput, read(NotNull(), _))
            .InSequence(read)
            .WillOnce(DoAll(SetArrayArgument<0>(messages.begin(), messages.end()),
                    Return(static_cast<int>(messages.size()))));

    EXPECT_CALL(*m_pController, receivedShortMessage(0x90, 0x3C, 0x40, _))
            .InSequence(read);
    EXPECT_CALL(*m_pController, receivedShortMessage(0x80, 0x3C, 0x40, _))
            .InSequence(read);

    pollDevice();
};

TEST_F(PortMidiControllerTest, Poll_Read_SysExWithRealtime) {
    std::vector<PmEvent> messages;
    messages.push_back(MakeEvent(0x332211F0, 0x0));
    messages.push_back(MakeEvent(0x000000F8, 0x1));
    messages.push_back(MakeEvent(0x77665544, 0x0));
    messages.push_back(MakeEvent(0x000000FA, 0x2));
    messages.push_back(MakeEvent(0x000000F7, 0x0));

    QByteArray sysex;
    sysex.append('\xF0');
    sysex.append('\x11');
    sysex.append('\x22');
    sysex.append('\x33');
    sysex.append('\x44');
    sysex.append('\x55');
    sysex.append('\x66');
    sysex.append('\x77');
    sysex.append('\xF7');

    Sequence read;
    EXPECT_CALL(*m_mockInput, isOpen())
            .WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockInput, read(NotNull(), _))
            .InSequence(read)
            .WillOnce(DoAll(SetArrayArgument<0>(messages.begin(), messages.end()),
                            Return(messages.size())));
    EXPECT_CALL(*m_pController, receivedShortMessage(0xF8, 0x00, 0x00, _))
            .InSequence(read);
    EXPECT_CALL(*m_pController, receivedShortMessage(0xFA, 0x00, 0x00, _))
            .InSequence(read);
    EXPECT_CALL(*m_pController, receive(sysex, _))
            .InSequence(read);

    pollDevice();
};

TEST_F(PortMidiControllerTest, Poll_Read_SysEx) {
    std::vector<PmEvent> messages;
    messages.push_back(MakeEvent(0x332211F0, 0x0));
    messages.push_back(MakeEvent(0xF7665544, 0x1));

    QByteArray sysex;
    sysex.append('\xF0');
    sysex.append('\x11');
    sysex.append('\x22');
    sysex.append('\x33');
    sysex.append('\x44');
    sysex.append('\x55');
    sysex.append('\x66');
    sysex.append('\xF7');

    Sequence read;
    EXPECT_CALL(*m_mockInput, isOpen())
            .WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockInput, read(NotNull(), _))
            .InSequence(read)
            .WillOnce(DoAll(SetArrayArgument<0>(messages.begin(), messages.end()),
                            Return(messages.size())));
    EXPECT_CALL(*m_pController, receive(sysex, _))
            .InSequence(read);

    pollDevice();
};

TEST_F(PortMidiControllerTest,
       Poll_Read_SysExWithRealtime_CoincidentalRealtimeByte) {
    // We used to incorrectly treat an 0xF8 occurring in a SysEx message as a
    // realtime message. This test verifies that we do not do this anymore.
    std::vector<PmEvent> messages;
    messages.push_back(MakeEvent(0x332211F0, 0x0));
    messages.push_back(MakeEvent(0x6655F844, 0x0));
    messages.push_back(MakeEvent(0x0000F777, 0x0));

    QByteArray sysex;
    sysex.append('\xF0');
    sysex.append('\x11');
    sysex.append('\x22');
    sysex.append('\x33');
    sysex.append('\x44');
    sysex.append('\xF8');
    sysex.append('\x55');
    sysex.append('\x66');
    sysex.append('\x77');
    sysex.append('\xF7');

    Sequence read;
    EXPECT_CALL(*m_mockInput, isOpen())
            .WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockInput, read(NotNull(), _))
            .InSequence(read)
            .WillOnce(DoAll(SetArrayArgument<0>(messages.begin(), messages.end()),
                            Return(messages.size())));
    EXPECT_CALL(*m_pController, receive(sysex, _))
            .InSequence(read);

    pollDevice();
};

TEST_F(PortMidiControllerTest, Poll_Read_SysExInterrupted_FollowedByNormalMessage) {
    // According to the PortMIDI documentation when a SysEx message is
    // interrupted, we will expect to see a non-realtime status byte as a new
    // message before seeing an EOX terminating SysEx. In this event we drop the
    // SysEx message and process the new message as normal.

    std::vector<PmEvent> messages;
    messages.push_back(MakeEvent(0x332211F0, 0x0));
    messages.push_back(MakeEvent(0x00403C90, 0x0));

    Sequence read;
    EXPECT_CALL(*m_mockInput, isOpen())
            .WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockInput, read(NotNull(), _))
            .InSequence(read)
            .WillOnce(DoAll(SetArrayArgument<0>(messages.begin(), messages.end()),
                            Return(messages.size())));
    EXPECT_CALL(*m_pController, receivedShortMessage(0x90, 0x3C, 0x40, _))
            .InSequence(read);

    pollDevice();
};

TEST_F(PortMidiControllerTest, Poll_Read_SysExInterrupted_FollowedBySysExMessage) {
    // According to the PortMIDI documentation when a SysEx message is
    // interrupted, we will expect to see a non-realtime status byte as a new
    // message before seeing an EOX terminating SysEx. In this event we drop the
    // SysEx message and process the new message as normal.

    std::vector<PmEvent> messages;
    messages.push_back(MakeEvent(0x332211F0, 0x0));
    messages.push_back(MakeEvent(0x77665544, 0x0));
    messages.push_back(MakeEvent(0x332211F0, 0x1));
    messages.push_back(MakeEvent(0xF7665544, 0x0));

    QByteArray sysex;
    sysex.append('\xF0');
    sysex.append('\x11');
    sysex.append('\x22');
    sysex.append('\x33');
    sysex.append('\x44');
    sysex.append('\x55');
    sysex.append('\x66');
    sysex.append('\xF7');

    Sequence read;
    EXPECT_CALL(*m_mockInput, isOpen())
            .WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockInput, read(NotNull(), _))
            .InSequence(read)
            .WillOnce(DoAll(SetArrayArgument<0>(messages.begin(), messages.end()),
                            Return(messages.size())));
    EXPECT_CALL(*m_pController, receive(sysex, _))
            .InSequence(read);

    pollDevice();
};


TEST_F(PortMidiControllerTest, Poll_Read_SysEx_BufferOverflow) {
    // According to the PortMIDI documentation when a SysEx message is
    // interrupted, we will expect to see a non-realtime status byte as a new
    // message before seeing an EOX terminating SysEx. In this event we drop the
    // SysEx message and process the new message as normal.

    std::vector<PmEvent> messages1;
    messages1.push_back(MakeEvent(0x332211F0, 0x0));
    messages1.push_back(MakeEvent(0x77665544, 0x0));

    std::vector<PmEvent> messages2;
    messages2.push_back(MakeEvent(0x332211F0, 0x1));

    std::vector<PmEvent> messages3;
    messages3.push_back(MakeEvent(0xF7665544, 0x2));

    QByteArray sysex;
    sysex.append('\xF0');
    sysex.append('\x11');
    sysex.append('\x22');
    sysex.append('\x33');
    sysex.append('\x44');
    sysex.append('\x55');
    sysex.append('\x66');
    sysex.append('\xF7');

    Sequence read;
    EXPECT_CALL(*m_mockInput, isOpen())
            .WillRepeatedly(Return(true));

    // Poll 1 -- returns messages1.
    EXPECT_CALL(*m_mockInput, read(NotNull(), _))
            .InSequence(read)
            .WillOnce(DoAll(SetArrayArgument<0>(messages1.begin(), messages1.end()),
                            Return(messages1.size())));

    // Poll 2 -- buffer overflow.
    EXPECT_CALL(*m_mockInput, read(NotNull(), _))
            .InSequence(read)
            .WillOnce(Return(pmBufferOverflow));

    // Poll 3 -- returns messages2.
    EXPECT_CALL(*m_mockInput, read(NotNull(), _))
            .InSequence(read)
            .WillOnce(DoAll(SetArrayArgument<0>(messages2.begin(), messages2.end()),
                            Return(messages2.size())));

    // Poll 4 -- returns messages3.
    EXPECT_CALL(*m_mockInput, read(NotNull(), _))
            .InSequence(read)
            .WillOnce(DoAll(SetArrayArgument<0>(messages3.begin(), messages3.end()),
                            Return(messages3.size())));
    EXPECT_CALL(*m_pController, receive(sysex, _))
            .InSequence(read);

    pollDevice();
    pollDevice();
    pollDevice();
    pollDevice();
};


TEST_F(PortMidiControllerTest, DetachClosesStreamsAndKeepsObjectSafeForQueuedUiCalls) {
    EXPECT_CALL(*m_mockInput, openInput(_)).WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_mockOutput, openOutput()).WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_pController, startEngine()).Times(1);
    EXPECT_CALL(*m_pController, stopEngine()).Times(1);
    EXPECT_CALL(*m_mockInput, isOpen()).WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockOutput, isOpen()).WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockInput, close()).WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_mockOutput, close()).WillOnce(Return(pmNoError));
    openDevice();
    ASSERT_TRUE(m_pController->isOpen());
    const auto name = m_pController->getName();
    m_pController->detachDevices();
    EXPECT_FALSE(m_pController->isOpen());
    EXPECT_FALSE(m_pController->isInputDevice());
    EXPECT_FALSE(m_pController->isOutputDevice());
    EXPECT_EQ(name, m_pController->getName());
    // A queued Apply on this retained QObject cannot reopen missing hardware.
    openDevice();
    EXPECT_FALSE(m_pController->isOpen());
    pollDevice();
    m_pController->attachDevices(&m_inputDeviceInfo, &m_outputDeviceInfo, 3, 4);
    EXPECT_TRUE(m_pController->isInputDevice());
    EXPECT_TRUE(m_pController->isOutputDevice());
    EXPECT_EQ(name, m_pController->getName());
}

TEST_F(PortMidiControllerTest, OutputOpenFailureClosesInputBeforeRetryOrRefresh) {
    EXPECT_CALL(*m_mockInput, openInput(_)).WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_mockOutput, openOutput()).WillOnce(Return(pmHostError));
    EXPECT_CALL(*m_mockInput, isOpen()).WillOnce(Return(true));
    EXPECT_CALL(*m_mockInput, close()).WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_pController, startEngine()).Times(0);
    EXPECT_CALL(*m_pController, stopEngine()).Times(0);
    openDevice();
    EXPECT_FALSE(m_pController->isOpen());
}

#include "controllers/controllermanager.h"
#include "controllers/midi/portmidienumerator.h"
#include "controllers/defs_controllers.h"
#include "control/controlobject.h"
#include "control/controlpotmeter.h"
#include <QFile>
#include <QThread>
#include <functional>

// Fake transport only: discovery, real mapping loading, manager thread,
// readiness and retry/poll scheduling all use the production manager.
class StartupFlx4Controller : public MidiController {
  public:
    StartupFlx4Controller():MidiController("Pioneer DJ DDJ-FLX4 MIDI 1"){setInputDevice(true);setOutputDevice(true);}
    ~StartupFlx4Controller() override {if(isOpen())close();}
    int failures=0,opens=0,closes=0,polls=0;
    int open() override {++opens;if(opens<=failures)return -2;setOpen(true);return 0;}
    int close() override {if(isOpen())++closes;setOpen(false);return 0;}
    bool poll() override {++polls;return false;}
    bool isPolling() const override{return true;}
    void sendBytes(const QByteArray&)override{}
    void sendShortMsg(unsigned char,unsigned char,unsigned char)override{}
    void startEngine()override{}void stopEngine()override{}
    void deliver(unsigned char value) {
        receivedShortMessage(0x90, 0x0b, value, mixxx::Duration::fromMillis(0));
    }
};
class StartupFlx4Hid final : public StartupFlx4Controller {
  public:
    QString mappingExtension() override { return HID_MAPPING_EXTENSION; }
};
class StartupFlx4Enumerator final : public ControllerEnumerator {
  public:
    explicit StartupFlx4Enumerator(StartupFlx4Controller* device):controller(device){}
    ~StartupFlx4Enumerator()override{delete controller;delete secondary;}
    StartupFlx4Controller* controller;bool attached=true;int queries=0;
    Controller* secondary=nullptr;
    QList<Controller*> queryDevices()override{++queries;if(!attached)return {};QList<Controller*> devices{controller};if(secondary)devices.append(secondary);return devices;}
};
class StartupEmptyPortMidiEnumerator final : public PortMidiEnumerator {
  public:
    explicit StartupEmptyPortMidiEnumerator(StartupFlx4Controller* value) : device(value) {}
    ~StartupEmptyPortMidiEnumerator() override { delete device; }
    QList<Controller*> queryDevices() override { ++queries;return attached?QList<Controller*>{device}:QList<Controller*>{}; }
    bool needsRefresh() override { return false; }
    StartupFlx4Controller* device;
    int queries = 0;
    bool attached = false;
};
class ControllerManagerCraniumTestAccess {
  public:
    static void inject(ControllerManager& manager,ControllerEnumerator* enumerator) {
        manager.m_discoveryTimer.stop();manager.stopPolling();manager.m_controllers.clear();
        qDeleteAll(manager.m_enumerators);manager.m_enumerators={enumerator};manager.m_craniumRetries.clear();
    }
    static void ready(ControllerManager& manager,bool value){manager.m_craniumInterfaceReady->set(value?1:0);}
    static void scan(ControllerManager& manager){manager.slotSetUpDevices();}
    static void retry(ControllerManager& manager,qint64 now){manager.retryPendingCraniumControllers(now);manager.updateCraniumStatus();}
    static bool polling(ControllerManager& manager){return manager.m_pollTimer.isActive();}
    static void discover(ControllerManager& manager){manager.slotDiscoverFirstController();}
    static void refresh(ControllerManager& manager){manager.slotRefreshCraniumControllers();}
};
class CraniumControllerStartupTest : public MixxxTest {
  protected:
    void SetUp()override {
        const auto directory=userMappingsPath(config());ASSERT_TRUE(QDir().mkpath(directory));
        QFile mapping(directory+"Pioneer-DDJ-FLX4-RX3.midi.xml");ASSERT_TRUE(mapping.open(QIODevice::WriteOnly));
        mapping.write("<MixxxControllerPreset mixxxVersion=\"2.5\" schemaVersion=\"1\"><info><name>Cranium startup fixture</name></info><controller id=\"DDJ-FLX4\"><controls><control><group>[CraniumStartupTest]</group><key>input</key><status>0x90</status><midino>0x0B</midino><options><normal/></options></control></controls><outputs/></controller></MixxxControllerPreset>");mapping.close();
        manager=std::make_unique<ControllerManager>(config());device=new StartupFlx4Controller;enumerator=new StartupFlx4Enumerator(device);
        device->moveToThread(manager->thread());enumerator->moveToThread(manager->thread());
        onThread([&]{ControllerManagerCraniumTestAccess::inject(*manager,enumerator);});
    }
    void TearDown()override{manager.reset();}
    void onThread(std::function<void()> work){ASSERT_TRUE(QMetaObject::invokeMethod(manager.get(),std::move(work),Qt::BlockingQueuedConnection));}
    std::unique_ptr<ControllerManager>manager;StartupFlx4Controller*device=nullptr;StartupFlx4Enumerator*enumerator=nullptr;
};
TEST_F(CraniumControllerStartupTest, PreconnectedFlx4WaitsForNativeControlsThenRetriesWithoutReplugOrRescan) {
    onThread([&]{
        device->failures=2;ControllerManagerCraniumTestAccess::ready(*manager,false);
        ControllerManagerCraniumTestAccess::scan(*manager);ControllerManagerCraniumTestAccess::retry(*manager,0);
        EXPECT_EQ(0,device->opens);EXPECT_EQ(1,enumerator->queries);
        ControllerManagerCraniumTestAccess::ready(*manager,true);ControllerManagerCraniumTestAccess::retry(*manager,100);
        EXPECT_EQ(1,device->opens);EXPECT_FALSE(device->isOpen());
        ControllerManagerCraniumTestAccess::retry(*manager,1099);EXPECT_EQ(1,device->opens);
        ControllerManagerCraniumTestAccess::retry(*manager,1100);EXPECT_EQ(2,device->opens);
        ControllerManagerCraniumTestAccess::retry(*manager,3100);EXPECT_EQ(3,device->opens);EXPECT_TRUE(device->isOpen());
        EXPECT_EQ(1,enumerator->queries);EXPECT_TRUE(ControllerManagerCraniumTestAccess::polling(*manager));
        ASSERT_TRUE(device->getMapping());EXPECT_EQ("Pioneer-DDJ-FLX4-RX3.midi.xml",QFileInfo(device->getMapping()->filePath()).fileName());
        for(int i=0;i<20;++i)ControllerManagerCraniumTestAccess::retry(*manager,10000+i*1000);
        ControllerManagerCraniumTestAccess::scan(*manager);EXPECT_EQ(3,device->opens);EXPECT_EQ(0,device->closes);
    });
}
TEST_F(CraniumControllerStartupTest, FailedInitialOpenIsRetriedWithUnchangedDeviceList) {
    onThread([&]{
        ControllerManagerCraniumTestAccess::ready(*manager,true);device->failures=1;ControllerManagerCraniumTestAccess::scan(*manager);
        EXPECT_EQ(1,device->opens);EXPECT_FALSE(device->isOpen());
        ControllerManagerCraniumTestAccess::retry(*manager,1000);EXPECT_TRUE(device->isOpen());EXPECT_EQ(2,device->opens);EXPECT_EQ(1,enumerator->queries);
    });
}
TEST_F(CraniumControllerStartupTest, LateConnectionAndIntentionalDisableRemainIndependentOfAudio) {
    onThread([&]{
        ControllerManagerCraniumTestAccess::ready(*manager,true);enumerator->attached=false;ControllerManagerCraniumTestAccess::scan(*manager);EXPECT_EQ(0,device->opens);
        enumerator->attached=true;ControllerManagerCraniumTestAccess::scan(*manager);EXPECT_TRUE(device->isOpen());
        manager->slotSetCraniumControllerEnabled(device->getName(),false);EXPECT_FALSE(device->isOpen());const auto attempts=device->opens;
        ControllerManagerCraniumTestAccess::retry(*manager,100000);ControllerManagerCraniumTestAccess::scan(*manager);EXPECT_EQ(attempts,device->opens);
        manager->slotSetCraniumControllerEnabled(device->getName(),true);EXPECT_TRUE(device->isOpen());EXPECT_EQ(attempts+1,device->opens);
    });
}
TEST_F(CraniumControllerStartupTest, PersistentFailureUsesBoundedBackoffInsteadOfContinuousReopening) {
    onThread([&]{
        ControllerManagerCraniumTestAccess::ready(*manager,true);device->failures=100;
        ControllerManagerCraniumTestAccess::scan(*manager);
        for(int now=0;now<60000;now+=100)ControllerManagerCraniumTestAccess::retry(*manager,now);
        EXPECT_LE(device->opens,7);EXPECT_FALSE(device->isOpen());EXPECT_FALSE(ControllerManagerCraniumTestAccess::polling(*manager));
    });
}

TEST_F(CraniumControllerStartupTest, SecondaryFlx4HidNeverOpensWithMidiPreset) {
    onThread([&] {
        auto* hid = new StartupFlx4Hid;
        ControlPotmeter input(ConfigKey("[CraniumStartupTest]", "input"), 0, 1);
        enumerator->secondary = hid;
        ControllerManagerCraniumTestAccess::ready(*manager, true);
        ControllerManagerCraniumTestAccess::scan(*manager);
        for (int now = 0; now < 20000; now += 1000)
            ControllerManagerCraniumTestAccess::retry(*manager, now);
        EXPECT_TRUE(device->isOpen());
        EXPECT_EQ(1, device->opens);
        EXPECT_EQ(0, hid->opens);
        EXPECT_FALSE(hid->getMapping());
        EXPECT_EQ(1, manager->craniumControllerStatus().size());
        EXPECT_TRUE(ControllerManagerCraniumTestAccess::polling(*manager));
        device->deliver(127);
        EXPECT_GT(input.get(), 0);
        device->deliver(0);
        EXPECT_EQ(0, input.get());
    });
}

TEST_F(PortMidiControllerTest, MappingInitializationSeesOpenTransportAndFailureClosesIt) {
    EXPECT_CALL(*m_mockInput, openInput(_)).WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_mockOutput, openOutput()).WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_mockInput, isOpen()).WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockOutput, isOpen()).WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockInput, close()).WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_mockOutput, close()).WillOnce(Return(pmNoError));
    EXPECT_CALL(*m_pController, startEngine()).Times(1);
    EXPECT_CALL(*m_pController, stopEngine()).Times(1);
    EXPECT_CALL(*m_pController, applyMapping()).WillOnce([this] {
        EXPECT_TRUE(m_pController->isOpen());
        return false;
    });
    openDevice();
    EXPECT_FALSE(m_pController->isOpen());
}

TEST_F(PortMidiControllerTest, HostReadFailureClosesStaleStreamAndAllowsReopen) {
    EXPECT_CALL(*m_mockInput, openInput(_)).Times(2).WillRepeatedly(Return(pmNoError));
    EXPECT_CALL(*m_mockOutput, openOutput()).Times(2).WillRepeatedly(Return(pmNoError));
    EXPECT_CALL(*m_mockInput, isOpen()).WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockOutput, isOpen()).WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockInput, close()).Times(2).WillRepeatedly(Return(pmNoError));
    EXPECT_CALL(*m_mockOutput, close()).Times(2).WillRepeatedly(Return(pmNoError));
    EXPECT_CALL(*m_pController, startEngine()).Times(2);
    EXPECT_CALL(*m_pController, stopEngine()).Times(2);
    EXPECT_CALL(*m_mockInput, read(NotNull(), _)).WillOnce(Return(pmHostError));
    openDevice();
    ASSERT_TRUE(m_pController->isOpen());
    pollDevice();
    EXPECT_FALSE(m_pController->isOpen());
    openDevice();
    EXPECT_TRUE(m_pController->isOpen());
    closeDevice();
}

TEST_F(PortMidiControllerTest, OpenButSilentInputIsDistinctFromActualPacketsAndResetsOnReopen) {
    EXPECT_CALL(*m_mockInput, openInput(_)).Times(2).WillRepeatedly(Return(pmNoError));
    EXPECT_CALL(*m_mockOutput, openOutput()).Times(2).WillRepeatedly(Return(pmNoError));
    EXPECT_CALL(*m_mockInput, isOpen()).WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockOutput, isOpen()).WillRepeatedly(Return(true));
    EXPECT_CALL(*m_mockInput, close()).Times(2).WillRepeatedly(Return(pmNoError));
    EXPECT_CALL(*m_mockOutput, close()).Times(2).WillRepeatedly(Return(pmNoError));
    EXPECT_CALL(*m_pController, startEngine()).Times(2);
    EXPECT_CALL(*m_pController, stopEngine()).Times(2);
    Sequence reads;
    EXPECT_CALL(*m_mockInput, read(NotNull(), _)).InSequence(reads).WillOnce(Return(0));
    const PmEvent event = MakeEvent(Pm_Message(0x90, 0x0b, 0x7f), 0);
    EXPECT_CALL(*m_mockInput, read(NotNull(), _)).InSequence(reads)
            .WillOnce(DoAll(SetArrayArgument<0>(&event, &event + 1), Return(1)));
    EXPECT_CALL(*m_pController, receivedShortMessage(0x90, 0x0b, 0x7f, _)).Times(1);
    openDevice();
    pollDevice();
    ASSERT_TRUE(m_pController->isOpen());
    EXPECT_EQ(1u, m_pController->inputHealth()["read_calls"].toULongLong());
    EXPECT_EQ(0u, m_pController->inputHealth()["input_events"].toULongLong());
    pollDevice();
    const auto health = m_pController->inputHealth();
    EXPECT_EQ(1u, health["input_events"].toULongLong());
    EXPECT_EQ(1u, health["input_messages"].toULongLong());
    EXPECT_EQ(0x90, health["last_input_status"].toInt());
    closeDevice();
    openDevice();
    EXPECT_EQ(2, m_pController->inputHealth()["open_attempts"].toInt());
    EXPECT_EQ(0u, m_pController->inputHealth()["input_events"].toULongLong());
    closeDevice();
}

TEST_F(CraniumControllerStartupTest, CheckConnectionForcesEmptySnapshotButLeavesOpenMidiAlone) {
    onThread([&] {
        auto* fresh = new StartupFlx4Controller;
        auto* backend = new StartupEmptyPortMidiEnumerator(fresh);
        ControllerManagerCraniumTestAccess::inject(*manager, backend);
        ControllerManagerCraniumTestAccess::ready(*manager, true);
        ControllerManagerCraniumTestAccess::scan(*manager);
        ASSERT_EQ(1, backend->queries);
        EXPECT_TRUE(manager->getControllers().isEmpty());
        backend->attached = true;
        ControllerManagerCraniumTestAccess::discover(*manager);
        EXPECT_EQ(1, backend->queries); // Unchanged topology would skip the old CHECK.
        ControllerManagerCraniumTestAccess::refresh(*manager);
        EXPECT_EQ(2, backend->queries);
        EXPECT_TRUE(fresh->isOpen());
        EXPECT_EQ(1, fresh->opens);
        ControllerManagerCraniumTestAccess::refresh(*manager);
        EXPECT_EQ(2, backend->queries);
        EXPECT_EQ(1, fresh->opens);
        EXPECT_EQ(0, fresh->closes);
    });
}
