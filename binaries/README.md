# binaries

`scripts/firmware/build.sh` builds the firmware with the next unused version, and its signed image lands
here, named by that version. It then uploads the image to the console as a release, and its symbols
and release to Memfault ([`docs/memfault.md`](../docs/memfault.md#symbols-and-releases)). Any
`west build` of this checkout stores its image here too. Every image here is kept in git, with its record,
so the releases are in the repository with the source. None holds a secret: the Wi-Fi network is set on the
board at provisioning, and no AWS address or account is in an image.

| File | What it is |
| --- | --- |
| `latest.signed.bin` | The newest build |
| `latest.json` | Its version, size, SHA-256, git commit and build time |
| `cranium-<version>-<build>.signed.bin` | Each version kept in git (see above) |
| `cranium-<version>-<build>.json` | Its record, the same as `latest.json` was for it. `scripts/firmware/check-image.sh` reads it |
| `golden/cranium-<version>-<build>.signed.bin` | The frozen golden image. Only `tools/golden.py freeze` puts it there, and nothing removes it: a build never touches this folder |
| `golden/mcuboot-before-golden.hex` | The bootloader that was on the board before the golden image, kept as the way back |

Git holds some of the images and records up to 1.15.0, and then 1.19.2, 1.19.3, 1.20.0, 1.20.3, 1.20.4 and 1.22.1 to 1.22.3
(1.22.3 is the newest, and the firmware's version on main). Other releases are only on the console's Firmware page,
which is where the build uploads them: the releases between those, and 1.22.4 to 1.22.7, which have no record in git.
1.22.4 is the test build of the archived own crash record (`archive/own-crash-record`), and 1.22.5 to 1.22.7 are
1.20.4's code again, demo builds. A build made here and not committed can sit in this folder too: `latest.json` is not
in git. The golden image is 1.5.0; 1.19.3 can replace it over the air with a signed record, which has not been tried
on a board ([`firmware/README.md`](../firmware/README.md#golden-image)).

Three ways to put an image on a board over the air:

- **From the command line:** `scripts/firmware/ota.sh` installs the newest build, and
  `scripts/firmware/ota.sh binaries/cranium-1.7.0-0.signed.bin` installs that one.
- **From the website:** on the console's Firmware page, choose the file here. The server
  checks its signature against the project's public key before it stores anything, and
  then offers to deploy it.
- **Over Bluetooth, from the phone app:** once a release is on the console, a release manager
  sends it from the app to a board nearby, and a person presses Button 1 there
  ([`docs/mobile-apps.md`](../docs/mobile-apps.md)). 1.13.0 and 1.14.0 reached the board this way.

A release must be newer than every release uploaded before it. `scripts/firmware/build.sh` takes care of that,
or set a new version in `firmware/app/VERSION` before a plain `west build`. Images built by the test bench
and images with a test fault built in are not kept here. Every build from 1.9.0 has Bluetooth, and
`latest.json` says so (`"bluetooth": true`).

**Before a demo on the website.** A file dropped on the console's Firmware page must be newer than
every release ever registered, revoked ones included. Otherwise the console refuses it and names the
highest version it has seen. `latest.signed.bin` is only the newest build, and the same file cannot be
uploaded twice, so it is refused once it has been uploaded, or once anything higher has. So
`latest.signed.bin` needs a higher build first: raise the version in `firmware/app/VERSION`, run
`west build`, and check the version in `latest.json`. Do this before the demo starts.

## From GitHub

A published release on [GitHub](https://github.com/ese5180/f26-t07-the-cranium/releases) holds a signed
image, its `latest.json` and `SHA256SUMS`, made by whoever holds the signing key with
`scripts/release/github-release.sh`. Firmware 1.19.2 and 1.19.3 were published this way on 2026-11-16 (`v1.19.2`,
`v1.19.3`), each with its signed image, `latest.json` and `SHA256SUMS`; the firmware's other releases are on the
console, and some in this folder too. Its git tags mark their source: `v<version>` from 1.19.2, `firmware-v<version>`
up to 1.18.0. A board and the console take such an image like one from this folder. To fetch one, for example `v1.19.3`:

```sh
gh release download v1.19.3 --dir release && cd release && shasum -a 256 -c SHA256SUMS
```

The artifacts of the workflow runs in the Actions tab (until 2026-11-21: Actions is off now, and
`scripts/ci/local-ci.sh` keeps no artifacts) are named `...-ci-key-not-installable`, and that is what
they are. CI never has the signing key, so it signs what it builds with a throwaway key, and MCUboot
and the console both refuse those images. They show that a commit builds
and what size it is. [`docs/ci.md`](../docs/ci.md) has the rest.

## `scripts/firmware/ota.sh`

```sh
scripts/firmware/ota.sh                                      # install binaries/latest.signed.bin
scripts/firmware/ota.sh binaries/cranium-1.7.0-0.signed.bin  # install that image
scripts/firmware/ota.sh --cloud-only                         # use no serial port, also if one is there
```

The script needs a signed-in AWS profile. It invokes the console's API function directly. This
bypasses API Gateway and sign-in: there is no token check, no password and no authenticator code.
The function's own checks still run: it asks Cognito whether the named person is an active release
manager, and it checks the signature before it stores anything. The script acts in that person's
name, and the audit entry names them. [`docs/aws-iot.md`](../docs/aws-iot.md#known-limits) has more.

It deploys the image to the board and follows the update until the new firmware has confirmed
itself. The board does not have to be on USB. With no console found, or with `--cloud-only`, the script
follows it through the job and the device shadow, and `--thing` says which board if the account has more
than one. Firmware from 1.7.2 on starts by itself. Older firmware, the golden image among it, reports that
it waits for Button 1: the script then presses that through the serial console if there is one, and
otherwise says so and waits three minutes for a person. Without a console, that is a result from the cloud alone, and
it says so. [`firmware/README.md`](../firmware/README.md#tests-with-no-cable) has which tests can run this way.
The way with a sign-in is by hand, on the console's Firmware page.
`scripts/console/open-console.sh` signs in to AWS and opens the console.

## The golden image

`golden/` holds the one image a board can always go back to: see
[`firmware/README.md`](../firmware/README.md#golden-image). Git keeps it like everything else here, and
`firmware/golden.json` and the bootloader's `prj.conf` hold its digest too. They hold its digest, which a build of the bootloader pins. Treat this file as
irreplaceable: a rebuild of the same commit does not need to come out the same, and only a file with
that digest can be restored. Keep a copy with whoever holds the signing key. The console is no place
for a spare: it has no way to give a file back, and it refuses a version older than any it has seen.

`python tools/golden.py check` says whether this file, the manifest and the bootloader's configuration
agree, and `python tools/golden.py restore --reset` checks that first and then sends the file through
serial recovery, with no Wi-Fi.
