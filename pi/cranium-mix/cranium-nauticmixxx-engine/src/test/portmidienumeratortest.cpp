#include <gtest/gtest.h>
#include <QtDebug>

#include "controllers/midi/portmidienumerator.h"

class PortMidiEnumeratorTest : public testing::Test {};

class CraniumMidiDiscoveryTestAccess {
  public:
    static void reset(PortMidiEnumerator& enumerator) {
        enumerator.m_hasScanned = false;
        enumerator.m_devices.clear();
        enumerator.m_topology.clear();
        enumerator.m_pendingTopology.clear();
        enumerator.m_emptyScanAttempts = 0;
    }
    static bool due(PortMidiEnumerator& enumerator, qint64 time, QStringList topology = {}) {
        return enumerator.needsRefreshAt(topology, time);
    }
    static void scanned(PortMidiEnumerator& enumerator, qint64 time, bool empty = true) {
        enumerator.m_devices.clear();
        // Only list emptiness is used by scheduling; no device is dereferenced.
        if (!empty) enumerator.m_devices.append(nullptr);
        enumerator.recordScanAt(time);
    }
};

TEST_F(PortMidiEnumeratorTest, EmptyStartupSnapshotsRetryEvenWithoutKernelNodes) {
    PortMidiEnumerator enumerator;
    using Access = CraniumMidiDiscoveryTestAccess;
    Access::reset(enumerator);
    EXPECT_TRUE(Access::due(enumerator, 0));
    Access::scanned(enumerator, 0);
    EXPECT_FALSE(Access::due(enumerator, 999));
    EXPECT_TRUE(Access::due(enumerator, 1000));
    Access::scanned(enumerator, 1000);
    EXPECT_FALSE(Access::due(enumerator, 2999));
    EXPECT_TRUE(Access::due(enumerator, 3000));
    Access::scanned(enumerator, 3000);
    EXPECT_FALSE(Access::due(enumerator, 6999));
    EXPECT_TRUE(Access::due(enumerator, 7000));
    for (int i = 0; i < 20; ++i) {
        Access::scanned(enumerator, i * 30000);
        EXPECT_TRUE(Access::due(enumerator, i * 30000 + 30000));
    }
    Access::scanned(enumerator, 700000, false);
    EXPECT_FALSE(Access::due(enumerator, 999999));
}

TEST_F(PortMidiEnumeratorTest, NewHardwareBypassesEmptyBackoffAfterSettling) {
    PortMidiEnumerator enumerator;
    using Access = CraniumMidiDiscoveryTestAccess;
    Access::reset(enumerator);
    for (int i = 0; i < 10; ++i) Access::scanned(enumerator, 0);
    EXPECT_FALSE(Access::due(enumerator, 100));
    EXPECT_FALSE(Access::due(enumerator, 101, {"new-midi-node"}));
    EXPECT_TRUE(Access::due(enumerator, 102, {"new-midi-node"}));
}

TEST_F(PortMidiEnumeratorTest, InputOutputPortsLinked) {
    // Identical device names should link.
    ASSERT_TRUE(shouldLinkInputToOutput(
        "Vestax VCI-100",
        "Vestax VCI-100"));

    // Different device names should not link.
    ASSERT_FALSE(shouldLinkInputToOutput(
        "Vestax VCI-100",
        "Vestax VCI-300"));

    // Ports with From or To in them that are otherwise equal should link.
    ASSERT_TRUE(shouldLinkInputToOutput(
        "From: Vestax VCI-100",
        "To: Vestax VCI-100"));

    // Ports with From or To in them that are otherwise equal should link. Case
    // does not matter.
    ASSERT_TRUE(shouldLinkInputToOutput(
        "frOm: Vestax VCI-100",
        "tO: Vestax VCI-100"));

    // Ports that match the pattern "$DEVICE MIDI $INSTANCE ..." should link.

    ASSERT_TRUE(shouldLinkInputToOutput(
        "Vestax VCI-100 MIDI 1",
        "Vestax VCI-100 MIDI 1"));

    // Stuff after $INSTANCE doesn't matter.
    ASSERT_TRUE(shouldLinkInputToOutput(
        "Vestax VCI-100 MIDI 1 OtherJunk",
        "Vestax VCI-100 MIDI 1 123 Doesn't Matter"));

    // Name is case-insensitive.
    ASSERT_TRUE(shouldLinkInputToOutput(
        "Vestax VCI-100 MIDI 1 OtherJunk",
        "VesTaX VCI-100 MIDI 1 123 Doesn't Matter"));

    // Different $INSTANCE matters.
    ASSERT_FALSE(shouldLinkInputToOutput(
        "Vestax VCI-100 MIDI 1 OtherJunk",
        "Vestax VCI-100 MIDI 2 123 Doesn't Matter"));

    // Different $INSTANCE with no trailing stuff matters.
    ASSERT_FALSE(shouldLinkInputToOutput(
        "Vestax VCI-100 MIDI 1",
        "Vestax VCI-100 MIDI 12"));

    // Extra stuff only on one doesn't matter.
    ASSERT_TRUE(shouldLinkInputToOutput(
        "Vestax VCI-100 MIDI 12",
        "Vestax VCI-100 MIDI 12 123 Something Else"));

    // Bug 1033375 - contain string 'to' in device name, strip
    // ' input port ' and ' output port ' from strings
    ASSERT_TRUE(shouldLinkInputToOutput(
        "Traktor Kontrol X1 - 1 MIDI input port 0",
        "Traktor Kontrol X1 - 1 MIDI output port 0"));

    // Bug 1033375 - contain string 'to' in device name, strip
    // ' input port ' and ' output port ' from strings not done
    // because of invalid strings
    ASSERT_TRUE(shouldLinkInputToOutput(
        "Traktor Kontrol X1 - 1 MIDI input 0",
        "Traktor Kontrol X1 - 1 MIDI output 0"));

    ASSERT_TRUE(shouldLinkInputToOutput(
        "Pure Data Midi in 1",
        "Pure Data Midi out 1"));

    ASSERT_FALSE(shouldLinkInputToOutput(
            "Pure Data Midi in 1",
            "Pure Data Midi out 2"));

    ASSERT_TRUE(shouldLinkInputToOutput(
            "foo in 123 bar test",
            "foo out 123 bar test"));

    // Bug 1986440 - Behringer X32
    ASSERT_TRUE(shouldLinkInputToOutput(
            "X-USB MIDI IN",
            "X-USB MIDI OUT"));

    // Strip ' input ' from inputs and ' output ' from outputs.

    // Lemur Daemon shows 8 port pairs named like: 'Daemon Input 1' and 'Daemon
    // Output 2'
    ASSERT_TRUE(shouldLinkInputToOutput("Daemon Input 1", "Daemon Output 1"));
    ASSERT_TRUE(shouldLinkInputToOutput("Daemon Input 2", "Daemon Output 2"));
    ASSERT_TRUE(shouldLinkInputToOutput("Daemon InPuT 2", "Daemon OuTpuT 2"));
    ASSERT_TRUE(shouldLinkInputToOutput("Daemon Input 1234", "Daemon Output 1234"));
    ASSERT_TRUE(shouldLinkInputToOutput("Daemon Input ", "Daemon Output "));
    ASSERT_TRUE(shouldLinkInputToOutput("Daemon Input 1", "daemon output 1"));
    ASSERT_TRUE(shouldLinkInputToOutput("Daemon Input 1", "Daemon Input 1"));
    ASSERT_FALSE(shouldLinkInputToOutput("Daemon Input", "Daemon Output"));
    ASSERT_FALSE(shouldLinkInputToOutput("Daemon Input 1234", "Daemon Output 5678"));
    ASSERT_FALSE(shouldLinkInputToOutput("Daemon Input 1", "Daemon Output 1 "));
    ASSERT_FALSE(shouldLinkInputToOutput("Daemon Input 1", "Daemon Output 11"));
    ASSERT_FALSE(shouldLinkInputToOutput("Daemon Input 2", "Daemon Output 12"));

    // Dangling numerals after the device name but before MIDI are fine.
    ASSERT_TRUE(shouldLinkInputToOutput(
        "Vestax VCI-100 2 MIDI 12",
        "Vestax VCI-100 2 MIDI 12 123 Something Else"));

    // Different $DEVICE matters.
    ASSERT_FALSE(shouldLinkInputToOutput(
        "Vestax VCI-100 MIDI 1",
        "Vestax VCI-300 MIDI 1"));

    // Non-numeral extra stuff following a lone numeral after the device name
    // doesn't matter.
    ASSERT_TRUE(shouldLinkInputToOutput(
        "nanoKONTROL2 1 CTRL",
        "nanoKONTROL2 1 SLIDER/KNOB"));

    // Extra stuff with a numeral following a lone numeral after the device name
    // doesn't get linked.
    ASSERT_FALSE(shouldLinkInputToOutput(
        "nanoKONTROL2 1 1 CTRL",
        "nanoKONTROL2 1 SLIDER/KNOB"));

    // If the device name has a numeral dangling off of it we should not get
    // confused by that.
    ASSERT_FALSE(shouldLinkInputToOutput(
        "nanoKONTROL 2 1 CTRL",
        "nanoKONTROL 2 3 SLIDER/KNOB"));

}

TEST_F(PortMidiEnumeratorTest, HardwareSequencerPortsDetectLateReadinessWithoutRescanningOwnConnections) {
    const QString hardware="Client 20 : \"DDJ-FLX4\" [Kernel]\n  Port 0 : \"DDJ-FLX4 MIDI 1\" (RWeX)\n";
    const QString own="Client 128 : \"PortMidi\" [User]\n Port 0 : \"Mixxx input\" (RWeX)\n";
    const QString subscriber="    Connecting To: 128:0\n    Connected From: 129:0\n";
    const QString ignored="Client 0 : \"System\" [Kernel]\n Port 0 : \"Timer\" (Rwe-)\nClient 14 : \"Midi Through\" [Kernel]\n Port 0 : \"Midi Through Port-0\" (RWe-)\n";
    EXPECT_TRUE(portMidiKernelTopology(ignored+own).isEmpty());
    EXPECT_EQ(portMidiKernelTopology(hardware),portMidiKernelTopology(ignored+hardware+subscriber+own));
    EXPECT_NE(portMidiKernelTopology(hardware),portMidiKernelTopology(hardware+" Port 1 : \"DDJ-FLX4 MIDI 2\" (RWeX)\n"));
    EXPECT_NE(portMidiKernelTopology(hardware),portMidiKernelTopology(ignored));
}
