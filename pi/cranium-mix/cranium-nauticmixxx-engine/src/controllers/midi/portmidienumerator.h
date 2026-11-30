#pragma once

#include "controllers/midi/midienumerator.h"
#include <QStringList>
#include <QElapsedTimer>

class PortMidiController;

/// This class handles discovery and enumeration of DJ controllers that appear under the PortMIDI cross-platform API.
class PortMidiEnumerator : public MidiEnumerator {
    Q_OBJECT
  public:
    PortMidiEnumerator();
    ~PortMidiEnumerator() override;

    QList<Controller*> queryDevices() override;
    virtual bool needsRefresh();

  private:
    friend class CraniumMidiDiscoveryTestAccess;
    bool needsRefreshAt(const QStringList& current, qint64 nowMs);
    void recordScanAt(qint64 nowMs);
    // Retain detached objects until shutdown to protect preference-page pointers.
    QList<PortMidiController*> m_allDevices;
    QList<Controller*> m_devices;
    QStringList m_topology;
    QStringList m_pendingTopology;
    bool m_hasScanned=false;
    QElapsedTimer m_refreshClock;
    int m_emptyScanAttempts = 0;
    qint64 m_retryEmptyAtMs = 0;
};

// For testing.
bool shouldLinkInputToOutput(const QString& input_name,
        const QString& output_name);

// Hardware port definitions only; excludes subscribers and our own clients.
QStringList portMidiKernelTopology(const QString& clients);
