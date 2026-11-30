#pragma once

#include <QDebug>
#include <QException>
#include <QFuture>
#include <QString>
#include <exception>
#include <optional>

namespace cranium {

// Call only from a finished callback. QtConcurrent rethrows worker exceptions
// when results are read; an exception escaping a Qt event handler terminates
// the application. Keep failure local to the optional browser/history task.
template<typename T>
std::optional<T> finishedFutureResult(
        const QFuture<T>& future, const QString& task, QString* error = nullptr) {
    if (error) error->clear();
    auto fail = [&](const QString& reason) -> std::optional<T> {
        qWarning() << "CRANIUM background task failed:" << task << reason;
        if (error) *error = task + QStringLiteral(": ") + reason;
        return std::nullopt;
    };
    try {
        if (!future.isFinished()) return fail(QStringLiteral("Result is not ready"));
        auto finished = future;
        finished.waitForFinished(); // Already finished; surfaces worker exceptions.
        if (finished.isCanceled() || finished.resultCount() == 0)
            return fail(QStringLiteral("Task cancelled or returned no result"));
        return finished.result();
    } catch (const QUnhandledException& exception) {
        try {
            if (exception.exception()) std::rethrow_exception(exception.exception());
        } catch (const std::exception& nested) {
            return fail(QString::fromUtf8(nested.what()));
        } catch (...) {
            return fail(QStringLiteral("Unknown worker exception"));
        }
        return fail(QStringLiteral("Unhandled worker exception"));
    } catch (const std::exception& exception) {
        return fail(QString::fromUtf8(exception.what()));
    } catch (...) {
        return fail(QStringLiteral("Unknown worker exception"));
    }
}

inline QString finishedFutureError(const QFuture<QString>& future, const QString& task) {
    QString error;
    const auto result = finishedFutureResult(future, task, &error);
    return result ? *result : error;
}

} // namespace cranium
