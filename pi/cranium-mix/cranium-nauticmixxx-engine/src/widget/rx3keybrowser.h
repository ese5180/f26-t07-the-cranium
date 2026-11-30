#pragma once

#include <QHash>
#include <QSet>
#include <QStringList>
#include <array>
#include <algorithm>

#include "library/rekordbox/rekordboxruntimecatalog.h"
#include "track/keyutils.h"

namespace rx3 {
inline constexpr int kKeyRangeRole = Qt::UserRole + 41;
inline constexpr int kKeyAnchorRole = Qt::UserRole + 42;
inline constexpr int kKeyReferenceRole = Qt::UserRole + 43;
using MusicalKey = mixxx::track::io::key::ChromaticKey;
inline constexpr auto kUnknownKey = mixxx::track::io::key::INVALID;

// A display label can spell an enharmonic key twice (F♯/G♭). Accept that
// only when every spelling identifies the same key; do not guess slash chords.
inline MusicalKey keyFromBrowserText(const QString& text) {
    const auto parsed=KeyUtils::guessKeyFromText(text);
    if(parsed!=kUnknownKey) return parsed;
    const auto aliases=text.split('/');
    if(aliases.size()<2) return kUnknownKey;
    auto key=kUnknownKey;
    for(const auto& alias:aliases) {
        const auto candidate=KeyUtils::guessKeyFromText(alias.trimmed());
        if(candidate==kUnknownKey || (key!=kUnknownKey && candidate!=key)) return kUnknownKey;
        key=candidate;
    }
    return key;
}

// Same / Related 1 / Related 2 / Related 3, as documented by rekordbox.
// In Camelot notation, 2A expands to 2A,2B,1A,3A,1B,3B.
inline QList<MusicalKey> relatedKeyRange(MusicalKey key, int level) {
    const auto all = KeyUtils::getCompatibleKeys(key);
    if (all.size() != 6 || level < 0 || level > 3) return {};
    QList<MusicalKey> result{all[0]};
    if (level >= 1) result << all[1];
    if (level >= 2) result << all[4] << all[2];
    if (level >= 3) result << all[5] << all[3];
    return result;
}
inline bool keyRangeMatches(const QList<MusicalKey>& keys, MusicalKey reference) {
    if (keys.isEmpty() || reference == kUnknownKey) return false;
    const auto allowed = relatedKeyRange(reference, 3);
    return std::all_of(keys.cbegin(), keys.cend(),
            [&allowed](MusicalKey key){return allowed.contains(key);});
}
inline QString keyRangeLabel(const QList<MusicalKey>& keys) {
    QStringList names;
    for (auto key : keys) {
        auto label=KeyUtils::keyToString(key);
        if(label.contains('/') && keyFromBrowserText(label)==key) label=label.section('/',0,0);
        names << label;
    }
    return names.join(", ");
}

// Build once per chosen catalog, not once per hover or UI tick. Aliases such as
// G#m, Abm and 1A share a bucket. Missing/unrecognized metadata stays separate.
class KeyBrowserIndex {
  public:
    void build(const QHash<quint32, mixxx::rekordbox::RuntimeTrack>& tracks) {
        m_ids.clear();m_unknown.clear();m_ranges.clear();m_titles.clear();
        for (auto it = tracks.cbegin(); it != tracks.cend(); ++it) {
            m_titles.insert(it.key(),it->title);
            auto key = keyFromBrowserText(it->key);
            if (key == kUnknownKey) m_unknown.append(it.key());
            else m_ids[int(key)].append(it.key());
        }
        for (auto& ids : m_ids) std::sort(ids.begin(), ids.end());
        std::sort(m_unknown.begin(), m_unknown.end());
    }
    QList<quint32> tracks(const QList<MusicalKey>& keys) const {
        QStringList signature;for (auto key : keys) signature << QString::number(int(key));
        const auto cacheKey=signature.join(',');
        const auto cached=m_ranges.constFind(cacheKey);if(cached!=m_ranges.cend())return *cached;
        QSet<quint32> unique;
        for (auto key : keys) for (auto id : m_ids.value(int(key))) unique.insert(id);
        auto ids = unique.values();std::sort(ids.begin(), ids.end());
        m_ranges.insert(cacheKey,ids);return ids;
    }
    QStringList previewTitles(const QList<quint32>& ids) const {
        QStringList titles;
        for(int i=0;i<qMin(12,ids.size());++i) titles << m_titles.value(ids[i]);
        return titles;
    }
    const QList<quint32>& unknown() const {return m_unknown;}
    static QList<MusicalKey> anchors() {
        QList<MusicalKey> keys;
        for (int number = 1; number <= 12; ++number)
            for (auto suffix : {"A", "B"}) keys << KeyUtils::guessKeyFromText(QString::number(number) + suffix);
        return keys;
    }
  private:
    QHash<int, QList<quint32>> m_ids;
    QHash<quint32,QString> m_titles;
    QList<quint32> m_unknown;
    mutable QHash<QString,QList<quint32>> m_ranges;
};

struct KeyReference {
    int deck = 0;
    MusicalKey key = kUnknownKey;
    bool operator==(const KeyReference&) const = default;
};
struct KeyReferenceDeck {
    bool loaded = false, playing = false, syncMaster = false, displayMaster = false;
    MusicalKey key = kUnknownKey;
};
inline KeyReference selectKeyReference(const std::array<KeyReferenceDeck, 2>& decks, int previous) {
    // Prefer a playing sync master, then the skin's displayed playing MASTER.
    // A paused deck cannot mask the other deck once that deck starts playing.
    for (auto flag : {&KeyReferenceDeck::syncMaster, &KeyReferenceDeck::displayMaster})
        for (int i = 0; i < 2; ++i)
            if (decks[i].loaded && decks[i].playing && decks[i].*flag) return {i + 1, decks[i].key};
    if (previous >= 1 && previous <= 2 && decks[previous-1].loaded && decks[previous-1].playing)
        return {previous, decks[previous-1].key};
    for (int i = 0; i < 2; ++i) if (decks[i].loaded && decks[i].playing) return {i + 1, decks[i].key};
    // Retain a loaded reference while paused, like a deck's loaded-key readout.
    for (int i = 0; i < 2; ++i) if (decks[i].loaded && decks[i].displayMaster) return {i + 1, decks[i].key};
    if (previous >= 1 && previous <= 2 && decks[previous-1].loaded) return {previous, decks[previous-1].key};
    for (int i = 0; i < 2; ++i) if (decks[i].loaded) return {i + 1, decks[i].key};
    return {};
}
} // namespace rx3
