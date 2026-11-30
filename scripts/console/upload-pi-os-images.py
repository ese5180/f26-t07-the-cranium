#!/usr/bin/env python3
"""Upload a Pi OS release's own boot and root partitions to the console, for its builder to make packages from.

    scripts/console/upload-pi-os-images.py --version 1.5.0 --via cranium@rpi.local \
        --boot /dev/mapper/cranium-release-1.4.0-boot --root /dev/mapper/cranium-release-1.5.0-root [--build]

The console then holds the release (POST /api/pi-os/releases, "parts": true): its builder makes the full package
and the deltas from the releases before it, and later, on demand, a delta from any release it holds to a board
whose Pi runs that one (Deploy does this by itself). A root partition is 6 GiB, more than one upload takes, so
each image goes up in parts of 256 MiB, which the console joins once all have arrived.

--boot and --root are files or block devices: on this computer, or, with --via, on that host over ssh, which
reads them with sudo and sends each part straight to S3; nothing passes through this computer. The boot image
must be in a release's form, with the slot letter "a" (pi/bin/cranium-make-release --keep leaves both as
/dev/mapper/cranium-release-*; cranium_ota.py export writes them as files). With --build, the build starts once
both images are there.

The token comes from CRANIUM_TOKEN, or else from ~/.cranium/console-token (a plain file of your own, mode 600),
as for upload-pi-os-update.sh; its owner must be a release manager. The console's address comes from
CRANIUM_CONSOLE_URL, or else from ConsoleUrl in cloud/.deploy/outputs.json. The token is never printed or put
on a command line; the part addresses reach the host on ssh's standard input, not its command line.

Exit status: 0 uploaded (and built, with --build), 1 refused or failed, 2 no token, so nothing was tried.
"""
import argparse
import json
import os
import re
import stat
import subprocess
import sys
import urllib.error
import urllib.request

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
TOKEN_FILE = os.path.expanduser("~/.cranium/console-token")

# Run where the images are (python3 -I -c, as root with --via): reads {"source", "first", "size", "url"} lines on
# standard input, PUTs each range to its URL, and answers {"number", "etag"} or {"number", "error"} per line.
SENDER = r'''
import http.client, json, sys, urllib.parse
def put(job):
    u = urllib.parse.urlsplit(job["url"])
    with open(job["source"], "rb") as f:
        f.seek(job["first"])
        data = f.read(job["size"])
    if len(data) != job["size"]:
        raise OSError(f"{job['source']} ended early")
    conn = http.client.HTTPSConnection(u.netloc, timeout=600)
    conn.request("PUT", u.path + "?" + u.query, body=data, headers={"content-length": str(len(data))})
    answer = conn.getresponse()
    body = answer.read()[:300]
    if answer.status != 200:
        raise OSError(f"S3 answered {answer.status}: {body!r}")
    return answer.getheader("ETag")
for line in sys.stdin:
    job = json.loads(line)
    for attempt in range(3):
        try:
            print(json.dumps({"number": job["number"], "etag": put(job)}), flush=True)
            break
        except Exception as error:
            if attempt == 2:
                print(json.dumps({"number": job["number"], "error": str(error)[:300]}), flush=True)
'''

SIZER = r'''
import json, os, sys
out = {}
for name, path in json.loads(sys.argv[1]).items():
    with open(path, "rb") as f:
        out[name] = f.seek(0, os.SEEK_END)
print(json.dumps(out))
'''


def die(message, code=1):
    print(f"error: {message}", file=sys.stderr)
    sys.exit(code)


def token():
    value = os.environ.get("CRANIUM_TOKEN", "")
    if value:
        return value
    try:
        info = os.lstat(TOKEN_FILE)
    except FileNotFoundError:
        die(f"no token: set CRANIUM_TOKEN or put one in {TOKEN_FILE} (mode 600)", 2)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
        die(f"{TOKEN_FILE} must be a plain file of your own with mode 600", 2)
    with open(TOKEN_FILE, encoding="utf-8") as f:
        return f.read().strip()


def console_url():
    url = os.environ.get("CRANIUM_CONSOLE_URL", "")
    if not url:
        try:
            with open(os.path.join(REPO, "cloud/.deploy/outputs.json"), encoding="utf-8") as f:
                url = json.load(f).get("ConsoleUrl", "")
        except (OSError, ValueError):
            url = ""
    if not re.fullmatch(r"https://[A-Za-z0-9.-]+(:\d+)?/?", url or ""):
        die("the console's address: set CRANIUM_CONSOLE_URL=https://... (or deploy, for cloud/.deploy/outputs.json)")
    return url.rstrip("/")


class Console:
    def __init__(self, url, secret):
        self.url, self.secret = url, secret

    def call(self, method, path, body=None, ok=(200, 201, 202)):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(f"{self.url}/api/t{path}", data=data, method=method)
        request.add_header("authorization", f"Bearer {self.secret}")
        request.add_header("accept", "application/json")
        if data is not None:
            request.add_header("content-type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=120) as answer:
                return answer.status, json.loads(answer.read() or b"{}")
        except urllib.error.HTTPError as error:
            try:
                reply = json.loads(error.read() or b"{}")
            except ValueError:
                reply = {}
            if error.code in ok:
                return error.code, reply
            message = (reply.get("error") or {}).get("message", "") if isinstance(reply, dict) else ""
            if error.code == 401:
                die("the console did not accept the API token (unknown, revoked or expired)")
            die(f"{method} {path} ({error.code}): {message[:300]}")
        except urllib.error.URLError as error:
            die(f"the console at {self.url} could not be reached: {error.reason}")


def where(via, code, *args, stdin=None):
    """python3 -I -c code, here or (as root) on the --via host, its standard output."""
    if via:
        quoted = " ".join("'" + a.replace("'", "'\\''") + "'" for a in ("python3", "-I", "-c", code, *args))
        cmd = ["ssh", "-o", "BatchMode=yes", via, "sudo " + quoted]
    else:
        cmd = [sys.executable, "-I", "-c", code, *args]
    return subprocess.run(cmd, input=stdin, capture_output=True, text=True)


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--version", required=True)
    p.add_argument("--boot", required=True)
    p.add_argument("--root", required=True)
    p.add_argument("--via", help="user@host where the images are, read with sudo")
    p.add_argument("--notes", default="Uploaded by scripts/console/upload-pi-os-images.py")
    p.add_argument("--build", action="store_true", help="start the build once both images are there")
    a = p.parse_args()
    if not re.fullmatch(r"\d+(\.\d+)*", a.version):
        die("the version is whole numbers between dots, such as 1.5.0")
    sources = {"boot": a.boot, "root": a.root}
    sized = where(a.via, SIZER, json.dumps(sources))
    if sized.returncode != 0:
        die(f"could not read the images: {sized.stderr.strip()[-300:]}")
    sizes = json.loads(sized.stdout)
    print(f"# {a.version}: boot {sizes['boot']} bytes, root {sizes['root']} bytes" + (f", on {a.via}" if a.via else ""))

    console = Console(console_url(), token())
    _, created = console.call("POST", "/api/pi-os/releases", {
        "version": a.version, "notes": a.notes, "parts": True,
        "boot": {"size": sizes["boot"]}, "root": {"size": sizes["root"]},
    })
    uploads = created["uploads"]
    done = {}
    for name in ("boot", "root"):
        upload = uploads[name]
        jobs = "".join(json.dumps({"source": sources[name], "number": part["number"], "first": part["first"],
                                   "size": part["size"], "url": part["url"]}) + "\n" for part in upload["parts"])
        print(f"# sending {name} in {len(upload['parts'])} parts")
        sent = where(a.via, SENDER, stdin=jobs)
        answers = [json.loads(line) for line in sent.stdout.splitlines() if line.strip()]
        failed = [x for x in answers if "error" in x]
        if sent.returncode != 0 or failed or len(answers) != len(upload["parts"]):
            reason = failed[0]["error"] if failed else sent.stderr.strip()[-300:]
            die(f"the {name} image did not all arrive: {reason} (run this again: it starts the same upload over)")
        done[name] = {"uploadId": upload["uploadId"],
                      "parts": sorted(({"number": x["number"], "etag": x["etag"]} for x in answers),
                                      key=lambda x: x["number"])}
    console.call("POST", f"/api/pi-os/releases/{a.version}/complete", done)
    print(f"Uploaded: Pi OS {a.version}'s boot and root images are on the console.")
    if a.build:
        _, built = console.call("POST", f"/api/pi-os/{a.version}/build", {})
        print(f"Building: {a.version} is {built['update']['status']}; the Firmware page shows its progress.")


if __name__ == "__main__":
    main()
