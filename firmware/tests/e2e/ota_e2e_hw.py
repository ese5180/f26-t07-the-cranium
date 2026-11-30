"""The hardware run of ota_e2e.py: a real nRF7002 DK, a real Raspberry Pi and the deployed console.

    ota_e2e.py plan --thing T --pi cranium@10.0.0.65 --update 1.1.0.update [...]
    ota_e2e.py hw   --thing T --pi cranium@10.0.0.65 --update 1.1.0.update --as you@school.edu [...]

`plan` checks what it can without changing anything (the console's outputs, AWS, the board's shadow, the Pi
over SSH, the board's serial console) and prints every step `hw` would take. `hw` then takes them:

1. nRF leg (with --nrf-image): the board's own firmware update, through firmware/tests/hil/ota_bench.py
   `update`, which deploys through the console API and follows the board to a confirmed image.
2. Pi leg: the update file (cranium_ota.py make, docs/pi-tryboot.md step 4) goes through the console API as a
   release manager would send it on the Firmware page (describe, PUT to S3, verify, deploy to --thing), and is
   followed at all three places at once until the job ends: the job execution as the console reports it, the
   board's shadow (pi.os), and the Pi itself (`cranium-update status` over SSH).

Each scenario insists on its outcome (HW_SCENARIOS). The run appends one line to results.jsonl in --out and
keeps a timestamped log of everything it saw beside it.

Nothing here touches the Pi's card except through the update itself. rollback-health changes one line of the
Pi's cranium.conf for the length of the run (CRANIUM_OTA_HEALTH=false) and puts the file back after, also
when the run fails.
"""

import datetime as dt
import hashlib
import json
import os
import re
import secrets
import shlex
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
OUTPUTS = REPO / "cloud" / ".deploy" / "outputs.json"
OTA_BENCH = REPO / "firmware" / "tests" / "hil" / "ota_bench.py"
PI_CONF = "~/.config/cranium/cranium.conf"
PI_FIRST_FIRMWARE = (1, 20, 0)

HW_SCENARIOS = {
    "confirmed": "the update is applied on the Pi, kept on trial, and the job SUCCEEDED with the new version; "
                 "the Pi then runs it from its other slot",
    "rollback-health": "the Pi's health check is made to fail for the run: the trial is rolled back, the job "
                       "FAILED as rolled_back with the Pi's reason, and the Pi still runs the old version",
    "audio-playing": "a deck plays when the update arrives (you start it when asked): the Pi takes nothing and "
                     "the job stays offered; once you stop it, the update goes in and is kept",
    "not-newer": "an update that is not newer than what the Pi runs: the console refuses to deploy it, and no "
                 "job is made",
}


class HwFailed(AssertionError):
    pass


def version_tuple(text):
    match = re.match(r"^(\d+)\.(\d+)\.(\d+)", text or "")
    return tuple(int(x) for x in match.groups()) if match else None


# --------------------------------------------------------------------------------------------------
# The three places a run looks at

class Log:
    def __init__(self, path: Path):
        self.path = path
        self.lines = []

    def __call__(self, line):
        stamp = dt.datetime.now().strftime("%H:%M:%S")
        self.lines.append(f"{stamp} {line}")
        print(f"  {stamp} {line}", flush=True)
        with open(self.path, "a") as f:
            f.write(f"{stamp} {line}\n")


class Cloud:
    """The deployed console: its API function as a release manager, and the board's shadow."""

    def __init__(self, profile, as_user, log, outputs=OUTPUTS):
        self.outputs_path = Path(outputs)
        self.outputs = json.loads(self.outputs_path.read_text()) if self.outputs_path.exists() else None
        self.profile = profile
        self.as_user = as_user
        self.sub = None
        self.log = log

    def need_outputs(self):
        if self.outputs is None:
            raise HwFailed(f"no {self.outputs_path}: the deployed console's outputs (cloud/deploy.sh writes them; "
                           "apps/configure.sh's page can give them too), or name the file with --outputs")
        return self.outputs

    def aws(self, *args):
        self.need_outputs()
        base = ["aws", "--profile", self.profile, "--region", self.outputs["Region"], "--output", "json",
                "--no-cli-pager"]
        done = subprocess.run(base + list(args), capture_output=True, text=True, timeout=120)
        if done.returncode != 0:
            raise HwFailed(f"aws {' '.join(args[:2])}: {done.stderr.strip()[:400]}")
        return json.loads(done.stdout) if done.stdout.strip() else {}

    def identity(self):
        return self.aws("sts", "get-caller-identity")["Arn"]

    def shadow(self, thing):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "shadow.json"
            self.aws("iot-data", "get-thing-shadow", "--thing-name", thing, str(out))
            return json.loads(out.read_text())["state"].get("reported", {})

    def release_manager(self):
        self.need_outputs()
        users = self.aws("cognito-idp", "list-users-in-group", "--user-pool-id", self.outputs["UserPoolId"],
                         "--group-name", "release-managers")["Users"]
        for user in users:
            attributes = {a["Name"]: a["Value"] for a in user["Attributes"]}
            if attributes.get("email") == self.as_user and user["Enabled"] and user["UserStatus"] == "CONFIRMED":
                return attributes["sub"]
        raise HwFailed(f"{self.as_user} is not an enabled, confirmed release manager")

    def api(self, method, path, body=None):
        """The API function, invoked as the gateway invokes it for a signed-in release manager (as
        ota_bench.py does: this skips sign-in, and the activity log names --as)."""
        if self.sub is None:
            self.sub = self.release_manager()
        now = int(time.time())
        event = {
            "version": "2.0", "routeKey": "ANY /api/{proxy+}", "rawPath": path, "rawQueryString": "",
            "headers": {"content-type": "application/json", "user-agent": "cranium-ota-e2e"},
            "requestContext": {
                "authorizer": {"jwt": {"claims": {
                    "client_id": self.outputs["UserPoolClientId"], "cognito:groups": "[release-managers]",
                    "exp": str(now + 300), "iat": str(now), "scope": "openid cranium/console", "sub": self.sub,
                    "token_use": "access", "username": self.sub}, "scopes": ["cranium/console"]}},
                "http": {"method": method, "path": path, "protocol": "HTTP/1.1", "sourceIp": "127.0.0.1",
                         "userAgent": "cranium-ota-e2e"},
                "requestId": f"e2e-{secrets.token_hex(8)}", "routeKey": "ANY /api/{proxy+}", "stage": "$default",
                "timeEpoch": now * 1000},
            "isBase64Encoded": False}
        if body is not None:
            event["body"] = json.dumps(body)
        with tempfile.TemporaryDirectory() as d:
            request, answer = Path(d) / "event.json", Path(d) / "answer.json"
            request.write_text(json.dumps(event))
            reply = self.aws("lambda", "invoke", "--function-name", self.outputs["ApiFunctionName"],
                             "--cli-read-timeout", "120", "--payload", f"fileb://{request}", str(answer))
            if reply.get("FunctionError"):
                raise HwFailed(f"the API function failed: {answer.read_text()[:400]}")
            response = json.loads(answer.read_text())
        return response["statusCode"], json.loads(response.get("body") or "{}")


class PiHost:
    """The Raspberry Pi, over SSH (key-based: the run never types a password)."""

    def __init__(self, target, log):
        self.target = target
        self.log = log

    def run(self, command, check=True, timeout=60):
        done = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", self.target, command],
                              capture_output=True, text=True, timeout=timeout)
        if check and done.returncode != 0:
            raise HwFailed(f"ssh {self.target} {command!r}: {done.stderr.strip()[-300:] or done.returncode}")
        return done

    def status(self):
        """`cranium-update status` as JSON, or None while the Pi is restarting or unreachable."""
        try:
            done = self.run("~/cranium/pi/bin/cranium-update status", check=False, timeout=20)
        except subprocess.TimeoutExpired:
            return None
        if done.returncode != 0:
            return None
        try:
            return json.loads(done.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            return None

    def fetch_timer_active(self):
        return self.run("systemctl is-active cranium-update-fetch.timer", check=False).stdout.strip() == "active"

    def set_failing_health(self):
        """CRANIUM_OTA_HEALTH=false in the Pi's cranium.conf, the original kept beside it."""
        self.run(f"cp {PI_CONF} {PI_CONF}.e2e-backup && "
                 f"grep -v '^CRANIUM_OTA_HEALTH=' {PI_CONF}.e2e-backup > {PI_CONF} && "
                 f"echo 'CRANIUM_OTA_HEALTH=false' >> {PI_CONF}")

    def restore_conf(self):
        self.run(f"test ! -f {PI_CONF}.e2e-backup || mv {PI_CONF}.e2e-backup {PI_CONF}", check=False)


class Serial:
    """The board's console (optional): GET_ID, without pyserial."""

    def __init__(self, device):
        self.device = device

    def get_id(self):
        import termios
        fd = os.open(self.device, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        try:
            attrs = termios.tcgetattr(fd)
            attrs[0] = 0
            attrs[1] = 0
            attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
            attrs[3] = 0
            attrs[4] = attrs[5] = termios.B115200
            termios.tcsetattr(fd, termios.TCSANOW, attrs)
            termios.tcflush(fd, termios.TCIOFLUSH)
            for _ in range(2):
                # A blank line first: the console throws away a line that came in damaged, whole
                # (firmware/README.md), and whatever is in its buffer from before ends there.
                os.write(fd, b"\r\nGET_ID\r\n")
                seen, end = b"", time.time() + 3
                while time.time() < end:
                    try:
                        seen += os.read(fd, 4096)
                    except BlockingIOError:
                        time.sleep(0.05)
                    match = re.search(rb"^OK ([^|\r\n]*)\|(\S+)", seen, re.M)
                    if match:
                        return match.group(1).decode(), match.group(2).decode()
            raise HwFailed(f"no answer to GET_ID on {self.device} (is another program holding the port?)")
        finally:
            os.close(fd)


# --------------------------------------------------------------------------------------------------
# The update file

def describe(update: Path):
    """What the Firmware page sends about an update file, from the file (as the page reads it)."""
    data = update.read_bytes()
    with tarfile.open(update, "r:") as tar:
        manifest = tar.extractfile("manifest.json").read().decode()
        signature = tar.extractfile("manifest.sig").read().hex()
    parsed = json.loads(manifest)
    return {
        "version": parsed["version"],
        "from": (parsed.get("from") or {}).get("version"),
        "body": {"manifest": manifest, "signature": signature, "size": len(data),
                 "sha256": hashlib.sha256(data).hexdigest(), "notes": "Uploaded by firmware/tests/e2e/ota_e2e.py"},
        "data": data,
    }


# --------------------------------------------------------------------------------------------------
# The run

class Run:
    def __init__(self, args, log):
        self.args = args
        self.log = log
        self.cloud = Cloud(args.profile, args.as_user, log, args.outputs)
        self.pi = PiHost(args.pi, log)
        self.serial = Serial(args.port) if args.port else None
        self.update = describe(Path(args.update)) if args.update else None
        # The release the run deploys: the file's, or one the console holds already (--version).
        self.version = self.update["version"] if self.update else args.version

    def console_release(self):
        """The console's record of --version (made by its builder, or uploaded before): it must be active."""
        status, body = self.cloud.api("GET", "/api/pi-os")
        if status != 200:
            raise HwFailed(f"GET /api/pi-os answered {status}: {body.get('error', body)}")
        for update in body.get("updates", []):
            if update.get("version") == self.args.version:
                if update.get("status") != "active":
                    raise HwFailed(f"{self.args.version} is {update.get('status')} in the console, not active"
                                   + (f": {update.get('failure') or update.get('refusedReason')}"
                                      if update.get("failure") or update.get("refusedReason") else ""))
                variants = update.get("variants")
                packages = ", ".join(f"from {v['from']}" if v.get("from") else "full" for v in variants) \
                    if variants else ("full" if update.get("from") is None else f"from {update['from']}")
                return f"{self.args.version} is active ({packages})"
        known = ", ".join(f"{u.get('version')} ({u.get('status')})" for u in body.get("updates", [])) or "none"
        raise HwFailed(f"the console has no Pi OS release {self.args.version}; it has: {known}")

    # ---- checks that change nothing
    def preflight(self):
        problems = []

        def check(what, fn):
            try:
                said = fn()
                self.log(f"ok    {what}: {said}")
            except (HwFailed, OSError, subprocess.SubprocessError, KeyError, ValueError) as e:
                problems.append(f"{what}: {e}")
                self.log(f"FAIL  {what}: {e}")

        check("AWS", self.cloud.identity)
        reported = {}

        def board():
            reported.update(self.cloud.shadow(self.args.thing))
            fw = (reported.get("fw") or {}).get("version", "?")
            if (version_tuple(fw) or (0,)) < PI_FIRST_FIRMWARE:
                raise HwFailed(f"the board runs {fw}: Pi OS updates need a --pi build of 1.20.0 or later "
                               "(the nRF leg, --nrf-image, can install one)")
            pi = reported.get("pi") or {}
            if not pi.get("os"):
                raise HwFailed(f"the board runs {fw} but its shadow has no pi.os: is it a --pi build, with a "
                               "card, and has the Pi sent its status since the board started?")
            return f"{fw}, Pi reported on {pi['os'].get('version')} slot {pi['os'].get('slot')}"

        check(f"board {self.args.thing} (shadow)", board)
        if self.serial:
            def console():
                thing, fw = self.serial.get_id()
                if (version_tuple(fw) or (0,)) < PI_FIRST_FIRMWARE and not self.args.nrf_image:
                    raise HwFailed(f"{thing} runs {fw}: Pi OS updates need a --pi build of 1.20.0 or later "
                                   "(--nrf-image installs one first)")
                return f"{thing} runs {fw}"

            check(f"board console {self.args.port}", console)

        def pi():
            try:
                reachable = self.pi.run("true", check=False, timeout=20).returncode == 0
            except subprocess.TimeoutExpired:
                reachable = False
            if not reachable:
                raise HwFailed("cannot reach it over SSH with a key (ssh -o BatchMode=yes "
                               f"{self.args.pi} true): is it on, on this network, with your key in authorized_keys?")
            status = self.pi.status()
            if status is None:
                raise HwFailed("`cranium-update status` gave nothing: is this an A/B card (cranium-ab-setup)?")
            if not self.pi.fetch_timer_active():
                raise HwFailed("cranium-update-fetch.timer is not active")
            shadow_version = ((reported.get("pi") or {}).get("os") or {}).get("version")
            if shadow_version and shadow_version != status.get("version"):
                raise HwFailed(f"the Pi runs {status.get('version')} but the board's shadow says {shadow_version}")
            return f"runs {status.get('version')} from slot {status.get('slot')}, trial={status.get('trial')}"

        check(f"Pi {self.args.pi}", pi)
        if self.update:
            u = self.update
            self.log(f"ok    update file: {u['version']} from {u['from'] or '(full image)'}, "
                     f"{u['body']['size']} bytes, sha256 {u['body']['sha256'][:12]}...")
        elif self.args.version:
            check(f"console release {self.args.version}", self.console_release)
        else:
            problems.append("no update: name a file with --update, or a console release with --version")
            self.log("FAIL  update: name a file with --update, or a release the console holds with --version")
        return problems

    def plan(self):
        a = self.args
        steps = []
        if a.nrf_image:
            steps.append(f"nRF leg: ota_bench.py update {a.nrf_image} --as {a.as_user} (the board's own update, "
                         "through the console API; it follows the board until the image is confirmed)")
        if a.scenario == "rollback-health":
            steps.append(f"Pi: {PI_CONF}: CRANIUM_OTA_HEALTH=false for the run (restored after)")
        if self.update:
            v = self.update["version"]
            steps.append(f"console: POST /api/pi-os (describe {v}), PUT the file to S3, POST /api/pi-os/{v}/verify")
        if self.version:
            steps.append(f"console: POST /api/pi-os/{self.version}/deploy to {a.thing} (the console picks the "
                         "package for the version the Pi reports)")
        steps.append("follow every 10 s, at most "
                     f"{a.timeout} s: the job execution, the shadow's pi.os, and `cranium-update status` on the Pi")
        steps.append(f"insist: {HW_SCENARIOS[a.scenario]}")
        return steps

    # ---- the legs
    def nrf_leg(self):
        command = [sys.executable, str(OTA_BENCH), "update", self.args.nrf_image, "--as", self.args.as_user,
                   "--out", str(Path(self.args.out) / "nrf-leg")]
        if not self.args.port:
            command.append("--cloud-only")
        self.log(f"nRF leg: {' '.join(shlex.quote(c) for c in command)}")
        if subprocess.run(command, cwd=REPO).returncode != 0:
            raise HwFailed("the nRF leg failed: see nrf-leg/ in --out")
        fw = (self.cloud.shadow(self.args.thing).get("fw") or {})
        self.log(f"nRF leg: the board now runs {fw.get('version')} (confirmed={fw.get('confirmed')})")

    def upload(self):
        u = self.update
        status, body = self.cloud.api("POST", "/api/pi-os", u["body"])
        if status == 409 and body.get("error", {}).get("code") == "version_exists":
            self.log(f"console: {u['version']} is registered already")
        elif status != 201:
            raise HwFailed(f"console refused the upload ({status}): {body.get('error', body)}")
        else:
            put = body["upload"]
            request = urllib.request.Request(put["url"], data=u["data"], method="PUT", headers=put.get("headers", {}))
            with urllib.request.urlopen(request, timeout=600) as response:
                if response.status not in (200, 201):
                    raise HwFailed(f"S3 answered {response.status} to the PUT")
            self.log(f"console: uploaded {u['version']} ({u['body']['size']} bytes) to S3")
        status, body = self.cloud.api("POST", f"/api/pi-os/{u['version']}/verify")
        if status != 200:
            raise HwFailed(f"console refused to verify ({status}): {body.get('error', body)}")
        self.log(f"console: verified; status {body['update']['status']}")

    def deploy(self):
        status, body = self.cloud.api("POST", f"/api/pi-os/{self.version}/deploy",
                                      {"things": [self.args.thing], "note": "firmware/tests/e2e/ota_e2e.py"})
        return status, body

    def execution(self, deployment_id):
        status, body = self.cloud.api("GET", "/api/pi-os")
        if status != 200:
            return None
        for deployment in body.get("deployments", []):
            if deployment["id"] == deployment_id:
                for execution in deployment.get("executions", []):
                    if execution.get("thing") == self.args.thing:
                        return execution
        return None

    def follow(self, deployment_id, on_tick=None):
        """Until the job execution ends: what changes at each of the three places, logged as it changes."""
        seen = {}
        end = time.time() + self.args.timeout
        execution = None
        while time.time() < end:
            execution = self.execution(deployment_id)
            shadow_os = ((self.cloud.shadow(self.args.thing).get("pi") or {}).get("os"))
            pi = self.pi.status()
            for name, value in (("job", execution), ("shadow pi.os", shadow_os),
                                ("Pi", pi if pi is not None else "(restarting or unreachable)")):
                text = json.dumps(value, separators=(",", ":"), sort_keys=True)
                if seen.get(name) != text:
                    self.log(f"{name:13} {text}")
                    seen[name] = text
            if on_tick:
                on_tick(execution, pi)
            if execution and execution.get("status") in ("SUCCEEDED", "FAILED", "REJECTED", "TIMED_OUT", "CANCELED"):
                return execution
            time.sleep(10)
        raise HwFailed(f"no end within {self.args.timeout} s; the job execution was {execution}")

    def settled_pi(self, wait=300):
        """The Pi after the trial: up again, and off trial (confirm has decided, and it restarted if it had to)."""
        end = time.time() + wait
        while time.time() < end:
            status = self.pi.status()
            if status is not None and not status.get("pending"):
                return status
            time.sleep(10)
        raise HwFailed(f"the Pi did not settle within {wait} s")


def field(execution, name):
    """A detail of the job execution, wherever the console's API puts it."""
    for place in (execution, execution.get("details") or {}, execution.get("statusDetails") or {}):
        if isinstance(place, dict) and place.get(name) is not None:
            return place[name]
    return None


def scenario_steps(run: Run):
    a = run.args
    before = run.pi.status() or {}
    run.log(f"Pi before: {json.dumps(before, sort_keys=True)}")
    if a.scenario == "rollback-health":
        run.pi.set_failing_health()
        run.log(f"Pi: {PI_CONF} now has CRANIUM_OTA_HEALTH=false")
    try:
        if run.update:
            run.upload()
        status, body = run.deploy()
        if a.scenario == "not-newer":
            if status == 409 and "not_newer" in json.dumps(body):
                run.log(f"console refused, as it must: {body['error']['message']}")
                return
            raise HwFailed(f"the console answered {status} to a deploy that is not newer: {body}")
        if status != 201:
            raise HwFailed(f"console refused to deploy ({status}): {body.get('error', body)}")
        deployment = body["deployments"][0]["id"]
        run.log(f"console: deployment {deployment}")

        prompted = {}

        def audio(execution, pi):
            if a.scenario != "audio-playing" or execution is None:
                return
            step = field(execution, "step")
            if step == "offered" and "play" not in prompted:
                input("\n  >>> The board offers the update. Start a deck playing in Mixxx on the Pi, "
                      "then press Enter... ")
                prompted["play"] = time.time()
            elif "play" in prompted and "stop" not in prompted and time.time() - prompted["play"] > 150:
                if (pi or {}).get("pending"):
                    raise HwFailed("the Pi took the update while a deck was playing")
                run.log("for 150 s while the deck played, the Pi took nothing")
                input("\n  >>> Now stop the deck, then press Enter... ")
                prompted["stop"] = time.time()

        execution = run.follow(deployment, on_tick=audio)
        after = run.settled_pi()
        run.log(f"Pi after: {json.dumps(after, sort_keys=True)}")
        version = run.version
        if a.scenario in ("confirmed", "audio-playing"):
            if execution["status"] != "SUCCEEDED":
                raise HwFailed(f"the job ended {execution['status']}: {execution}")
            if field(execution, "piVersion") not in (None, version):
                raise HwFailed(f"the console reads Pi version {field(execution, 'piVersion')}, not {version}")
            if after.get("version") != version or after.get("slot") == before.get("slot"):
                raise HwFailed(f"the Pi runs {after.get('version')} from slot {after.get('slot')}; expected "
                               f"{version} from the other slot than {before.get('slot')}")
        elif a.scenario == "rollback-health":
            if execution["status"] != "FAILED" or field(execution, "reason") != "rolled_back":
                raise HwFailed(f"expected FAILED rolled_back, the job ended {execution}")
            if (after.get("version"), after.get("slot")) != (before.get("version"), before.get("slot")):
                raise HwFailed(f"the Pi runs {after.get('version')} from {after.get('slot')}, not what it ran before")
    finally:
        if a.scenario == "rollback-health":
            run.pi.restore_conf()
            run.log(f"Pi: {PI_CONF} restored")


# --------------------------------------------------------------------------------------------------
# The command line

def add_parsers(sub):
    for name, text in (("plan", "the hardware run's checks and steps; changes nothing"),
                       ("hw", "the hardware run: a real DK, Pi and console")):
        p = sub.add_parser(name, help=text)
        p.add_argument("--thing", required=True, help="the board's AWS IoT thing name (THING on its console)")
        p.add_argument("--pi", required=True, help="the Pi over SSH, user@host (key-based sign-in)")
        what = p.add_mutually_exclusive_group()
        what.add_argument("--update", help="the Pi OS update file to upload and deploy (cranium_ota.py make)")
        what.add_argument("--version", help="deploy this Pi OS release, which the console holds already "
                                            "(built by its builder from boot and root images, or uploaded before)")
        p.add_argument("--scenario", choices=list(HW_SCENARIOS), default="confirmed")
        p.add_argument("--as", dest="as_user", help="the release manager to act as in the console API")
        p.add_argument("--port", help="the board's serial console (optional; e.g. /dev/cu.usbmodem...3)")
        p.add_argument("--nrf-image", help="first update the board itself to this signed image (ota_bench.py)")
        p.add_argument("--profile", default=os.environ.get("AWS_PROFILE", "cranium"), help="AWS profile")
        p.add_argument("--outputs", default=str(OUTPUTS), help="the deployed stack's outputs.json "
                                                                 "(cloud/.deploy/outputs.json)")
        p.add_argument("--timeout", type=int, default=1800, help="seconds to wait for the job to end (1800)")
        p.add_argument("--out", help="where results.jsonl and the log go (build-e2e/<time>)")


def list_scenarios():
    print("Hardware (hw --scenario):")
    for name, insists in HW_SCENARIOS.items():
        print(f"  {name:20} {insists}")


def run(args) -> int:
    out = Path(args.out or REPO / "build-e2e" / dt.datetime.now().strftime("%Y%m%d-%H%M%S"))
    out.mkdir(parents=True, exist_ok=True)
    args.out = str(out)
    log = Log(out / f"hw-{args.scenario}.log")
    if args.command == "hw" and not args.as_user:
        raise SystemExit("hw acts as a release manager in the console API: name one with --as <email>")
    if args.command == "hw" and not (args.update or args.version):
        raise SystemExit("hw needs --update FILE (a Pi OS update to send) or --version V (a release the "
                         "console holds already)")
    print(f"Pi OS update, end to end, on hardware: {args.scenario}\n")
    started = time.monotonic()
    error = None
    try:
        r = Run(args, log)
        problems = r.preflight()
        print("\nSteps:")
        for i, step in enumerate(r.plan(), 1):
            print(f"  {i}. {step}")
        if args.command == "plan":
            print(f"\n{'Ready' if not problems else 'Not ready: ' + '; '.join(problems)}")
            return 1 if problems else 0
        if problems and not args.nrf_image:
            raise HwFailed("preflight: " + "; ".join(problems))
        print()
        if args.nrf_image:
            r.nrf_leg()
            if r.preflight():
                raise HwFailed("preflight after the nRF leg failed")
        scenario_steps(r)
    except HwFailed as e:
        error = str(e)
    ok = error is None
    seconds = round(time.monotonic() - started, 1)
    print(f"\n{'PASS' if ok else 'FAIL'}  {args.scenario}  ({seconds} s){'' if ok else '  -> ' + error}")
    with open(out / "results.jsonl", "a") as f:
        f.write(json.dumps({"time": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), "kind": "hw",
                            "scenario": args.scenario, "result": "PASS" if ok else "FAIL", "seconds": seconds,
                            "thing": args.thing, "error": error, "log": str(log.path)}) + "\n")
    return 0 if ok else 1
