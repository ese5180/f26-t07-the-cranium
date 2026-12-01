# Final demo, and a study guide for it

The run sheet for the final demo of Cranium on 2026-12-01, then a study guide: the facts, numbers and answers to
have ready for questions. It describes the system as it is live on that day: console 2.31.31, firmware 1.22.x on the
nRF7002 DK, and CRANIUM Mix on the Raspberry Pi 5 with its Pi OS updates through the board. Setting up a demo Pi
from a blank card is in [demo-pi-setup.md](demo-pi-setup.md).

## At a glance

| # | What we show | About |
| --- | --- | --- |
| 1 | The system in one picture: board, Pi, cloud, console, customer site, apps | 1 min |
| 2 | The fleet on the console: who is online, the health score, the alerts | 1 min |
| 3 | A track played in CRANIUM Mix reaches the console through the board | 1 min |
| 4 | An over-the-air firmware update of the board, from the console, with nobody at the board | 4 min |
| 5 | A Pi OS update through the board, while the music keeps playing | 2 min |
| 6 | The customer's side: the customer site and the iPhone app, a board paired by its printed label | 2 min |
| 7 | Online and offline within about 15 s (unplug the board) | 1 min, if there is time |

## Before you start

1. **Boards:** CRVIHAAN01 online on the console (Devices), on firmware 1.22.5. The Pi demo board, CRDEMI0001, online
   with its Pi 5 wired to it, and CRANIUM Mix open on the Pi with the DJ controller plugged in.
2. **Releases on the console's Firmware page, not yet deployed:** firmware **1.22.6** and **1.22.7** for the board
   update (1.22.6 first: a board refuses a version older than the one it runs, so each one is used once, lowest
   first). Pi OS updates staged by Demetrius: 1.12.1 → 1.12.2 → 1.12.3 for golden-carded Pis, and 1.11.2 → 1.11.3 →
   1.11.4 for CRDEMI0001's Pi.
3. **Signed in:** the console in one browser tab (release manager), the customer site in another, the iPhone app
   open.
4. **A printed board label** (the console's board page → Show QR / Print label) for the pairing.
5. **Close** anything that holds a board's serial port; the demo needs none.

## The run

### 1. The system (say this while the console's Overview is on screen)

> The board is an nRF7002 DK: a Nordic nRF5340 with the nRF7002 Wi-Fi chip. It talks to AWS IoT Core over MQTT with
> mutual TLS. Our console is a web app on AWS: API Gateway and Lambda in front of DynamoDB, S3 for the firmware
> images, Cognito for sign-in. The same pages run in our iPhone, Android, desktop and Mac apps. A Raspberry Pi 5
> runs CRANIUM Mix, our DJ application; it has no network of its own, and everything it sends or receives goes
> through the board over SPI.

### 2. The fleet

- **Overview:** boards online, the newest release, the fleet health score (online, crash-free, update success, Wi-Fi
  signal), what needs attention.
- **Devices → CRVIHAAN01:** its firmware and the bootloader's two slots (the one that runs and the one an update
  lands in), signal, uptime, its location from the Wi-Fi access points it hears.

### 3. A play reaches the console

Play a track in CRANIUM Mix on the Pi. The Pi tells the board over SPI, the board sends it to AWS IoT, and it shows
under **Plays** on the console and in the customer's Mixes on the customer site.

### 4. Over-the-air firmware update (the main event)

1. **Firmware** page → release **1.22.6** → **Deploy** → choose **CRVIHAAN01** → Next → **Deploy to 1 board**.
2. Open the board's page and let the audience watch, touching nothing: *Downloading 1.22.6 … %*, then *Restarting
   into 1.22.6*, then *Online, 1.22.6, Confirmed, Last update succeeded*. It takes about 3 to 4 minutes.
3. Say while it runs:

> The console checked the image's ECDSA P-256 signature when it was uploaded. Deploying made an AWS IoT job. The
> board heard about it over MQTT, checked that the version is newer and that it fits, and downloads it over HTTPS
> from a short-lived S3 link into the second slot on external flash. It checks the SHA-256 and restarts. MCUboot
> checks the signature again before it swaps the slots. The new firmware runs on trial and confirms itself only when
> it reaches AWS IoT again; if it can't, the next restart swaps the old one back.

### 5. A Pi OS update through the board

From the Firmware page's Raspberry Pi OS part, deploy the next Pi OS update to the Pi demo board (the next unused of
1.11.2 to 1.11.4, or of 1.12.1 to 1.12.3 on a golden-carded Pi). The update is a signed delta of about 10 KB; the
board fetches it in 1 KiB pieces and hands it to the Pi over SPI, about a minute in all. The Pi writes it to its other
A/B partition and boots it on trial (tryboot), keeping the old one until the new one comes up. If music is playing,
the Pi waits ("not now: audio is playing") and takes it when the music stops; the plays keep flowing meanwhile.

### 6. The customer's side

- **Customer site:** sign in as a customer; Devices shows only that account's boards; Mixes shows the plays.
- **Pairing a board:** on Devices, Pair; hold Button 1 on the board for 5 s to open Bluetooth; scan the board's
  printed label with the iPhone app (or the laptop's camera on the customer site); the app finds the board over
  Bluetooth, checks that the board answering is the one on the label, and links it to the account.

### 7. Online and offline in about 15 seconds (if there is time)

Unplug the board: within about 15 s its page and Overview say **Offline**. Plug it back in: it is **Online** again
within about a minute, once it has joined Wi-Fi and AWS IoT.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| A board shows Offline before the demo | Unplug it and plug it back in; it joins in about a minute. Use the other board if it doesn't. |
| The update sits at *Restarting* for more than 4 minutes | Wait: if the new firmware can't reach AWS IoT, the bootloader swaps the old one back and the page says so. Then deploy 1.22.7 to try again. |
| A deployment never starts | Open the deployment's page; cancel it, and deploy again. A board takes one deployment at a time. |
| The Pi OS update waits | Music is playing: stop it, and the Pi takes the update. |
| A page looks old after the deploy | Reload the browser tab. |
| A label won't scan | Print it again from the board's page (Show QR / Print label); hold it flat and in good light. |

## Study guide

### The whole thing in one breath

> MCUboot checks the signature of the image before it runs. To update, we deploy a signed image from our console on
> AWS. The board gets an IoT job over MQTT, downloads the image over HTTPS into the second slot on external flash,
> checks its hash and restarts. MCUboot checks the signature again and swaps the slots. The new image runs on trial
> and confirms itself only once it reaches AWS IoT; if it doesn't, the next restart swaps the old one back. The Pi's
> updates take the same road one step further: the board fetches them and hands them to the Pi over SPI.

### Numbers to know

| What | Number |
| --- | --- |
| Signed firmware image (1.22.x) | about 883 KB, in a 912 KiB update slot (95 % of it) |
| Application, Pi build | 752,120 of 794,474 bytes of flash; 403,056 of 405,504 bytes of RAM |
| TF-M (the secure side) | 130,008 of 130,560 bytes of flash |
| MCUboot | 53,052 of 65,536 bytes of flash |
| A whole update | about 3 to 4 minutes, with nobody at the board |
| Download link | an S3 link signed for 10 minutes |
| Trial | the new image has 5 minutes to reach AWS IoT and confirm itself |
| Heartbeat | the board's uptime every 5 s, a full report every 30 s and at once on a change |
| Offline shown after | about 13 s of silence (2 × 5 s + 3 s); 90 s while updating; 240 s while restarting |
| Pi OS update | a signed delta of about 10 KB, about a minute through the board |
| Image signature | ECDSA P-256; the console and MCUboot both check it |

### Where the firmware lives

```
INTERNAL FLASH (nRF5340, 1 MB)
+---------+----------------------------------------------+---------+
| MCUboot | primary slot, 912 KiB: TF-M + application     | TF-M    |
| 64 KiB  | the image that runs                           | storage |
+---------+----------------------------------------------+---------+
                 ^  swap  |
                 |        v
EXTERNAL FLASH (8 MB)
+----------------------------------------------+-------+------------------+
| secondary slot, 912 KiB                      |       | golden image,    |
| the downloaded image, then the old one       |       | for recovery     |
+----------------------------------------------+-------+------------------+
        ^ download over Wi-Fi (HTTPS)
```

### The update, step by step

1. **Upload.** A release manager uploads a signed image. The console checks its signature against our public key
   and refuses a changed or badly signed image; a version can be uploaded only once, and only above every earlier one.
2. **Deploy.** That makes an AWS IoT job for the chosen boards.
3. **Job.** The board hears about it over MQTT and checks that the version is newer than its own and that it fits.
4. **Download.** Over HTTPS, from a signed S3 link, into the secondary slot.
5. **Check.** The board compares the image's SHA-256 with the job's and checks the version in its header.
6. **Restart.** It asks MCUboot for a *test* swap and restarts.
7. **Swap.** MCUboot checks the signature, then swaps the slots.
8. **Trial.** The new image runs; once it reaches AWS IoT it confirms itself and reports success to the job.
9. **Rollback.** If it never confirms, the next restart swaps the old image back, and the job reports the failure.

### Questions you may be asked

**Why can't someone push their own firmware to a board?** The board runs only images signed with our private key:
MCUboot checks the ECDSA P-256 signature at every boot and refuses anything else. The private key is never on the
board or in the cloud; the console holds only the public key, and checks uploads with it too.

**What stops an old, vulnerable version from being installed again?** Each upload must be newer than every earlier
one, and the board refuses a job for a version that isn't newer than its own.

**What if the power goes during an update?** The download goes to the secondary slot, so the running image is
untouched. The swap is resumable: MCUboot picks it up at the next boot.

**What if the new firmware is broken?** It runs on trial. If it can't reach AWS IoT and confirm itself, the next
restart swaps the old image back; the job and the console show the failure.

**How does a board prove who it is?** Each board has its own X.509 certificate and key; it connects to AWS IoT
Core with mutual TLS, and its IoT policy lets it use only its own topics, shadow and jobs.

**Who may deploy?** People sign in to the console with e-mail, password and an authenticator code (Cognito).
Release managers may upload and deploy; viewers may only look. Every action goes to the activity log.

**How does the console know a board is online?** The board sends its uptime every 5 s and a full report every 30 s.
The console counts a board as online for two beats and three seconds after its last word (about 13 s), longer while
it updates or restarts, so it shows Offline about 15 s after a board stops.

**What does TF-M do?** It is the secure side of the nRF5340 (Arm TrustZone): it holds the keys and the crypto, and
the application, on the non-secure side, can't read them.

**How does the Pi reach the cloud with no network of its own?** Through the board, over SPI: the board is the Pi's
only link. Plays go up through it, and Pi OS updates come down through it in small signed pieces.

**How is the Pi kept safe while it updates?** Its OS has two partitions (A/B). An update is written to the one not
running and booted on trial (tryboot); if it doesn't come up, the Pi boots the old one again. Updates are signed,
and the Pi checks the signature before it writes anything.

**What happens to a new Pi?** It starts from the golden card image, which the console keeps, and takes updates from
there.

**How do customers get their board?** They pair it: hold Button 1 for 5 s, scan the printed label, and the app links
the board to their account over Bluetooth after checking that the board answering is the one on the label. A board
already in another account can't be claimed.

**How did you test without breaking the boards?** Host tests of the firmware's logic on the computer, the console's
and API's own tests, a local CI that runs the jobs a change calls for before anything merges, and every firmware
build checked against flash and RAM floors. Releases go live only from the `prod` branch, after review.

**What would you do with more time?** Faster Pi OS updates (the board's 1 KiB pieces make large updates slow), and
our own crash records and hourly health lines in place of the course's Memfault integration: they were built, but
never tried with a real crash on a board, so they are kept aside as the tag `archive/own-crash-record`.
