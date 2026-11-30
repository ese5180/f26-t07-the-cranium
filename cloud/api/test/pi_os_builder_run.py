"""Runs cloud/pi-os-builder/build.py's main() for real (its cranium_ota.py make, signing and checks), with
S3, DynamoDB and Secrets Manager played by the stand-ins below. Called by pi-os-builder.test.mjs, from the
builder's folder, with one JSON argument: the scenario. Prints what the table and the bucket hold after."""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import types

scenario = json.loads(sys.argv[1])
work = tempfile.mkdtemp(prefix="builder-test-")


def image(seed, size=8 * 4096, boot=False):
    data = bytearray(hashlib.sha256(seed.encode()).digest() * (size // 32))
    if boot:
        data[100:121] = b"root=PARTLABEL=root_a"
    return bytes(data)


key = os.path.join(work, "key.pem")
subprocess.run(["openssl", "genpkey", "-algorithm", "ed25519", "-out", key], check=True)
key_text = open(key).read()
pub = subprocess.run(["openssl", "pkey", "-in", key, "-pubout"], check=True, capture_output=True).stdout

bucket = {}
items = {}
boot = image("boot", boot=True)
for version, seed in scenario["releases"].items():
    root = image(seed)
    bucket[f"pi-os-sources/{version}-0000000000000000-boot.img"] = boot
    bucket[f"pi-os-sources/{version}-0000000000000000-root.img"] = root
    items[version] = {
        "pk": "PIOS", "sk": version, "version": version, "status": "active", "variants": [],
        "sourceBoot": f"pi-os-sources/{version}-0000000000000000-boot.img",
        "sourceRoot": f"pi-os-sources/{version}-0000000000000000-root.img",
        "sourceBootSize": len(boot), "sourceRootSize": len(root),
        "sourceBootSha256": hashlib.sha256(boot).hexdigest(), "sourceRootSha256": hashlib.sha256(root).hexdigest(),
        "deltaBuilds": {},
    }
for version in scenario.get("new", []):
    items[version]["status"], items[version]["sourceBootSha256"], items[version]["sourceRootSha256"] = "building", "", ""
for version, start in scenario.get("building", {}).items():
    items[version]["deltaBuilds"][start] = {"status": "building", "startedAt": "2026-11-30T00:00:00.000Z"}


class ConditionFailed(Exception):
    pass


class Table:
    def get_item(self, Key, ConsistentRead=False):
        item = items.get(Key["sk"])
        return {"Item": json.loads(json.dumps(item))} if item else {}

    def query(self, **_):
        return {"Items": [json.loads(json.dumps(item)) for item in items.values()]}

    def update_item(self, Key, UpdateExpression, ExpressionAttributeNames=None, ExpressionAttributeValues=None,
                    ConditionExpression=None, **_):
        names, values = ExpressionAttributeNames or {}, ExpressionAttributeValues or {}
        item = items[Key["sk"]]
        if ConditionExpression == "#status = :active" and item["status"] != values[":active"]:
            raise ConditionFailed()
        if ConditionExpression == "#status = :building" and item["status"] != values[":building"]:
            raise ConditionFailed()
        if UpdateExpression == "SET variants = list_append(variants, :variants) REMOVE deltaBuilds.#from":
            item["variants"] = item["variants"] + values[":variants"]
            item["deltaBuilds"].pop(names["#from"], None)
        elif UpdateExpression == "SET buildProgress = :progress":
            item.setdefault("progressSeen", []).append(values[":progress"])
        elif UpdateExpression.startswith("SET #status = :active, variants = :variants"):
            item.update(status="active", variants=values[":variants"])
        elif UpdateExpression == "SET deltaBuilds.#from = :failed":
            item["deltaBuilds"][names["#from"]] = values[":failed"]
        else:
            raise AssertionError(f"an update the on-demand build does not make: {UpdateExpression}")


class S3:
    class exceptions:
        PreconditionFailed = ConditionFailed

    def download_file(self, name, key, path):
        with open(path, "wb") as f:
            f.write(bucket[key])

    def put_object(self, Bucket, Key, Body, IfNoneMatch=None, **_):
        if IfNoneMatch == "*" and Key in bucket:
            raise ConditionFailed()
        bucket[Key] = Body.read()

    def head_object(self, Bucket, Key):
        return {"ContentLength": len(bucket[Key])}


class Secrets:
    def get_secret_value(self, SecretId):
        return {"SecretString": key_text}


boto3 = types.ModuleType("boto3")
boto3.client = lambda name, region_name=None: {"s3": S3(), "secretsmanager": Secrets()}[name]
boto3.resource = lambda name, region_name=None: types.SimpleNamespace(Table=lambda _: Table())
conditions = types.ModuleType("boto3.dynamodb.conditions")
conditions.Key = lambda name: types.SimpleNamespace(eq=lambda value: (name, value))
sys.modules.update({"boto3": boto3, "boto3.dynamodb": types.ModuleType("boto3.dynamodb"),
                    "boto3.dynamodb.conditions": conditions})

os.environ.update({"AWS_REGION": "us-east-1", "FIRMWARE_BUCKET": "b", "STATE_TABLE": "t",
                   "PI_OS_SIGNING_SECRET_ARN": "arn", "PI_OS_VERSION": scenario["version"]})
if scenario.get("from"):
    os.environ["PI_OS_FROM"] = scenario["from"]
sys.path.insert(0, os.getcwd())
import build  # noqa: E402

error = None
try:
    build.main()
except Exception as e:  # what the task would exit with
    error = str(e)
print(json.dumps({
    "error": error,
    "items": {v: {"variants": [{k: x[k] for k in ("from", "object", "size", "sha256")} for x in i["variants"]],
                  "deltaBuilds": i["deltaBuilds"], "status": i["status"],
                  "progress": i.get("progressSeen", [])} for v, i in items.items()},
    "built": sorted(k for k in bucket if k.startswith("firmware/pi-os-built/")),
    "publicKey": pub.decode(),
    "manifests": {x["object"]: x["manifest"] for i in items.values() for x in i["variants"]},
}))
