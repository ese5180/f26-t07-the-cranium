#pragma once

#include <QElapsedTimer>
#include <QHash>
#include <QSet>
#include <QTimer>
#include <QUrl>
#include <cmath>

#include "control/controlobject.h"
#include "control/controlproxy.h"
#include "mixer/playerinfo.h"
#include "track/track.h"
#include "util/fpclassify.h"
#include "widget/rx3keybrowser.h"

namespace rx3 {

// Listening-time ledger. The library owns any explicit USB history writer;
// this class does not count seeks, previews or immediate dominant-deck marks.
class BrowserPlaybackLedger {
  public:
    struct Sample {
        QString group;
        QString identity;
        bool playing;
    };
    static constexpr double kPlayedSeconds = 60.0;

    void advance(const QList<Sample>& samples, double elapsedSeconds) {
        m_playing.clear();
        QSet<QString> present;
        for (const auto& sample : samples) {
            present.insert(sample.group);
            auto& deck = m_decks[sample.group];
            if (deck.identity != sample.identity) {
                deck = {sample.identity, 0, false};
            }
            // Use elapsed listening time, never the seek position or duration.
            // Both ends of an interval must be playing the same loaded track.
            if (sample.playing && deck.playing && std::isfinite(elapsedSeconds) &&
                    elapsedSeconds > 0 && elapsedSeconds <= 1) {
                deck.seconds += elapsedSeconds;
            }
            deck.playing = sample.playing;
            if (sample.identity.isEmpty()) continue;
            if (sample.playing) m_playing.insert(sample.identity);
            if (deck.seconds >= kPlayedSeconds) m_played.insert(sample.identity);
        }
        for (auto it = m_decks.begin(); it != m_decks.end();) {
            if (!present.contains(it.key())) it = m_decks.erase(it);
            else ++it;
        }
    }
    bool isPlaying(const QString& identity) const { return m_playing.contains(identity); }
    bool wasPlayed(const QString& identity) const { return m_played.contains(identity); }

  private:
    struct Deck { QString identity; double seconds; bool playing; };
    QHash<QString, Deck> m_decks;
    QSet<QString> m_playing;
    QSet<QString> m_played;
};

// Immediate performance-session tags, deliberately independent of the 60-second
// listening history above. Never serialized to a profile, database or music USB.
class BrowserPlayedTags {
  public:
    struct Sample {
        QString group;
        QString identity;
        bool playing;
        double volume;
    };
    void observe(const QList<Sample>& samples) {
        QHash<QString, QString> active;
        for (const auto& sample : samples) {
            if (!sample.identity.isEmpty() && sample.playing &&
                    util_isfinite(sample.volume) && sample.volume > 0) {
                active.insert(sample.group, sample.identity);
                if (m_resetHeld.value(sample.group) != sample.identity) m_played.insert(sample.identity);
            }
        }
        // A manual reset must not be undone by the next timer tick. A track
        // already on air becomes eligible again after stopping/closing its fader.
        for (auto it = m_resetHeld.begin(); it != m_resetHeld.end();) {
            if (active.value(it.key()) != it.value()) it = m_resetHeld.erase(it);
            else ++it;
        }
        m_active = std::move(active);
    }
    void reset() { m_played.clear(); m_resetHeld = m_active; }
    bool contains(const QString& identity) const { return m_played.contains(identity); }
    int count() const { return m_played.size(); }

  private:
    QSet<QString> m_played;
    QHash<QString, QString> m_active, m_resetHeld;
};

class BrowserPlaybackState : public QObject {
  public:
    explicit BrowserPlaybackState(QObject* parent, UserSettingsPointer config = {})
            : QObject(parent), m_config(std::move(config)) {
        m_colorEnabled = !m_config || m_config->getValue(
                ConfigKey("[Cranium]", "PlayedTrackColor"), true);
        m_elapsed.start();
        connect(&m_timer, &QTimer::timeout, this, [this] { refresh(); });
        connect(&PlayerInfo::instance(), &PlayerInfo::trackChanged,
                this, [this] { refresh(); });
        m_timer.start(100);
    }
    static QString identity(const TrackPointer& track) {
        if (!track) return {};
        const auto& binding = track->getSourceBinding();
        if (binding.sourceType() == mixxx::SourceType::RekordboxUsb) {
            QUrl url;
            url.setScheme(QStringLiteral("rekordbox-usb"));
            url.setHost(binding.sessionIdentifier().uuid().toString(QUuid::WithoutBraces));
            url.setPath(QStringLiteral("/track/%1").arg(binding.rekordboxId()));
            return url.toString();
        }
        return QUrl::fromLocalFile(track->getLocation()).toString();
    }
    bool isPlaying(const QUrl& url) const { return m_ledger.isPlaying(url.toString()); }
    bool wasPlayed(const QUrl& url) const {
        return m_colorEnabled && m_tags.contains(url.toString());
    }
    bool playedColorEnabled() const { return m_colorEnabled; }
    void setPlayedColorEnabled(bool enabled) {
        m_colorEnabled = enabled;
        if (m_config) {
            m_config->setValue(ConfigKey("[Cranium]", "PlayedTrackColor"), enabled);
            m_config->save();
        }
    }
    KeyReference keyReference() const { return m_keyReference; }
    int playedTagCount() const { return m_tags.count(); }
    void resetPlayedTags() { refresh(); m_tags.reset(); }
    const QList<TrackPointer>& playedTracks() const {return m_playedTracks;}

  private:
    void watchDeck(const QString& group) {
        if (m_controls.contains(group)) return;
        auto& values = m_controls[group];
        for (const auto& item : {"play", "cue_preview", "volume", "sync_leader"}) {
            auto* control = new ControlProxy(group, item, this, ControlFlag::NoAssertIfMissing);
            values.insert(item, control->get());
            // Remember event values: a brief play/pause between polling ticks
            // still counts. ControlProxy queues audio-thread changes to this UI
            // owner; no audio processing or filesystem work runs in this path.
            control->connectValueChanged(this, [this, group, item](double value) {
                m_controls[group][item] = value;
                refresh();
            });
        }
    }
    void refresh() {
        QList<BrowserPlaybackLedger::Sample> samples;
        QList<BrowserPlayedTags::Sample> tags;
        const auto loaded = PlayerInfo::instance().getLoadedTracks();
        for (auto it = loaded.cbegin(); it != loaded.cend(); ++it) {
            // Preview players and samplers never mark browser tracks as played.
            if (!it.key().startsWith(QStringLiteral("[Channel"))) continue;
            watchDeck(it.key());
            const auto& controls = m_controls[it.key()];
            const bool available = it.value() && it.value()->isSourceAvailableForPlayback();
            const bool playing = available && controls.value("play") > 0 &&
                    controls.value("cue_preview") == 0;
            const auto key = identity(it.value());
            samples.append({it.key(), key, playing});
            tags.append({it.key(), key, playing, controls.value("volume")});
        }
        std::array<KeyReferenceDeck, 2> referenceDecks;
        for (int index = 0; index < 2; ++index) {
            const auto group = QString("[Channel%1]").arg(index+1);
            const auto track = loaded.value(group);
            const auto values = m_controls.value(group);
            const auto master = ConfigKey("[RX3Display]", QString("master%1").arg(index+1));
            referenceDecks[index] = {track && track->isSourceAvailableForPlayback(),
                    values.value("play") > 0 && values.value("cue_preview") == 0,
                    values.value("sync_leader") > 0,
                    ControlObject::exists(master) && ControlObject::get(master) > 0,
                    track ? track->getKey() : kUnknownKey};
        }
        m_keyReference = selectKeyReference(referenceDecks, m_keyReference.deck);
        m_ledger.advance(samples, m_elapsed.restart() / 1000.0);
        m_tags.observe(tags);
        for(auto it=loaded.cbegin();it!=loaded.cend();++it) {
            if(!it.key().startsWith("[Channel") || !it.value()) continue;
            const auto key=identity(it.value());
            if(m_ledger.wasPlayed(key) && !m_recordedIdentities.contains(key)) {
                m_recordedIdentities.insert(key);m_playedTracks.append(it.value());
            }
        }
    }
    QTimer m_timer;
    QElapsedTimer m_elapsed;
    BrowserPlaybackLedger m_ledger;
    BrowserPlayedTags m_tags;
    KeyReference m_keyReference;
    UserSettingsPointer m_config;
    bool m_colorEnabled = true;
    QHash<QString, QHash<QString, double>> m_controls;
    QList<TrackPointer> m_playedTracks;
    QSet<QString> m_recordedIdentities;
};

} // namespace rx3
