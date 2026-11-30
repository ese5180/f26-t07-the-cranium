"""Which earlier Pi OS releases a new release gets delta packages from."""

import re

# The same whole-number tuples as versionKey in cloud/api/src/lib/pi-os.mjs.
_VERSION = re.compile(r"^\d+(\.\d+)*$")
MAX_DELTA_SOURCES = 3


def version_key(text):
    if not isinstance(text, str) or len(text) > 31 or not _VERSION.fullmatch(text):
        return None
    return [int(part) for part in text.split(".")]


def is_newer(a, b):
    """Whether a is newer than b, as the Pi compares them (missing parts count below zero)."""
    x, y = version_key(a), version_key(b)
    if x is None or y is None:
        return False
    for i in range(max(len(x), len(y))):
        p = x[i] if i < len(x) else -1
        q = y[i] if i < len(y) else -1
        if p != q:
            return p > q
    return False


def delta_sources(releases, version, limit=MAX_DELTA_SOURCES):
    """The latest `limit` releases strictly older than `version`, oldest first."""
    older = [item for item in releases if is_newer(version, item.get("sk"))]
    older.sort(key=lambda item: version_key(item["sk"]))
    return older[-limit:] if limit > 0 else []
