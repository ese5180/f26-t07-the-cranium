#!/usr/bin/env python3
"""Build signed Pi OS full and per-release delta packages in a Fargate task.

PI_OS_VERSION alone: the release being built ("building"), its full package and deltas from the latest
releases before it (delta_sources). With PI_OS_FROM too: one delta, from that release to this active one, made
on demand (POST /api/pi-os/{version}/deltas, or Deploy for a board whose Pi runs a version no package starts
from) and added to its packages; deltaBuilds[PI_OS_FROM] says how it went.
"""

import hashlib
import json
import os
import subprocess
import tempfile
import tarfile
from datetime import datetime, timezone
import boto3
from boto3.dynamodb.conditions import Key
import cranium_ota
from delta_sources import delta_sources


def require(name):
    value = os.environ.get(name, "")
    if not value:
        raise RuntimeError(f"{name} is not configured")
    return value


def image_digest(path, expected_size):
    digest = hashlib.sha256()
    size = 0
    with open(path, "rb") as image:
        for chunk in iter(lambda: image.read(8 * 1024 * 1024), b""):
            size += len(chunk)
            digest.update(chunk)
    if size != expected_size:
        raise RuntimeError("a source image did not arrive at its described size")
    return digest.hexdigest()


def main():
    region = require("AWS_REGION")
    bucket = require("FIRMWARE_BUCKET")
    table_name = require("STATE_TABLE")
    secret_arn = require("PI_OS_SIGNING_SECRET_ARN")
    version = require("PI_OS_VERSION")
    on_demand = os.environ.get("PI_OS_FROM", "") or None
    table = None

    try:
        s3 = boto3.client("s3", region_name=region)
        table = boto3.resource("dynamodb", region_name=region).Table(table_name)

        current = table.get_item(Key={"pk": "PIOS", "sk": version}, ConsistentRead=True).get("Item")
        if on_demand is not None:
            if not current or current.get("status") != "active":
                raise RuntimeError("an on-demand delta goes onto an active release")
            if any(item.get("from") == on_demand for item in current.get("variants", [])):
                return  # made meanwhile
        elif not current or current.get("status") != "building":
            raise RuntimeError("release is not in the building state")

        secret = boto3.client("secretsmanager", region_name=region).get_secret_value(SecretId=secret_arn)
        key_data = secret.get("SecretString")
        if key_data is None:
            key_data = secret["SecretBinary"].decode("utf-8")

        old_releases = []
        query = {"KeyConditionExpression": Key("pk").eq("PIOS"), "ConsistentRead": True}
        while True:
            page = table.query(**query)
            old_releases.extend(page.get("Items", []))
            if "LastEvaluatedKey" not in page:
                break
            query["ExclusiveStartKey"] = page["LastEvaluatedKey"]
        old_releases = [
            item for item in old_releases
            if item.get("status") == "active"
            and item.get("sourceBoot")
            and item.get("sourceRoot")
            and item.get("sourceBootSha256")
            and item.get("sourceRootSha256")
            and item.get("sourceBootSize")
            and item.get("sourceRootSize")
        ]
        if on_demand is not None:
            old_releases = [item for item in old_releases if item["sk"] == on_demand]
            if not old_releases:
                raise RuntimeError(f"the console holds no images of {on_demand}")
        else:
            old_releases = delta_sources(old_releases, version)
        old_releases_by_version = {item["sk"]: item for item in old_releases}

        with tempfile.TemporaryDirectory(prefix="pi-os-") as work:
            key_path = os.path.join(work, "signing-key.pem")
            with open(key_path, "x", encoding="utf-8") as key_file:
                os.chmod(key_path, 0o600)
                key_file.write(key_data)
            public_key_path = os.path.join(work, "signing-public.pem")
            public_key = subprocess.run(
                ["openssl", "pkey", "-in", key_path, "-pubout"],
                check=True, capture_output=True,
            ).stdout
            with open(public_key_path, "xb") as public_file:
                public_file.write(public_key)

            new_boot = os.path.join(work, "new-boot.img")
            new_root = os.path.join(work, "new-root.img")
            s3.download_file(bucket, current["sourceBoot"], new_boot)
            s3.download_file(bucket, current["sourceRoot"], new_root)
            boot_sha256 = image_digest(new_boot, current["sourceBootSize"])
            root_sha256 = image_digest(new_root, current["sourceRootSize"])
            if on_demand is not None and (boot_sha256, root_sha256) != (current["sourceBootSha256"], current["sourceRootSha256"]):
                raise RuntimeError("the stored images are not the ones the release was built from")

            variants = []
            targets = [] if on_demand is not None else [(None, None, None)]
            for old in old_releases:
                targets.append((old["sk"], old["sourceBoot"], old["sourceRoot"]))
            if on_demand is None:
                if on_demand is None:
                    table.update_item(
                        Key={"pk": "PIOS", "sk": version},
                        ConditionExpression="#status = :building",
                        UpdateExpression="SET buildProgress = :progress",
                        ExpressionAttributeNames={"#status": "status"},
                        ExpressionAttributeValues={
                            ":building": "building",
                            ":progress": {"done": 0, "total": len(targets), "from": ""},
                        },
                    )

                for index, (old_version, old_boot_key, old_root_key) in enumerate(targets, start=1):
                    output = os.path.join(work, "update.tar")
                    command = [
                        "python3", "cranium_ota.py", "make", "--version", version,
                        "--boot", new_boot, "--root", new_root, "--key", key_path, "--out", output,
                    ]
                    if old_version is not None:
                        old_boot = os.path.join(work, f"old-{old_version}-boot.img")
                        old_root = os.path.join(work, f"old-{old_version}-root.img")
                        s3.download_file(bucket, old_boot_key, old_boot)
                        s3.download_file(bucket, old_root_key, old_root)
                        if image_digest(old_boot, old_releases_by_version[old_version]["sourceBootSize"]) != old_releases_by_version[old_version]["sourceBootSha256"]:
                            raise RuntimeError(f"the stored {old_version} boot image failed its SHA-256 check")
                        if image_digest(old_root, old_releases_by_version[old_version]["sourceRootSize"]) != old_releases_by_version[old_version]["sourceRootSha256"]:
                            raise RuntimeError(f"the stored {old_version} root image failed its SHA-256 check")
                        command.extend([
                            "--from-version", old_version, "--from-boot", old_boot, "--from-root", old_root,
                        ])
                    subprocess.run(command, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

                    digest = hashlib.sha256()
                    size = 0
                    with open(output, "rb") as package:
                        for chunk in iter(lambda: package.read(8 * 1024 * 1024), b""):
                            size += len(chunk)
                            digest.update(chunk)
                    with tarfile.open(output, "r:") as archive:
                        manifest = archive.extractfile("manifest.json").read().decode("utf-8")
                        signature_bytes = archive.extractfile("manifest.sig").read()
                    document = json.loads(manifest)
                    expected_from = None if old_version is None else old_version
                    actual_from = document.get("from")
                    actual_from = actual_from.get("version") if isinstance(actual_from, dict) else None
                    if document.get("version") != version or actual_from != expected_from:
                        raise RuntimeError("the generated manifest does not match its release variant")
                    if not cranium_ota.verify(manifest.encode("utf-8"), signature_bytes, public_key_path):
                        raise RuntimeError("the generated manifest signature did not verify")
                    signature = signature_bytes.hex()
                    if size > 0xFFFFFFFF:
                        raise RuntimeError("a generated package exceeds the Pi's 4 GiB size limit")
                    key = f"firmware/pi-os-built/pi-os-{version}-{('full' if old_version is None else 'from-' + old_version)}-{digest.hexdigest()}.update"
                    try:
                        with open(output, "rb") as package:
                            s3.put_object(
                                Bucket=bucket,
                                Key=key,
                                Body=package,
                                ContentLength=size,
                                ContentType="application/octet-stream",
                                IfNoneMatch="*",
                            )
                    except s3.exceptions.PreconditionFailed:
                        # Content-addressed update names are immutable. A retry may reuse a package that a previous
                        # attempt finished uploading before the task lost its response.
                        existing = s3.head_object(Bucket=bucket, Key=key)
                        if existing.get("ContentLength") != size:
                            raise RuntimeError("an existing content-addressed package has the wrong size")
                    variants.append({
                        "from": old_version,
                        "object": key,
                        "size": size,
                        "sha256": digest.hexdigest(),
                        "manifest": manifest,
                        "signature": signature,
                    })
                    table.update_item(
                        Key={"pk": "PIOS", "sk": version},
                        ConditionExpression="#status = :building",
                        UpdateExpression="SET buildProgress = :progress",
                        ExpressionAttributeNames={"#status": "status"},
                        ExpressionAttributeValues={
                            ":building": "building",
                            ":progress": {
                                "done": index, "total": len(targets), "from": old_version or "full",
                            },
                        },
                    )
                os.remove(output)
                if old_version is not None:
                    os.remove(old_boot)
                    os.remove(old_root)

        if on_demand is not None:
            # Added to the packages the release has, only while it is active and has none from there yet.
            table.update_item(
                Key={"pk": "PIOS", "sk": version},
                ConditionExpression="#status = :active",
                UpdateExpression="SET variants = list_append(variants, :variants) REMOVE deltaBuilds.#from",
                ExpressionAttributeNames={"#status": "status", "#from": on_demand},
                ExpressionAttributeValues={":active": "active", ":variants": variants},
            )
            return
        table.update_item(
            Key={"pk": "PIOS", "sk": version},
            ConditionExpression="#status = :building",
            UpdateExpression=(
                "SET #status = :active, variants = :variants, builtAt = :at, "
                "sourceBootSha256 = :bootSha256, sourceRootSha256 = :rootSha256, "
                "signatureChecked = :checked REMOVE failure, buildProgress"
            ),
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={
                ":building": "building", ":active": "active", ":variants": variants,
                ":at": datetime.now(timezone.utc).isoformat(),
                ":bootSha256": boot_sha256, ":rootSha256": root_sha256,
                ":checked": True,
            },
            # The builder computes hashes while it streams the uploaded images from disk; the browser never has to
            # hold multi-gigabyte partitions in memory to hash them.
            ReturnValues="NONE",
        )
    except Exception as error:
        try:
            if table is None:
                raise RuntimeError("the release table could not be opened")
            if on_demand is not None:
                # The release stays as it was; only this delta's build is marked failed.
                table.update_item(
                    Key={"pk": "PIOS", "sk": version},
                    UpdateExpression="SET deltaBuilds.#from = :failed",
                    ExpressionAttributeNames={"#from": on_demand},
                    ExpressionAttributeValues={":failed": {"status": "failed", "failure": str(error)[:240]}},
                )
                raise
            # Only a release that is still building is marked failed; any other state is left as it is.
            table.update_item(
                Key={"pk": "PIOS", "sk": version},
                ConditionExpression="#status = :building",
                UpdateExpression="SET #status = :failed, failure = :failure",
                ExpressionAttributeNames={"#status": "status"},
                ExpressionAttributeValues={":building": "building", ":failed": "failed", ":failure": str(error)[:240]},
            )
        except Exception as marking:
            # The release is no longer building (or DynamoDB is out of reach): the first error is the one to report.
            print(f"could not mark the release failed: {marking}", flush=True)
        raise


if __name__ == "__main__":
    main()
