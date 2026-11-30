#include "controllers/midi/portmidienumerator.h"

#include <portmidi.h>

#include <QRegularExpression>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QScopeGuard>
#include <algorithm>
#ifdef __LINUX__
#include <sys/stat.h>
#endif

#include "controllers/midi/portmidicontroller.h"
#include "moc_portmidienumerator.cpp"
#include "util/cmdlineargs.h"

QStringList portMidiKernelTopology(const QString& clients) {
    QStringList result;bool hardware=false;
    for(const auto& raw:clients.split('\n')) {
        const auto line=raw.trimmed();
        if(line.startsWith("Client ")) {
            hardware=line.contains("[Kernel]") && !line.contains("\"System\"") && !line.contains("\"Midi Through\"");
            if(hardware)result.append("alsa:"+line);
        } else if(hardware && line.startsWith("Port "))result.append("alsa:"+line);
    }
    return result;
}

namespace {

QStringList midiHardwareTopology() {
    QStringList result;
#ifdef __LINUX__
    // Only hardware raw-MIDI nodes: opening our own ALSA sequencer ports must
    // not trigger an endless rescan. Inode + ctime distinguish a fast reconnect
    // at the same card number from the original node.
    const QDir sound(QStringLiteral("/dev/snd"));
    for (const auto& name : sound.entryList({QStringLiteral("midiC*D*")}, QDir::System | QDir::Files, QDir::Name)) {
        struct stat node;
        if (::stat(QFile::encodeName(sound.filePath(name)).constData(), &node) == 0) {
            result << QStringLiteral("%1:%2:%3:%4").arg(name)
                              .arg(qulonglong(node.st_ino)).arg(qlonglong(node.st_ctim.tv_sec))
                              .arg(qlonglong(node.st_ctim.tv_nsec));
        }
    }
    // Raw nodes can exist before the ALSA sequencer ports PortMidi opens.
    // Subscribers change when we open our own ports; never treat those as
    // hardware changes, or discovery would endlessly close working streams.
    QFile clients(QStringLiteral("/proc/asound/seq/clients"));
    if(clients.open(QIODevice::ReadOnly))result.append(portMidiKernelTopology(QString::fromUtf8(clients.readAll())));
#endif
    return result;
}

const auto kMidiThroughPortPrefix = QLatin1String("MIDI Through Port");

bool recognizeDevice(const PmDeviceInfo& deviceInfo) {
    // In developer mode we show the MIDI Through Port, otherwise ignore it
    // since it routinely causes trouble.
    return CmdlineArgs::Instance().getDeveloper() ||
            !QLatin1String(deviceInfo.name)
                     .startsWith(kMidiThroughPortPrefix, Qt::CaseInsensitive);
}

// Some platforms format MIDI device names as "deviceName MIDI ###" where
// ### is the instance # of the device. Therefore we want to link two
// devices that have an equivalent "deviceName" and ### section.
const QRegularExpression kMidiDeviceNameRegex(QStringLiteral("^(.*) MIDI (\\d+)( .*)?$"));

const QRegularExpression kInputRegex(QStringLiteral("^(.*) in( \\d+)?( .*)?$"),
        QRegularExpression::CaseInsensitiveOption);
const QRegularExpression kOutputRegex(QStringLiteral("^(.*) out( \\d+)?( .*)?$"),
        QRegularExpression::CaseInsensitiveOption);

// This is a broad pattern that matches a text blob followed by a numeral
// potentially followed by non-numeric text. The non-numeric requirement is
// meant to avoid corner cases around devices with names like "Hercules RMX
// 2" where we would potentially confuse the number in the device name as
// the ordinal index of the device.
const QRegularExpression kDeviceNameRegex(QStringLiteral("^(.*) (\\d+)( [^0-9]+)?$"));

bool namesMatchRegexes(const QRegularExpression& kInputRegex,
        const QString& input_name,
        const QRegularExpression& kOutputRegex,
        const QString& output_name) {
    QRegularExpressionMatch inputMatch = kInputRegex.match(input_name);
    if (inputMatch.hasMatch()) {
        QString inputDeviceName = inputMatch.captured(1);
        QString inputDeviceIndex = inputMatch.captured(2);
        QRegularExpressionMatch outputMatch = kOutputRegex.match(output_name);
        if (outputMatch.hasMatch()) {
            QString outputDeviceName = outputMatch.captured(1);
            QString outputDeviceIndex = outputMatch.captured(2);
            if (outputDeviceName.compare(inputDeviceName, Qt::CaseInsensitive) == 0 &&
                outputDeviceIndex == inputDeviceIndex) {
                return true;
            }
        }
    }
    return false;
}

bool namesMatchMidiPattern(const QString& input_name,
        const QString& output_name) {
    return namesMatchRegexes(kMidiDeviceNameRegex, input_name, kMidiDeviceNameRegex, output_name);
}

bool namesMatchInOutPattern(const QString& input_name,
        const QString& output_name) {
    return namesMatchRegexes(kInputRegex, input_name, kOutputRegex, output_name);
}

bool namesMatchPattern(const QString& input_name,
        const QString& output_name) {
    return namesMatchRegexes(kDeviceNameRegex, input_name, kDeviceNameRegex, output_name);
}

bool namesMatchAllowableEdgeCases(const QString& input_name,
        const QString& output_name) {
    // Mac OS 10.12 & Korg Kaoss DJ 1.6:
    // Korg Kaoss DJ has input 'KAOSS DJ CONTROL' and output 'KAOSS DJ SOUND'.
    // This means it doesn't pass the shouldLinkInputToOutput test. Without an
    // output linked, the MIDI output for the device fails, as the device is
    // NULL in PortMidiController
    if (input_name == "KAOSS DJ CONTROL" && output_name == "KAOSS DJ SOUND") {
        return true;
    }
    // Ableton Push on Windows
    // Shows 2 different devices for MIDI input and output.
    if (input_name == "MIDIIN2 (Ableton Push)" && output_name == "MIDIOUT2 (Ableton Push)") {
        return true;
    }

    // Novation Launchpad X (macOS)
    if (input_name == "Launchpad X LPX DAW Out" && output_name == "Launchpad X LPX DAW In") {
        return true;
    }

    return false;
}

} // namespace

PortMidiEnumerator::PortMidiEnumerator() {
    m_refreshClock.start();
    m_topology = midiHardwareTopology();
    m_pendingTopology = m_topology;
    PmError err = Pm_Initialize();
    // Based on reading the source, it's not possible for this to fail.
    if (err != pmNoError) {
        qWarning() << "PortMidi error:" << Pm_GetErrorText(err);
    }
}

PortMidiEnumerator::~PortMidiEnumerator() {
    qDebug() << "Deleting PortMIDI devices...";
    qDeleteAll(m_allDevices);
    m_allDevices.clear();
    m_devices.clear();
    PmError err = Pm_Terminate();
    // Based on reading the source, it's not possible for this to fail.
    if (err != pmNoError) {
        qWarning() << "PortMidi error:" << Pm_GetErrorText(err);
    }
}

bool PortMidiEnumerator::needsRefresh() {
#ifdef __LINUX__
    return needsRefreshAt(midiHardwareTopology(), m_refreshClock.elapsed());
#else
    return false;
#endif
}

bool PortMidiEnumerator::needsRefreshAt(const QStringList& current, qint64 nowMs) {
    if (current != m_pendingTopology) {
        m_pendingTopology = current;
        return false; // Wait one more discovery tick for USB enumeration to settle.
    }
    // ALSA/backend readiness may change without a raw-node topology event.
    // Retry empty snapshots too, with bounded backoff rather than abandoning
    // startup discovery or reinitializing an idle backend every second.
    return !m_hasScanned || current!=m_topology ||
            (m_devices.isEmpty() && nowMs >= m_retryEmptyAtMs);
}

void PortMidiEnumerator::recordScanAt(qint64 nowMs) {
    m_hasScanned = true;
    if (!m_devices.isEmpty()) {
        m_emptyScanAttempts = 0;
        return;
    }
    m_emptyScanAttempts = std::min(m_emptyScanAttempts + 1, 6);
    m_retryEmptyAtMs = nowMs + std::min(30000, 1000 << (m_emptyScanAttempts - 1));
}

bool shouldLinkInputToOutput(const QString& input_name,
        const QString& output_name) {
    // Early exit.
    if (input_name == output_name || namesMatchAllowableEdgeCases(input_name, output_name)) {
        return true;
    }

    // Some device drivers prepend "To" and "From" to the names of their MIDI
    // ports. If the output and input device names don't match, let's try
    // trimming those words from the start, and seeing if they then match.

    // Ignore "From" text in the beginning of device input name.
    QString input_name_stripped = input_name;
    if (input_name.indexOf("from", 0, Qt::CaseInsensitive) == 0) {
        input_name_stripped = input_name.right(input_name.length() - 4);
    }

    // Ignore "To" text in the beginning of device output name.
    QString output_name_stripped = output_name;
    if (output_name.indexOf("to", 0, Qt::CaseInsensitive) == 0) {
        output_name_stripped = output_name.right(output_name.length() - 2);
    }

    if (output_name_stripped != input_name_stripped) {
        // Ignore " input " text in the device names
        int offset = input_name_stripped.indexOf(" input ", 0,
                                                 Qt::CaseInsensitive);
        if (offset != -1) {
            input_name_stripped = input_name_stripped.replace(offset, 7, " ");
        }

        // Ignore " output " text in the device names
        offset = output_name_stripped.indexOf(" output ", 0,
                                              Qt::CaseInsensitive);
        if (offset != -1) {
            output_name_stripped = output_name_stripped.replace(offset, 8, " ");
        }
    }

    if (input_name_stripped == output_name_stripped ||
        namesMatchMidiPattern(input_name_stripped, output_name_stripped) ||
        namesMatchMidiPattern(input_name, output_name) ||
        namesMatchInOutPattern(input_name_stripped, output_name_stripped) ||
        namesMatchInOutPattern(input_name, output_name) ||
        namesMatchPattern(input_name_stripped, output_name_stripped) ||
        namesMatchPattern(input_name, output_name)) {
        return true;
    }

    return false;
}

/** Enumerate the MIDI devices
  * This method needs a bit of intelligence because PortMidi (and the underlying MIDI APIs) like to split
  * output and input into separate devices. Eg. PortMidi would tell us the Hercules is two half-duplex devices.
  * To help simplify a lot of code, we're going to aggregate these two streams into a single full-duplex device.
  */
QList<Controller*> PortMidiEnumerator::queryDevices() {
    qDebug() << "Scanning PortMIDI devices:";
    const auto record = qScopeGuard([this] { recordScanAt(m_refreshClock.elapsed()); });

#ifdef __LINUX__
    // Pm_CountDevices is a snapshot taken at Pm_Initialize, not a live scan.
    // Close streams/scripts first, keep stable Controller objects, then rebuild
    // the snapshot. This runs on the controller thread, between poll callbacks.
    for (auto* device : m_allDevices) device->detachDevices();
    m_devices.clear();
    m_topology = midiHardwareTopology();
    m_pendingTopology = m_topology;
    Pm_Terminate();
    const auto initialized = Pm_Initialize();
    if (initialized != pmNoError) {
        qWarning() << "PortMidi refresh failed:" << Pm_GetErrorText(initialized);
        return {};
    }
#else
    qDeleteAll(m_allDevices);
    m_allDevices.clear();
    m_devices.clear();
#endif
    int iNumDevices = Pm_CountDevices();

    const PmDeviceInfo* inputDeviceInfo = nullptr;
    const PmDeviceInfo* outputDeviceInfo = nullptr;
    int inputDevIndex = -1;
    int outputDevIndex = -1;
    QMap<int, QString> unassignedOutputDevices;

    // Build a complete list of output devices for later pairing
    for (int i = 0; i < iNumDevices; i++) {
        const PmDeviceInfo* pDeviceInfo = Pm_GetDeviceInfo(i);
        VERIFY_OR_DEBUG_ASSERT(pDeviceInfo) {
            continue;
        }
        if (!recognizeDevice(*pDeviceInfo) || !pDeviceInfo->output) {
            continue;
        }
        qDebug() << " Found output device"
                 << "#" << i << pDeviceInfo->name;
        QString deviceName = pDeviceInfo->name;
        unassignedOutputDevices[i] = deviceName;
    }

    // Search for input devices and pair them with output devices if applicable
    for (int i = 0; i < iNumDevices; i++) {
        const PmDeviceInfo* pDeviceInfo = Pm_GetDeviceInfo(i);
        VERIFY_OR_DEBUG_ASSERT(pDeviceInfo) {
            continue;
        }
        if (!recognizeDevice(*pDeviceInfo) || !pDeviceInfo->input) {
            // Is there a use case for output-only devices such as message
            // displays? Then this condition has to be split and
            // deviceInfo->output also needs to be checked and handled.
            continue;
        }

        qDebug() << " Found input device"
                 << "#" << i << pDeviceInfo->name;
        inputDeviceInfo = pDeviceInfo;
        inputDevIndex = i;

        //Reset our output device variables before we look for one in case we find none.
        outputDeviceInfo = nullptr;
        outputDevIndex = -1;

        //Search for a corresponding output device
        QMapIterator<int, QString> j(unassignedOutputDevices);
        while (j.hasNext()) {
            j.next();

            QString deviceName = inputDeviceInfo->name;
            QString outputName = QString(j.value());

            if (shouldLinkInputToOutput(deviceName, outputName)) {
                outputDevIndex = j.key();
                outputDeviceInfo = Pm_GetDeviceInfo(outputDevIndex);

                unassignedOutputDevices.remove(outputDevIndex);

                qDebug() << "    Linking to output device #" << outputDevIndex << outputName;
                break;
            }
        }

        // So at this point, we either have an input-only MIDI device
        // (outputDeviceInfo == NULL) or we've found a matching output MIDI
        // device (outputDeviceInfo != NULL).

        //.... so create our (aggregate) MIDI device!
        PortMidiController* currentDevice = nullptr;
        const auto name = QString::fromLocal8Bit(inputDeviceInfo->name);
        for (auto* candidate : m_allDevices) {
            if (candidate->getName() == name && !m_devices.contains(candidate)) {
                currentDevice = candidate;
                currentDevice->attachDevices(inputDeviceInfo, outputDeviceInfo, inputDevIndex, outputDevIndex);
                break;
            }
        }
        if (!currentDevice) {
            currentDevice = new PortMidiController(inputDeviceInfo, outputDeviceInfo, inputDevIndex, outputDevIndex);
            m_allDevices.append(currentDevice);
        }
        m_devices.push_back(currentDevice);
    }
    return m_devices;
}
