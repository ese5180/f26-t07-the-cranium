#!/usr/bin/env python3
"""What the Simulate page's WebAssembly was built from: board-sim.json beside board-sim.js.

    wasm_stamp.py write <stamp.json> <emcc version> <source>...   after `make wasm`
    wasm_stamp.py check <stamp.json>                             0 when the sources are the same still

The paths are kept relative to the repository, and only the files in it: the SDK's cJSON and base64
are pinned with the SDK. The stamp also holds the SHA-256 of the board-sim.js beside it, as built, so
a board-sim.js changed without `make wasm` (or a stamp written for another one) is found too. A check
that finds either changed says so; it is the board-sim job's warning, not a failure, so that a firmware
change does not need emscripten to pass. The stamp is a check against a stale build, not a proof of
one: only rebuilding with the same emscripten shows that board-sim.js is what its sources make.
"""

import hashlib
import json
import os
import sys

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))


def digest(paths):
    sha = hashlib.sha256()
    for path in paths:
        with open(os.path.join(REPO, path), "rb") as file:
            data = file.read()
        sha.update(path.encode() + b"\0" + str(len(data)).encode() + b"\0" + data)
    return sha.hexdigest()


def built(stamp_path):
    """The SHA-256 of the board-sim.js beside the stamp, or None when there is none."""
    path = os.path.splitext(stamp_path)[0] + ".js"
    if not os.path.exists(path):
        return None
    with open(path, "rb") as file:
        return hashlib.sha256(file.read()).hexdigest()


def main(argv):
    if len(argv) >= 4 and argv[1] == "write":
        sources = sorted(
            {
                os.path.relpath(os.path.abspath(path), REPO)
                for path in argv[4:]
                if os.path.abspath(path).startswith(REPO + os.sep)
            }
        )
        stamp = {"emcc": argv[3], "sources": sources, "sha256": digest(sources), "js_sha256": built(argv[2])}
        with open(argv[2], "w") as file:
            json.dump(stamp, file, indent=2)
            file.write("\n")
        return 0
    if len(argv) == 3 and argv[1] == "check":
        with open(argv[2]) as file:
            stamp = json.load(file)
        if digest(stamp["sources"]) == stamp["sha256"] and stamp.get("js_sha256") == built(argv[2]):
            print(f"The Simulate page's WebAssembly is built from these sources ({len(stamp['sources'])} files).")
            return 0
        if digest(stamp["sources"]) == stamp["sha256"]:
            print(
                "warning: the Simulate page's WebAssembly (cloud/web/src/site/assets/board-sim.js) is not the one "
                "its stamp was written for: make -C firmware/tests/host wasm"
            )
            return 1
        print(
            "warning: the Simulate page's WebAssembly (cloud/web/src/site/assets/board-sim.js) is older than "
            "its sources: make -C firmware/tests/host wasm"
        )
        return 1
    sys.exit(__doc__)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
