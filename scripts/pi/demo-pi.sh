#!/usr/bin/env bash
# scripts/pi/demo-pi.sh: everything around the Pi OS update and plays demo, run from a laptop's Terminal
# (macOS or Linux).
# You deploy the updates yourself on the console (Firmware page, Raspberry Pi OS updates, Deploy);
# this script gets the Pi and the board ready for that, follows what the Pi does, and turns plays on and off.
#
#   scripts/pi/demo-pi.sh status        one look at everything: Pi version and update state, what runs, the board
#   scripts/pi/demo-pi.sh ready         get ready to deploy an update: stops the play link (it blocks updates) and
#                              waits for the Pi's next update check to come back clean
#   scripts/pi/demo-pi.sh watch         follow the Pi through an update you deployed (Ctrl-C to stop watching)
#   scripts/pi/demo-pi.sh plays-on      start the play link, the collector and Mixxx (after an update reboots the Pi,
#                              all three are off); then play a song in Mixxx on the Pi's screen
#   scripts/pi/demo-pi.sh plays-off     stop the play link only (Mixxx and the collector keep going; plays wait in a
#                              queue and are sent when the link starts again)
#   scripts/pi/demo-pi.sh board         the board's own status, read from its USB serial console
#
# The Pi's address is needed: PI=cranium@<address> scripts/pi/demo-pi.sh status (export PI once for the demo;
# on campus Wi-Fi it can change: the Pi's desktop shows it in the Wi-Fi menu). Needs ssh to the Pi with a key,
# as the cranium user, and sudo there without a password (as Raspberry Pi OS sets it up). The board's serial
# console is found by itself among /dev/cu.usbmodem* (macOS) or /dev/ttyACM* (Linux): its J-Link shows two
# ports and only one answers; BOARD_PORT=<port> picks one.
#
# THE DEMO, IN ORDER
#   1. scripts/pi/demo-pi.sh status          Pi on 1.5.0, idle; board OPERATING, cloud connected
#   2. scripts/pi/demo-pi.sh ready           pause any song first: while audio plays, the Pi holds an update's restart
#   3. Console: deploy Pi OS 1.6.0 to CRDEMI0001
#   4. scripts/pi/demo-pi.sh watch           offered -> Pi reads it (~1 min) -> writes its spare slot (~10 min, quiet) ->
#                                   reboots on trial -> kept. The console shows the same stages.
#   5. Wait ~1 minute after "Kept" (the console learns the new version from the board's next heartbeat;
#      deploying sooner answers "no package"), then deploy 1.7.0, watch; then 1.8.0, watch.
#   6. scripts/pi/demo-pi.sh plays-on        then play a song in Mixxx: it shows on the board's page under Plays.
#
# WHY THINGS ARE AS THEY ARE
#   - The play link and the Pi's update check both need the board's READY line (GPIO 25), and only one program
#     can hold a GPIO line: while the link runs, the update check fails ("Device or resource busy") and a
#     deployed update sits at "Offered". `ready` stops the link; `plays-on` starts it again.
#   - Each update reboots the Pi, which stops Mixxx, the collector and the link (they are started by hand).
#   - A failed update is safe: the Pi goes back to the version it ran, and the console says "Failed".
#   - Don't unplug the Pi's power, the Pi-to-board wires, or the board's USB during an update.

set -uo pipefail

PI="${PI:-}"
BOARD_PORT="${BOARD_PORT:-}"

# Run something on the Pi as the cranium user, with its desktop session's environment (for systemctl --user).
on_pi() {
  [ -n "$PI" ] || { echo "set PI=cranium@<the Pi's address>, for example: PI=cranium@192.0.2.10 $0 status (the Pi's desktop shows its address in the Wi-Fi menu)" >&2; return 1; }
  ssh -o ConnectTimeout=10 "$PI" "export XDG_RUNTIME_DIR=/run/user/1000; $1"
}

pi_state() {
  # The running version, and the update state: pending (on trial), last (confirmed or rolled back).
  # sudo -n: a sudo that wants a password fails at once and says so, instead of reading as "no answer".
  on_pi 'printf "Pi OS %s   " "$(cat /etc/cranium-os)"; sudo -n python3 -c "
import json
d = json.load(open(\"/data/cranium-ota/state.json\"))
p, l = d.get(\"pending\"), d.get(\"last\") or {}
part = __import__(\"glob\").glob(\"/data/cranium-ota/*.part\")
print((\"ON TRIAL: \" + p[\"version\"] if p else \"idle\")
      + \"   last: \" + str(l.get(\"version\")) + \" \" + str(l.get(\"result\"))
      + (\"   (an update is downloaded / being written)\" if part else \"\"))
"'
}

case "${1:-}" in
  status|ready|watch|plays-on|plays-off)
    [ -n "$PI" ] || { echo "set PI=cranium@<the Pi's address>, for example: PI=cranium@192.0.2.10 $0 status (the Pi's desktop shows its address in the Wi-Fi menu)" >&2; exit 2; } ;;
esac

case "${1:-}" in
  status)
    echo "== Pi ($PI)"
    pi_state || { echo "no state from $PI: rebooting, another address, or sudo there asks for a password (it must not)"; exit 1; }
    on_pi 'for u in cranium-mixxx-run cranium-collect-run cranium-link-run; do printf "  %-22s %s\n" "$u" "$(systemctl --user is-active $u)"; done
           tail -1 ~/.cranium/messages.jsonl 2>/dev/null | grep -q "\"pl\":1" && echo "  music: PLAYING (an update waits for it to stop)" || echo "  music: not playing"
           echo "  last update check: $(journalctl -u cranium-update-fetch -o cat --since -3min --no-pager | grep -E "nothing offered|busy|RESULT|taking|offered" | tail -1)"'
    echo "== Board"
    "$0" board
    ;;

  ready)
    # Stop the play link so the Pi's update check can use the READY line, then wait for a clean check.
    on_pi 'systemctl --user stop cranium-link-run 2>/dev/null; echo "play link: $(systemctl --user is-active cranium-link-run)"'
    on_pi 'tail -1 ~/.cranium/messages.jsonl 2>/dev/null | grep -q "\"pl\":1" && echo "NOTE: music is playing in Mixxx; pause it, or the update waits to restart until it stops."'
    echo "waiting for the Pi's next update check (once a minute)..."
    on_pi 't=$(date +%s); r=""; for i in $(seq 1 36); do r=$(journalctl -u cranium-update-fetch -o cat --since "@$t" --no-pager | grep -E "nothing offered|busy|taking|RESULT|offered" | tail -1); [ -n "$r" ] && { echo "update check: $r"; break; }; sleep 5; done
           [ -n "$r" ] || echo "no update check seen in 3 minutes: is cranium-update-fetch.timer running, and can this user read its journal?"'
    echo "If it says \"nothing offered\": ready. Deploy on the console now."
    ;;

  watch)
    # Print each change on the Pi until Ctrl-C. "no answer" for a minute or two = it is rebooting into the trial.
    echo "watching $PI (Ctrl-C to stop)"
    prev=""
    while true; do
      now=$(pi_state 2>/dev/null || echo "no answer (rebooting, or busy writing)")
      if [ "$now" != "$prev" ]; then echo "$(date +%H:%M:%S)  $now"; prev="$now"; fi
      sleep 15
    done
    ;;

  plays-on)
    # Start whatever is not running: the link (to the board), the collector (Mixxx -> messages), Mixxx itself.
    # Mixxx goes through XWayland (QT_QPA_PLATFORM=xcb): this Mixxx build has no Qt Wayland plugin.
    on_pi '
      for u in cranium-link-run cranium-collect-run cranium-mixxx-run; do systemctl --user reset-failed $u 2>/dev/null; done
      systemctl --user is-active -q cranium-link-run    || systemd-run --user --unit=cranium-link-run /home/cranium/cranium/pi/bin/cranium-link
      systemctl --user is-active -q cranium-collect-run || systemd-run --user --unit=cranium-collect-run /home/cranium/cranium/pi/bin/cranium-collect
      # Not a second Mixxx: ours, or one started from the desktop, as Mixxx or as CRANIUM Mix (nauticmixxx).
      systemctl --user is-active -q cranium-mixxx-run || pgrep -x mixxx > /dev/null || pgrep -x nauticmixxx > /dev/null || \
        systemd-run --user --unit=cranium-mixxx-run --setenv=DISPLAY=:0 \
          --setenv=XDG_RUNTIME_DIR=/run/user/1000 --setenv=QT_QPA_PLATFORM=xcb /home/cranium/cranium/pi/bin/cranium-mixxx
      sleep 8
      for u in cranium-mixxx-run cranium-collect-run cranium-link-run; do printf "  %-22s %s\n" "$u" "$(systemctl --user is-active $u)"; done'
    echo "Play a song in Mixxx on the Pi's screen; it shows on the board's page under Plays within seconds."
    echo "Before deploying an update: pause the song and run scripts/pi/demo-pi.sh ready"
    ;;

  plays-off)
    on_pi 'systemctl --user stop cranium-link-run 2>/dev/null; echo "play link: $(systemctl --user is-active cranium-link-run)"'
    ;;

  board)
    # Ask the board for STATUS on its serial console without opening screen (the port must not be open
    # elsewhere: leave screen with Ctrl-A, then K, then Y). Its J-Link shows two ports; the console is the one
    # that answers. stty takes -f on macOS and -F on Linux.
    flag=-F; [ "$(uname)" = Darwin ] && flag=-f
    ports=("$BOARD_PORT")
    [ -n "$BOARD_PORT" ] || ports=(/dev/cu.usbmodem* /dev/ttyACM*)
    for port in "${ports[@]}"; do
      [ -e "$port" ] || continue
      out=$( ( exec 3<>"$port"; stty "$flag" "$port" 115200 raw -echo
        (cat <&3 & c=$!; sleep 6; kill $c) & sleep 1
        printf '\r\nSTATUS\r\n' >&3; wait ) 2>/dev/null | tr -d '\r' |
        grep -E "^(state|firmware|wifi network|wifi link|cloud|mqtt|update|pi link|pi plays|pi last np)" |
        sed 's/^/  /' | cut -c1-150 )
      if [ -n "$out" ]; then echo "  (on $port)"; echo "$out"; exit 0; fi
    done
    echo "no board answered on ${ports[*]} (plugged in? leave screen with Ctrl-A, K, Y)"
    exit 1
    ;;

  *)
    sed -n '2,39p' "$0" | sed 's/^# \{0,1\}//'
    ;;
esac
