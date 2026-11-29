"""Makes cloud/api/test/fixtures/pi-os.json: update files written by the Pi's own cranium_ota.py make
(feature/tryboot), small images, signed with a throwaway Ed25519 key whose public half goes with them.

    python3 make_pios_fixture.py <repo with pi/cranium_ota.py> <out.json>
"""
import base64
import hashlib
import json
import os
import subprocess
import sys
import tempfile

repo, out = sys.argv[1], sys.argv[2]
sys.path.insert(0, os.path.join(repo, "pi"))
import cranium_ota as ota  # noqa: E402

BLOCK = ota.BLOCK
d = tempfile.mkdtemp()


def image(name, size, seed, marker=False):
    data = bytearray(hashlib.sha256(f"{name}-{seed}".encode()).digest() * (size // 32))
    if marker:
        at = 5 * BLOCK + 100
        data[at:at + len(ota.MARKER) + 1] = ota.MARKER + b"a"
    path = os.path.join(d, name)
    with open(path, "wb") as f:
        f.write(data)
    return path


key = os.path.join(d, "key.pem")
subprocess.run(["openssl", "genpkey", "-algorithm", "ed25519", "-out", key], check=True)
der = subprocess.run(["openssl", "pkey", "-in", key, "-pubout", "-outform", "DER"], check=True,
                     capture_output=True).stdout

old_boot, old_root = image("1.2.1.boot", 16 * BLOCK, 1, True), image("1.2.1.root", 48 * BLOCK, 2)
new_boot = image("1.3.0.boot", 16 * BLOCK, 1, True)
with open(new_boot, "r+b") as f:
    f.write(b"changed block 0 of boot")
new_root = image("1.3.0.root", 48 * BLOCK, 2)
with open(new_root, "r+b") as f:
    f.seek(7 * BLOCK)
    f.write(b"1.3.0\n")

files = {}
for name, kw in (("delta", dict(old_boot=old_boot, old_root=old_root, old_version="1.2.1")), ("full", {})):
    version = "1.3.0" if name == "delta" else "2.0.0"
    path = os.path.join(d, f"{name}.update")
    ota.make_update(version, new_boot, new_root, key, path, **kw)
    data = open(path, "rb").read()
    files[name] = {"version": version, "from": "1.2.1" if name == "delta" else None, "size": len(data),
                   "sha256": hashlib.sha256(data).hexdigest(), "file": base64.b64encode(data).decode()}

json.dump({"about": "Pi OS update files written by pi/cranium_ota.py make (feature/tryboot) with a throwaway "
                    "Ed25519 key; publicKey is its public half, base64 DER. Made by "
                    "make_pi_os_fixture.py; delta is 1.3.0 from 1.2.1, full is 2.0.0.",
           "publicKey": base64.b64encode(der).decode(), **files}, open(out, "w"), indent=1)
print({k: (v["size"] if isinstance(v, dict) else len(v)) for k, v in files.items()})
