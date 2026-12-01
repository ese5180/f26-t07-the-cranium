# Demo Pi setup: CRANIUM Mix, the nRF7002 DK and the console

From a blank microSD card to a Pi that plays on the FLX4 and shows each track on the console, in about 30 minutes.
The card gets **Pi OS 1.12.0** (golden): Raspberry Pi OS trixie with CRANIUM Mix, the Cranium plays link and the
over-the-air update services, the same software tested on CRDEMI0001's Pi on 2026-11-30.

## What you need

- Raspberry Pi 5 (4 GB), its power supply, an HDMI display, a USB keyboard and mouse
- A **16 GB or larger** microSD card, and a computer with a card reader
- The **USB drive "cranium"**: it holds `cranium-os-1.12.0-card.img.xz`, the whole card in one file
- The **nRF7002 DK** with the Pi firmware, on the console as **CRDEMI0001**, and its USB cable
- **6 female-to-female jumper wires**
- The **Pioneer DDJ-FLX4** and its USB cable, plus speakers or headphones on the FLX4's output

## 1. Write the card (about 10 minutes)

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on any Mac or PC.
2. **Choose Device:** Raspberry Pi 5. **Choose OS:** *Use custom*, then pick `cranium-os-1.12.0-card.img.xz` from
   the USB drive. **Choose Storage:** the microSD card.
3. When it asks about OS customisation, choose **No**. Customisation would change the card, and the Pi then
   could not take later updates.
4. Write. Imager checks the card when it is done.

**No USB drive?** Build the card from the console instead, on any Linux computer or Pi with a card reader:

```bash
# On a computer with this repository and a console API token (scripts/README.md):
CRANIUM_CONSOLE_URL=https://craniumiot.com python3 scripts/console/golden-images.py --out images.json
scp images.json cranium@<pi>:
# On the Pi, with the new card in a USB reader. This ERASES the card it names: check with lsblk first.
sudo ~/cranium/pi/bin/cranium-flash-golden --device /dev/sda --erase /dev/sda --from-console images.json
```

That downloads the golden images (6.5 GB) and checks every byte. It takes about 20 minutes on a good connection.

## 2. Wire the Pi to the DK (power both off)

![Raspberry Pi 5 to nRF7002 DK wiring](images/pi-nrf-wiring.svg)

| Signal | Raspberry Pi 5 | nRF7002 DK |
| --- | --- | --- |
| SCLK | pin 23 (GPIO11) | D13 |
| MOSI | pin 19 (GPIO10) | D11 |
| MISO | pin 21 (GPIO9) | D12 |
| CS | pin 24 (GPIO8, CE0) | D10 |
| READY | pin 22 (GPIO25) | D9 |
| Ground | pin 25 | GND |

The wires go straight across: both sides are 3.3 V. Keep them short. Pin 1 of the Pi header is the square pad. Odd
pins are on the inner row, nearest the board's centre.

## 3. Plug in and start

1. Put the card in the Pi. Plug in the HDMI display, the keyboard and mouse, and the **FLX4**, using its USB cable,
   into a Pi USB port.
2. Power the DK from its USB cable, which can go into the Pi. Then power the Pi.
3. The Pi logs in on its own, and **CRANIUM Mix opens full screen**. The plays link and collector start with it.
4. **First time only:** in CRANIUM Mix, **MENU → Audio Setup**, choose the **DDJ-FLX4** as the output, then **Play**
   to test it. The choice is kept on the card.

The board needs Wi-Fi for the console. If `STATUS` on its serial console (115200 baud) does not say
`cloud connected`, set Wi-Fi there with `WIFI|<network>|<password>`. The Pi itself does not need Wi-Fi for the demo.

## 4. Check it end to end (2 minutes)

1. Play a track on the FLX4. Within a few seconds, the console's board page for CRDEMI0001 lists it under **Plays**:
   title, artist, BPM, key and length.
2. On the console's **Firmware** page, **Raspberry Pi OS updates**, CRDEMI0001's Pi shows **1.12.0** within a minute
   of starting.

If no play appears, check the wiring first. Then, on the Pi (keyboard, Ctrl+Alt+T for a terminal):
`systemctl --user status cranium-link` should say *active*, and `~/cranium/pi/bin/cranium-link --status` should print a
`Frame(type=0x81 ...)` line.

## 5. The over-the-air part of the demo

Do the **nRF update first**: it is untested with the Pi, and the board can go back if it misbehaves.

| Show | On the console | Takes | Watch for |
| --- | --- | --- | --- |
| nRF firmware | Firmware, deploy **1.20.4** to CRDEMI0001 | ~2 min, the board restarts | the board's version reads 1.20.4 |
| Pi OS, first | Raspberry Pi OS updates, deploy **1.12.1** | ~2 min to read, ~10 min trial | Offered, Fetched, Applied, then **Kept** |
| Pi OS, again | deploy **1.12.2**, then **1.12.3** | the same each | the Pi's version moves up |

- **Pause the music before deploying a Pi OS update.** While a deck plays, the Pi holds the restart. That is on
  purpose: the audience sees the update wait, then go through when the music stops.
- After each **Kept**, wait about a minute before the next deploy: the console learns the new version from the
  board's next report.
- The Pi restarts during each Pi OS update. CRANIUM Mix and the plays link come back on their own.
- Don't unplug anything during an update. A failed update goes back to the version it ran, and the console says
  **Failed**.

A Pi that was **not** imaged from this card (CRDEMI0001's own Pi, on 1.11.x) takes **1.11.2, 1.11.3, 1.11.4**
instead. The console offers each board only the update that starts from what it runs.

## If something goes wrong

| Problem | Fix |
| --- | --- |
| CRANIUM Mix says *No Output Devices* | Choose **Continue**, then MENU → Audio Setup → DDJ-FLX4 |
| FLX4 does nothing | Unplug and replug it: CRANIUM Mix retries the controller on hot-plug |
| No plays on the console | Check the wiring and `cranium-link --status` (step 4). Check the board's `STATUS`: `cloud connected` |
| A Pi OS update sits at *Offered* | Is music playing? Pause it. Otherwise wait: the Pi checks every minute |
| Deploy says *device busy* | An earlier deployment is unfinished: cancel it **with force** on the console, then deploy |
| Deploy says *no package* | The console has not heard the Pi's new version yet: wait a minute |
