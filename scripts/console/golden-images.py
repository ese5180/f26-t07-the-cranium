#!/usr/bin/env python3
"""Fetch the console's golden Pi OS images for pi/bin/cranium-flash-golden: hour-long download links, sizes and
SHA-256 of the golden release's boot and root images (GET /api/pi-os/golden/images, or --version for another).

    scripts/console/golden-images.py --out images.json [--version 1.5.0]
    scp images.json cranium@rpi.local: && ssh cranium@rpi.local \
        'sudo cranium/pi/bin/cranium-flash-golden --device /dev/sda --erase /dev/sda --from-console images.json'

The token and the console's address come as for upload-pi-os-images.py. images.json is written with mode 600:
its links download the images for an hour. Exit status: 0 written, 1 refused or failed, 2 no token.
"""
import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import importlib.util  # noqa: E402

spec = importlib.util.spec_from_file_location(
    "uploader", os.path.join(os.path.dirname(os.path.realpath(__file__)), "upload-pi-os-images.py"))
uploader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(uploader)


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--out", required=True)
    p.add_argument("--version", default="golden")
    a = p.parse_args()
    if a.version != "golden" and not re.fullmatch(r"\d+(\.\d+)*", a.version):
        uploader.die("the version is whole numbers between dots, such as 1.5.0")
    console = uploader.Console(uploader.console_url(), uploader.token())
    _, images = console.call("GET", f"/api/pi-os/{a.version}/images")
    fd = os.open(a.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(images, f)
    print(f"Pi OS {images['version']}{' (golden)' if images.get('golden') else ''}: boot {images['boot']['size']} "
          f"bytes, root {images['root']['size']} bytes; links good until {images['root']['expiresAt']}, in {a.out}.")


if __name__ == "__main__":
    main()
