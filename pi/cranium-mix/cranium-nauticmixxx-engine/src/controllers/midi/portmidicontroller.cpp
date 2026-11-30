#include "controllers/midi/portmidicontroller.h"

#include "controllers/midi/midiutils.h"
#include "moc_portmidicontroller.cpp"

namespace {
const QString kUnknownControllerName = QStringLiteral("Unknown PortMidiController");
} // namespace

PortMidiController::PortMidiController(const PmDeviceInfo* inputDeviceInfo,
        const PmDeviceInfo* outputDeviceInfo,
        int inputDeviceIndex,
        int outputDeviceIndex)
        : MidiController((inputDeviceInfo || outputDeviceInfo)
                          ? QString::fromLocal8Bit(inputDeviceInfo
                                            ? inputDeviceInfo->name
                                            : outputDeviceInfo->name)
                          : kUnknownControllerName),
          m_cReceiveMsg_index(0),
          m_bInSysex(false) {
    for (int k = 0; k < MIXXX_PORTMIDI_BUFFER_LEN; ++k) {
        m_midiBuffer[k] = {0, 0};
    }

    // Note: We prepend the input stream's index to the device's name to prevent
    // duplicate devices from causing mayhem.
    //setDeviceName(QString("%1. %2").arg(QString::number(m_iInputDeviceIndex), inputDeviceInfo->name));
    attachDevices(inputDeviceInfo, outputDeviceInfo, inputDeviceIndex, outputDeviceIndex);
}

void PortMidiController::detachDevices() {
    if (isOpen()) close();
    // Both wrappers must be gone before Pm_Terminate invalidates their info.
    m_pInputDevice.reset();
    m_pOutputDevice.reset();
    setInputDevice(false);
    setOutputDevice(false);
}

void PortMidiController::attachDevices(const PmDeviceInfo* inputDeviceInfo,
        const PmDeviceInfo* outputDeviceInfo, int inputDeviceIndex, int outputDeviceIndex) {
    DEBUG_ASSERT(!isOpen());
    setInputDevice(inputDeviceInfo && inputDeviceInfo->input);
    setOutputDevice(outputDeviceInfo && outputDeviceInfo->output);
    m_pInputDevice.reset(inputDeviceInfo ? new PortMidiDevice(inputDeviceInfo, inputDeviceIndex) : nullptr);
    m_pOutputDevice.reset(outputDeviceInfo ? new PortMidiDevice(outputDeviceInfo, outputDeviceIndex) : nullptr);
}

PortMidiController::~PortMidiController() {
    if (isOpen()) {
        close();
    }
}

QVariantMap PortMidiController::inputHealth() const {
    return {{"input_events", QVariant::fromValue(m_inputEvents)},
            {"input_messages", QVariant::fromValue(m_channelMessages)},
            {"read_calls", QVariant::fromValue(m_readCalls)},
            {"read_errors", QVariant::fromValue(m_readErrors)},
            {"open_attempts", m_openAttempts},
            {"open_age_ms", m_inputClock.isValid() ? m_inputClock.elapsed() : qint64(0)},
            {"last_input_error", m_lastInputError},
            {"last_input_status", m_lastInputStatus},
            {"last_input_control", m_lastInputControl},
            {"last_input_value", m_lastInputValue}};
}

int PortMidiController::open() {
    if (isOpen()) {
        qCWarning(m_logBase) << "PortMIDI device" << getName() << "already open";
        return -1;
    }

    if (!m_pInputDevice || getName() == MIXXX_PORTMIDI_NO_DEVICE_STRING) {
        return -1;
    }

    m_bInSysex = false;
    m_cReceiveMsg_index = 0;
    ++m_openAttempts;
    m_inputClock.start();
    m_readCalls = m_inputEvents = m_channelMessages = m_readErrors = 0;
    m_lastInputError.clear();
    m_lastInputStatus = m_lastInputControl = m_lastInputValue = -1;

    if (m_pInputDevice && isInputDevice()) {
        qCInfo(m_logBase) << "PortMidiController: Opening"
                          << m_pInputDevice->info()->name << "index"
                          << m_pInputDevice->index() << "for input";
        PmError err = m_pInputDevice->openInput(MIXXX_PORTMIDI_BUFFER_LEN);

        if (err != pmNoError) {
            qCWarning(m_logBase) << "PortMidi error:" << Pm_GetErrorText(err);
            return -2;
        }
    }
    if (m_pOutputDevice && isOutputDevice()) {
        qCInfo(m_logBase) << "PortMidiController: Opening"
                          << m_pOutputDevice->info()->name << "index"
                          << m_pOutputDevice->index() << "for output";

        PmError err = m_pOutputDevice->openOutput();
        if (err != pmNoError) {
            qCWarning(m_logBase) << "PortMidi error:" << Pm_GetErrorText(err);
            if (m_pInputDevice && m_pInputDevice->isOpen()) m_pInputDevice->close();
            return -2;
        }
    }
    startEngine();
    // Initial LED/state output handlers must see an open transport. A failed
    // script initialization is not a working connection: close it for retry.
    setOpen(true);
    if (!applyMapping()) {
        close();
        return -3;
    }
    return 0;
}

int PortMidiController::close() {
    if (!isOpen()) {
        qCWarning(m_logBase) << "PortMIDI device" << getName() << "already closed";
        return -1;
    }

    stopEngine();
    MidiController::close();

    int result = 0;

    if (m_pInputDevice && m_pInputDevice->isOpen()) {
        PmError err = m_pInputDevice->close();
        if (err != pmNoError) {
            qCWarning(m_logBase) << "PortMidi error:" << Pm_GetErrorText(err);
            result = -1;
        }
    }

    if (m_pOutputDevice && m_pOutputDevice->isOpen()) {
        PmError err = m_pOutputDevice->close();
        if (err != pmNoError) {
            qCWarning(m_logBase) << "PortMidi error:" << Pm_GetErrorText(err);
            result = -1;
        }
    }

    setOpen(false);
    return result;
}

bool PortMidiController::poll() {
    // Poll the controller for new data if it's an input device
    if (m_pInputDevice.isNull() || !m_pInputDevice->isOpen()) {
        return false;
    }

    ++m_readCalls;
    int numEvents = m_pInputDevice->read(m_midiBuffer, MIXXX_PORTMIDI_BUFFER_LEN);

    //qDebug() << "PortMidiController::poll()" << numEvents;

    if (numEvents < 0) {
        ++m_readErrors;
        m_lastInputError = QString::fromUtf8(Pm_GetErrorText((PmError)numEvents));
        qCWarning(m_logInput) << "PortMidi error:" << Pm_GetErrorText((PmError)numEvents);
        // A stale boot-time stream may open successfully but fail every read.
        // Stop its scripts/output and let the manager recover it. A buffer
        // overflow is transient and does not require reopening the device.
        if (numEvents != pmBufferOverflow) close();
        return false;
    }

    if (numEvents > 0) {
        if (m_inputEvents == 0 && getName().contains("DDJ-FLX4", Qt::CaseInsensitive))
            qCInfo(m_logBase) << "CRANIUM FLX4 first input received after"
                             << m_inputClock.elapsed() << "ms; polls:" << m_readCalls;
        m_inputEvents += numEvents;
    }

    for (int i = 0; i < numEvents; i++) {
        unsigned char status = Pm_MessageStatus(m_midiBuffer[i].message);
        mixxx::Duration timestamp = mixxx::Duration::fromMillis(m_midiBuffer[i].timestamp);

        if ((status & 0xF8) == 0xF8) {
            // Handle real-time MIDI messages at any time
            receivedShortMessage(status, 0, 0, timestamp);
            continue;
        }

        reprocessMessage:

        if (!m_bInSysex) {
            if (status == 0xF0) {
                m_bInSysex = true;
                status = 0;
            } else {
                //unsigned char channel = status & 0x0F;
                unsigned char note = Pm_MessageData1(m_midiBuffer[i].message);
                unsigned char velocity = Pm_MessageData2(m_midiBuffer[i].message);
                if (status >= 0x80 && status <= 0xef) {
                    ++m_channelMessages;
                    m_lastInputStatus = status;
                    m_lastInputControl = note;
                    m_lastInputValue = velocity;
                    if (m_channelMessages <= 8 && getName().contains("DDJ-FLX4", Qt::CaseInsensitive))
                        qCInfo(m_logBase) << "CRANIUM FLX4 input packet:"
                                         << Qt::hex << int(status) << int(note) << int(velocity);
                }
                receivedShortMessage(status, note, velocity, timestamp);
            }
        }

        if (m_bInSysex) {
            // Abort (drop) the current System Exclusive message if a
            //  non-realtime status byte was received
            if (status > 0x7F && status < 0xF7) {
                m_bInSysex = false;
                m_cReceiveMsg_index = 0;
                qCWarning(m_logInput) << "Buggy MIDI device: SysEx interrupted!";
                goto reprocessMessage;    // Don't lose the new message
            }

            // Collect bytes from PmMessage
            uint8_t data = 0;
            for (int shift = 0; shift < 32 &&
                    (data != MidiUtils::opCodeValue(MidiOpCode::EndOfExclusive));
                    shift += 8) {
                // TODO(rryan): This prevents buffer overflow if the sysex is
                // larger than 1024 bytes. I don't want to radically change
                // anything before the 2.0 release so this will do for now.
                data = (m_midiBuffer[i].message >> shift) & 0xFF;
                if (m_cReceiveMsg_index < MIXXX_SYSEX_BUFFER_LEN) {
                    m_cReceiveMsg[m_cReceiveMsg_index++] = data;
                }
            }

            // End System Exclusive message if the EOX byte was received
            if (data == MidiUtils::opCodeValue(MidiOpCode::EndOfExclusive)) {
                m_bInSysex = false;
                const char* buffer = reinterpret_cast<const char*>(m_cReceiveMsg);
                receive(QByteArray::fromRawData(buffer, m_cReceiveMsg_index),
                        timestamp);
                m_cReceiveMsg_index = 0;
            }
        }
    }
    return numEvents > 0;
}

void PortMidiController::sendShortMsg(unsigned char status, unsigned char byte1,
                                      unsigned char byte2) {
    if (m_pOutputDevice.isNull() || !m_pOutputDevice->isOpen()) {
        return;
    }

    unsigned int word = (((unsigned int)byte2) << 16) |
                         (((unsigned int)byte1) << 8) | status;

    PmError err = m_pOutputDevice->writeShort(word);
    if (err == pmNoError) {
        qCDebug(m_logOutput) << QStringLiteral("outgoing: ")
                             << MidiUtils::formatMidiOpCode(getName(),
                                        status,
                                        byte1,
                                        byte2,
                                        MidiUtils::channelFromStatus(status),
                                        MidiUtils::opCodeFromStatus(status));
    } else {
        // Use two qWarnings() to ensure line break works on all operating systems
        qCWarning(m_logOutput) << "Error sending short message"
                               << MidiUtils::formatMidiOpCode(getName(),
                                          status,
                                          byte1,
                                          byte2,
                                          MidiUtils::channelFromStatus(status),
                                          MidiUtils::opCodeFromStatus(status));
        qCWarning(m_logOutput) << "PortMidi error:" << Pm_GetErrorText(err);
    }
}

void PortMidiController::sendBytes(const QByteArray& data) {
    // PortMidi does not receive a length argument for the buffer we provide to
    // Pm_WriteSysEx. Instead, it scans for a MidiOpCode::EndOfExclusive byte
    // to know when the message is over. If one is not provided, it will
    // overflow the buffer and cause a segfault.
    if (!data.endsWith(MidiUtils::opCodeValue(MidiOpCode::EndOfExclusive))) {
        qCDebug(m_logOutput) << "SysEx message does not end with 0xF7 -- ignoring.";
        return;
    }

    if (m_pOutputDevice.isNull() || !m_pOutputDevice->isOpen()) {
        return;
    }

    PmError err = m_pOutputDevice->writeSysEx((unsigned char*)data.constData());
    if (err == pmNoError) {
        qCDebug(m_logOutput) << QStringLiteral("outgoing: ")
                             << MidiUtils::formatSysexMessage(getName(), data);
    } else {
        // Use two qWarnings() to ensure line break works on all operating systems
        qCWarning(m_logOutput) << "Error sending SysEx message:"
                               << MidiUtils::formatSysexMessage(getName(), data);
        qCWarning(m_logOutput) << "PortMidi error:" << Pm_GetErrorText(err);
    }
}
