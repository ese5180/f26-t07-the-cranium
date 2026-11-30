#pragma once

inline void WRx3Browser::showKeyFacetPage() {
    m_level=BrowserLevel::FacetValues;m_sidebar->hide();m_library->hide();
    m_leftColumn->show();m_emptySpace->hide();m_facets->show();m_preview->show();
    m_focus=NavigationTarget::Facets;m_facets->setFocus();
    m_lastKeyReference={-1,rx3::kUnknownKey};
    updateKeyPreview();updateKeyHighlights(true);refreshTable();updateNavigationHighlight();
}
inline void WRx3Browser::showKeyValues(rx3::MusicalKey selected) {
    m_facetField="key";m_facetTracks.clear();m_facets->clear();
    const auto reference=m_backend?m_backend->browserPlaybackState()->keyReference():rx3::KeyReference{};
    if(selected==rx3::kUnknownKey) selected=reference.key;
    int selectedRow=0;
    for(auto key:rx3::KeyBrowserIndex::anchors()) {
        const auto primary=KeyUtils::keyToString(key);
        const auto code=KeyUtils::keyToString(key,KeyUtils::KeyNotation::Lancelot);
        const auto text=primary==code?primary:primary+" · "+code;
        auto* item=new QListWidgetItem(text,m_facets);
        item->setData(rx3::kKeyAnchorRole,int(key));
        item->setData(rx3::kKeyRangeRole,QVariantList{int(key)});
        item->setToolTip(QString("%1 tracks in this key. Open for related-key ranges.").arg(m_keyIndex.tracks({key}).size()));
        if(key==selected) selectedRow=m_facets->count()-1;
    }
    if(!m_keyIndex.unknown().isEmpty()) {
        const auto text=QString("UNKNOWN KEY");auto* item=new QListWidgetItem(text,m_facets);
        item->setData(rx3::kKeyAnchorRole,int(rx3::kUnknownKey));
        item->setData(rx3::kKeyRangeRole,QVariantList{});
        m_facetTracks.insert(text,m_keyIndex.unknown());
    }
    m_leftHeader->setText("KEY");m_breadcrumb->setText("KEY");
    m_facets->setCurrentRow(selectedRow);showKeyFacetPage();m_facets->scrollToItem(m_facets->currentItem());
}
inline void WRx3Browser::showKeyRanges(rx3::MusicalKey key) {
    if(key==rx3::kUnknownKey) return;
    m_keyAnchor=key;m_facetField="key_ranges";m_facetTracks.clear();m_facets->clear();
    const QStringList names{"SAME KEY","RELATED KEY 1","RELATED KEY 2","RELATED KEY 3"};
    for(int level=0;level<4;++level) {
        const auto keys=rx3::relatedKeyRange(key,level);const auto ids=m_keyIndex.tracks(keys);
        const auto label=rx3::keyRangeLabel(keys);m_facetTracks.insert(label,ids);
        auto* item=new QListWidgetItem(label,m_facets);QVariantList values;
        for(auto value:keys) values.append(int(value));
        item->setData(rx3::kKeyRangeRole,values);
        item->setToolTip(QString("%1 · %2 tracks").arg(names[level]).arg(ids.size()));
    }
    m_breadcrumb->setText("KEY / "+KeyUtils::keyToString(key));
    m_facets->setCurrentRow(0);showKeyFacetPage();
}
inline void WRx3Browser::updateKeyPreview() {
    if(!m_facets->currentItem()) return;
    const auto values=m_facets->currentItem()->data(rx3::kKeyRangeRole).toList();
    if(m_facetField=="key" && !values.isEmpty()) {
        const auto key=static_cast<rx3::MusicalKey>(values[0].toInt());QStringList rows;
        for(int level=0;level<4;++level) rows.append(rx3::keyRangeLabel(rx3::relatedKeyRange(key,level)));
        setPreview("RELATED KEY · TAP A RANGE",rows);
        for(int level=0;level<4;++level) {
            QVariantList keys;for(auto value:rx3::relatedKeyRange(key,level)) keys.append(int(value));
            m_previewTracks->item(level,0)->setData(rx3::kKeyRangeRole,keys);
        }
    } else {
        const auto ids=m_facetTracks.value(m_facets->currentItem()->text());
        setPreview(QString("TRACK · %1 RESULTS").arg(ids.size()),m_keyIndex.previewTitles(ids));
    }
    updateKeyHighlights(true);
}
inline void WRx3Browser::updateKeyHighlights(bool force) {
    if(m_selectedCategory!="KEY" || (m_facetField!="key" && m_facetField!="key_ranges")) return;
    const auto reference=m_backend?m_backend->browserPlaybackState()->keyReference():rx3::KeyReference{};
    if(!force && reference==m_lastKeyReference) return;
    applyKeyHighlights(reference);
}
inline void WRx3Browser::applyKeyHighlights(rx3::KeyReference reference) {
    m_lastKeyReference=reference;
    const auto colorFor=[reference](const QVariantList& values) {
        QList<rx3::MusicalKey> keys;
        for(const auto& value:values) keys.append(static_cast<rx3::MusicalKey>(value.toInt()));
        return rx3::keyRangeMatches(keys,reference.key)?QColor("#01FF02"):QColor("#FFFFFF");
    };
    for(int row=0;row<m_facets->count();++row) {
        auto* item=m_facets->item(row);const auto values=item->data(rx3::kKeyRangeRole).toList();
        item->setForeground(colorFor(values));
        const bool exact=reference.key!=rx3::kUnknownKey && values.size()==1 && values[0].toInt()==int(reference.key);
        item->setData(rx3::kKeyReferenceRole,exact);auto font=item->font();font.setBold(exact);item->setFont(font);
    }
    if(m_facetField=="key") for(int row=0;row<m_previewTracks->rowCount();++row)
        if(auto* item=m_previewTracks->item(row,0)) item->setForeground(colorFor(item->data(rx3::kKeyRangeRole).toList()));
    const auto label=reference.deck?QString("DECK %1 · %2").arg(reference.deck).arg(reference.key==rx3::kUnknownKey?
            QString("NO KEY"):KeyUtils::keyToString(reference.key)):QString("NO DECK LOADED");
    m_leftHeader->setText("KEY · "+label);
    m_facets->viewport()->update();m_previewTracks->viewport()->update();
}
