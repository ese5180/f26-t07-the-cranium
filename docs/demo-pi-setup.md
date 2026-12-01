# Demo Pi setup

Blank microSD card → a Pi 5 or Pi 4B that plays on the FLX4, shows each track on the console, and takes over-the-air
updates. About 45 minutes. The card gets **Pi OS 1.12.0**, with CRANIUM Mix and the Cranium plays link. This is
the same software tested on CRDEMI0001's Pi.

**Shortcut:** if Demetrius's Pi (CRDEMI0001's) comes to the demo, it is already set up: skip to step 2.

## You need

- **Demo Pi:** Raspberry Pi 5, or Pi 4B with 2 GB or more. Plus its power supply, an HDMI screen (micro-HDMI on
  both), a USB keyboard and mouse
- **microSD card, 16 GB or larger**, and a **USB card reader**
- **Helper Pi with internet** (any Pi 4 or 5 on stock Raspberry Pi OS). The demo Pi can be the helper, booted from
  any stock card.
- **Console API token** (console → account menu → API tokens, a release manager's)
- **nRF7002 DK** (CRDEMI0001) and its USB cable, **6 female-to-female jumpers**
- **DDJ-FLX4**, its USB cable, speakers, and a **USB stick of music**

## 1. Write the card (25 min, on the helper Pi)

**Pi 4B only, once:** boot the demo Pi 4B from any stock Raspberry Pi OS card and run
`sudo rpi-eeprom-update -a && sudo reboot`. An older Pi 4 bootloader can't do the A/B slots that updates use. A Pi 5
needs nothing.

Do this before campus, or give the helper Pi a phone hotspot or Ethernet: the campus Wi-Fi takes only signed-in
users or registered devices.

```bash
sudo apt install -y git gdisk dosfstools
git clone https://github.com/ese5180/f26-t07-the-cranium.git cranium && cd cranium

mkdir -p ~/.cranium && read -rs -p "API token: " t && printf '%s\n' "$t" > ~/.cranium/console-token && chmod 600 ~/.cranium/console-token; echo
CRANIUM_CONSOLE_URL=https://craniumiot.com python3 scripts/console/golden-images.py --out images.json

lsblk -d -o NAME,SIZE,MODEL                # find the new card: ~15 GB, NOT mmcblk0
CARD=/dev/sdX                              # the card's name, as lsblk shows it (for example /dev/sda)
sudo pi/bin/cranium-flash-golden --device "$CARD" --erase "$CARD" --from-console images.json --demo-home
```

- **This erases the disk you name.** Give the whole card, as `lsblk` lists it (`/dev/sda`, not `/dev/sda1`).
- **A wrong name makes a file, not a card.** The flasher takes a path that is not a disk as a card image to create,
  so a mistyped or missing name quietly makes an image file there and leaves the card as it was. Check the name
  against `lsblk` first.
- It ends with `Done`.
- The download links last an hour. If it fails, run `golden-images.py` again.

**From a Mac:** the flasher needs Linux (`losetup`, `sgdisk`, `mkfs`), so it does not run on a Mac. On the helper Pi,
give a file instead of the card, `--device cranium-card.img --erase cranium-card.img`, to make a card image. Copy it
to the Mac and write it to the card with Raspberry Pi Imager (*Use custom*) or `dd`.

**With Demetrius's USB drive instead:** use Raspberry Pi Imager on any computer. Choose *Use custom* and pick
`cranium-os-1.12.0-card.img.xz`. Answer **No** to OS customisation. About 10 minutes.

## 2. Wire the Pi to the DK (both powered off)

![Raspberry Pi 5 to nRF7002 DK wiring](images/pi-nrf-wiring.svg)

| Signal | Pi 5 header | nRF7002 DK |
| --- | --- | --- |
| SCLK | pin 23 | D13 |
| MOSI | pin 19 | D11 |
| MISO | pin 21 | D12 |
| CS | pin 24 | D10 |
| READY | pin 22 | D9 |
| Ground | pin 25 | GND |

Same pins on a Pi 4B and a Pi 5. Straight across, no resistors: both sides are 3.3 V. Pin 1 is the square pad.

## 3. Start it

1. Card in the Pi. Plug in the screen, keyboard, mouse, the **FLX4**, and the DK's USB cable.
2. Power on the Pi. It logs in by itself and **CRANIUM Mix opens full screen**. The plays link starts with it.
3. **Board Wi-Fi.** Open the DK's serial console at 115200 baud (`screen /dev/ttyACM0 115200` on the Pi, or a Mac).
   - On campus, type `WIFI|<the campus network for registered devices>|<password>`.
   - Type `STATUS` until it says `cloud connected`.
   - The board remembers one network only, so redo this after it has been used elsewhere.
4. **First time only:** in CRANIUM Mix, open **MENU** → audio settings and pick the **DDJ-FLX4** as the output.
5. Plug in the music stick and choose it under **SOURCE**.

The Pi itself needs no network. Use its own keyboard and screen: on campus, a laptop can't ssh to it.

## 4. Check it (2 min)

1. Play a track on the FLX4. Within seconds, the console's **CRDEMI0001** page lists it under **Plays**.
2. The console's **Firmware → Raspberry Pi OS updates** shows the Pi on **1.12.0**.

No play? Check the wiring. Then open a terminal on the Pi (Ctrl+Alt+T) and run
`~/cranium/pi/bin/cranium-link --status`: it should print a `Frame(type=0x81 ...)` line.

## 5. Demo the over-the-air updates

| Step | Console | Time |
| --- | --- | --- |
| 1. nRF firmware | Firmware → deploy **1.20.4** to CRDEMI0001 | ~2 min, the board restarts |
| 2. Pi OS | Raspberry Pi OS updates → deploy **1.12.1** | ~2 min to read, ~10 min to restart and keep |
| 3. Pi OS again | deploy **1.12.2**, later **1.12.3** | the same |

- **Pause the music first.** While a deck plays, the Pi holds the restart on purpose: show it waiting, then pause.
- **Wait a minute after Kept** before the next deploy: the console learns the new version from the board.
- **The Pi restarts during each Pi OS update.** CRANIUM Mix and the plays link come back by themselves.
- **Do the nRF update first.** It hasn't been run with the Pi yet, so this leaves time if it misbehaves.
- **Demetrius's Pi takes different updates.** It runs 1.11.x, so it gets **1.11.2 → 1.11.3 → 1.11.4** instead.

## If something goes wrong

| Problem | Fix |
| --- | --- |
| Pi 4B boots, but updates fail or stay *Offered* | Update its bootloader: step 1, Pi 4B only |
| *No Output Devices* | Press **Continue**, then pick the DDJ-FLX4 in MENU → audio settings |
| FLX4 does nothing | Unplug and replug it |
| No plays on the console | Wiring; `cranium-link --status`; the board's `STATUS` says `cloud connected` |
| Plays from the USB stick never show | The Pi's collector predates USB plays if `grep -c CRANIUM_LOADED ~/cranium/pi/cranium_collect.py` prints 0. From a checkout of main: `scp pi/cranium_collect.py cranium@PI:cranium/pi/`, `scp pi/mixxx/controllers/Cranium-Metrics.js cranium@PI:.cranium-nauticmixxx/controllers/`, then on the Pi `systemctl --user restart cranium-collect` |
| Update stuck at *Offered* | Pause the music. Otherwise wait: the Pi checks every minute |
| Deploy says *device busy* | Cancel the old deployment **with force**, then deploy |
| Deploy says *no package* | Wait a minute and deploy again |
| Don't unplug anything during an update | A failed update goes back by itself, and the console says **Failed** |
