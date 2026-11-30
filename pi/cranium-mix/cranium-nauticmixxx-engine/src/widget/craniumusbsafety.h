#pragma once
#include <QDir>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QProcess>
#include <QRegularExpression>
#include <QSaveFile>
#include <QStorageInfo>
#include <QTimer>
#include <QThreadPool>
#include <QtConcurrentRun>
#include <functional>
#include <memory>
#include <utility>

namespace rx3 {
// Called on a worker. History belongs on internal storage, never in export.pdb.
inline QString saveLocalHistory(const QString& base, const QString& session,
        const QString& name, const QJsonArray& tracks) {
    if (!QRegularExpression("^[a-fA-F0-9-]{32,38}$").match(session).hasMatch())
        return "Invalid history session.";
    if (tracks.size()>50000 || !QDir().mkpath(base)) return "Cannot save local history.";
    QSaveFile file(QDir(base).filePath(session+".json"));file.setDirectWriteFallback(false);
    const auto bytes=QJsonDocument(QJsonObject{{"session",session},{"name",name},{"tracks",tracks}}).toJson();
    if(!file.open(QIODevice::WriteOnly)||file.write(bytes)!=bytes.size()||!file.commit()) return file.errorString();
    return {};
}
inline QFuture<QString> saveLocalHistoryAsync(const QString& appDataDirectory,
        const QString& session, const QString& name, const QJsonArray& tracks,
        QThreadPool* pool = QThreadPool::globalInstance()) {
    // Materialize an owning QString BEFORE crossing the worker boundary.
    // With QT_USE_QSTRINGBUILDER, auto(path() + suffix) holds references to a
    // destroyed temporary and later causes invalid allocations/path contents.
    const QString base = QDir(appDataDirectory).filePath(QStringLiteral("cranium-history"));
    return QtConcurrent::run(pool, [base, session, name, tracks] {
        return saveLocalHistory(base, session, name, tracks);
    });
}
inline QString ejectRefusal(const QString& root,const QByteArray& device,bool busy) {
    if(busy) return "Stop and unload this USB's decks and previews before ejecting. Stop recording first.";
    if(QDir::cleanPath(root)!=root || !(root.startsWith("/media/")||root.startsWith("/run/media/")) ||
            !QRegularExpression("^/dev/sd[a-z]+[0-9]+$").match(QString::fromLocal8Bit(device)).hasMatch())
        return "Select a mounted music USB in SOURCE first.";
    return {};
}
// No shell, force, lazy unmount or power-off of sibling partitions/devices.
// A successful unmount is the only condition under which we say safe to remove.
inline void unmountMusicUsb(QObject* owner,const QString& root,const QByteArray& device,
        std::function<void(QString)> complete) {
#if defined(Q_OS_LINUX)
    const QStorageInfo volume(root);
    if(!volume.isValid()||!volume.isReady()||QDir::cleanPath(volume.rootPath())!=QDir::cleanPath(root)||volume.device()!=device) {
        complete("USB changed; select it again.");return;
    }
    auto* process=new QProcess(owner);auto* timer=new QTimer(process);timer->setSingleShot(true);
    auto done=std::make_shared<bool>(false);
    const auto finish=[process,timer,done,complete](QString error) {
        if(std::exchange(*done,true))return;timer->stop();complete(error);process->deleteLater();
    };
    QObject::connect(process,qOverload<int,QProcess::ExitStatus>(&QProcess::finished),owner,
        [process,finish](int code,QProcess::ExitStatus status){
            finish(code==0&&status==QProcess::NormalExit?QString():
                "USB was not ejected. It may still be in use. "+QString::fromLocal8Bit(process->readAllStandardError()).left(160));
        });
    QObject::connect(process,&QProcess::errorOccurred,owner,[finish](QProcess::ProcessError error){if(error==QProcess::FailedToStart)finish("USB eject service is unavailable.");});
    QObject::connect(timer,&QTimer::timeout,owner,[process,finish]{process->kill();finish("USB eject timed out. Keep it connected and try again.");});
    process->start("/usr/bin/udisksctl",{"unmount","--block-device",QString::fromLocal8Bit(device),"--no-user-interaction"});timer->start(20000);
#else
    Q_UNUSED(owner);Q_UNUSED(root);Q_UNUSED(device);complete("USB eject is available on the CRANIUM device.");
#endif
}
}
