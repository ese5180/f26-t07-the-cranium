# Bluetooth relay

When a board has no Wi-Fi, a phone running the Cranium app can carry the board's own connection to AWS IoT
over Bluetooth LE. The board keeps its end-to-end TLS and MQTT session with its own X.509 certificate. The
phone only moves opaque bytes between Bluetooth and a TCP connection to the AWS IoT endpoint on port 8883,
the way a Wi-Fi router would. It never sees plain text and holds no credential of the board's. AWS IoT and the
console change nothing: the board shows as online, with its own identity.

Status: firmware 1.21.0 (opt-in build for the nRF7002 DK) and the iPhone and Android apps, as draft pull
requests. **Not tried on hardware.**

- [How it works](#how-it-works)
- [Choosing the approach](#choosing-the-approach)
- [The relay protocol](#the-relay-protocol)
- [Wi-Fi or relay](#wi-fi-or-relay)
- [Reconnection and buffering](#reconnection-and-buffering)
- [Security](#security)
- [The apps](#the-apps)
- [Cost in flash and RAM](#cost-in-flash-and-ram)
- [What is left](#what-is-left)
- [Decided for the owner](#decided-for-the-owner)

## How it works

```
 board (nRF7002 DK)                          phone (Cranium app)                 AWS IoT
 ------------------                          -------------------                 -------
 cloud.c, aws_iot, mqtt_helper  (unchanged)
 TLS socket (Zephyr + mbedTLS,  (unchanged)
   key and certificate in TF-M)
 relay socket  <-- L2CAP CoC frames -->      RelayPump  <-- TCP :8883 -->        <thing>'s session
 (src/bt/ble_relay.c)                        (bytes only)
```

1. After a minute with no Wi-Fi, a provisioned board starts Bluetooth and advertises the relay service
   (`D38F3C14-34A8-4CDD-8E9A-BDB7FE83A2F0`). The advertisement carries the service and the board's random
   Bluetooth name (`Cranium-XXXX`) and nothing of its cloud name, as for Bluetooth update.
2. The user turns the relay on for a board in the app. The app connects, reads the PSM from the service's one
   characteristic (`D38F3C15-…`), and opens an L2CAP connection-oriented channel on it.
3. The board sends HELLO with its thing name. The app goes on only if that is the board the user picked.
4. The board's cloud connection goes over the relay: `cloud_connect()` sees no Wi-Fi and an open channel.
   `mqtt_helper` resolves the endpoint and opens its TLS socket as always. While that connection is being
   made, the endpoint's name resolves to 192.0.2.1 (TEST-NET-1, routed nowhere), and the TCP socket under the
   TLS socket is the relay socket. Its `connect()` sends OPEN (host and port). The app checks the host, opens
   TCP to it, and answers OPENED.
5. From then on, the TLS records go both ways as DATA frames: the TLS handshake with the board's certificate,
   MQTT CONNECT and SUBSCRIBE, the shadow reports, events, Memfault chunks, commands and job messages.
6. Wi-Fi back for 30 s: the board sends CLOSE (hand-back), ends the relayed connection and connects again
   over Wi-Fi at once. The relay offer stops.

## Choosing the approach

The board's TLS lives in Zephyr's socket layer: `mqtt_helper` makes a socket with `IPPROTO_TLS_1_2`, sets the
security tag (201, the board's key and certificate in TF-M protected storage) and the host name, and Zephyr's
`sockets_tls.c` runs mbedTLS over a TCP socket that it makes with `zsock_socket()`. Three ways to put
Bluetooth under that were weighed.

### 1. MQTT custom transport over L2CAP, with TLS done by hand

Zephyr's MQTT library can take a custom transport (`CONFIG_MQTT_LIB_CUSTOM_TRANSPORTS`). The transport would
run mbedTLS itself over the L2CAP byte stream, with the board's key from TF-M.

- `mqtt_helper` (and NCS's `aws_iot` above it, which `cloud.c` uses) always sets `MQTT_TRANSPORT_SECURE` and
  always resolves the host first. A custom transport means a second MQTT client next to `aws_iot`, or a fork of
  `mqtt_helper`: two connection paths in `cloud.c` to keep the same.
- The TLS set-up that `sockets_tls.c` does (credentials from the security tag, SNI, peer verification, the
  record buffers, the handshake loop) would be written again, by hand, for one path. That is where mistakes
  in the security of a connection come from.
- A second mbedTLS context next to the socket layer's would double the 16 KB input record buffer at the
  moment both exist. The board does not have that RAM.

### 2. A relay socket family under the TLS socket (chosen)

Zephyr looks for a socket implementation in a fixed order: TLS (priority 45), then any registered family,
then the native one (50). The relay registers a family at 48 that answers only while a relayed connection is
being made, and only for IPv4 TCP. The TLS socket asks for its TCP socket in that window and gets the relay
socket; everything above it is unchanged.

- No change to `mqtt_helper`, `aws_iot`, the TLS layer or the board's credentials. `cloud.c` gains six lines
  around `aws_iot_connect()`.
- DNS: `mqtt_helper` resolves the endpoint with `getaddrinfo()`, and the same string is the TLS host name for
  SNI and certificate checks, so the name cannot be swapped for an address. Zephyr's DNS hook for offloaded
  sockets (`socket_offload_dns_register()`, which needs `CONFIG_NET_SOCKETS_OFFLOAD`) is switched on only
  around that one `aws_iot_connect()`, and answers only that host name. Any other name fails while it is on.
  Its results are allocated as the native resolver's are, so a result from either one is freed correctly by
  the other's `freeaddrinfo()`. `CONFIG_NET_SOCKETS_OFFLOAD` adds the hook, one pointer per network interface
  and a check in the send path, and leaves out `getnameinfo()`, which nothing uses. No socket is offloaded.
- The relay socket implements only what `sockets_tls.c` calls on its carrier: a blocking `connect()`,
  non-blocking `sendto()` and `recvfrom()`, `poll()`, `fcntl()` for the blocking flag, `SO_ERROR`, `shutdown()`
  and `close()`. It follows `socketpair.c` in the SDK: one poll signal for readable, one for writable.

### 3. PPP (or IP) over Bluetooth

The board would run an IP link to the phone (PPP over a serial-like channel, or 6LoWPAN-style IPSP), and the
phone would route or NAT it to the internet.

- iOS lets an app neither route packets nor run a NAT: that takes a Network Extension (a packet tunnel
  provider), with its own entitlement, review and memory limit, and a VPN profile the user approves. Android
  would need a `VpnService` or a user-space TCP/IP stack in the app.
- The phone would have to run a TCP/IP stack per board for nothing: the board only ever talks to one host on
  one port.
- On the board, a second network interface and PPP framing cost more flash and RAM than the relay, with the
  same TLS on top.

## The relay protocol

### L2CAP or GATT

The relay uses an L2CAP connection-oriented channel (LE credit-based flow control):

- iOS (`CBPeripheral.openL2CAPChannel`, iOS 11 and later) and Android (`BluetoothDevice.createL2capChannel`,
  API 29 and later) both hand it over as an input and an output stream. macOS has the same API as iOS.
- Credits are real flow control in both directions: the board gives the phone a credit only for room it has,
  and a phone that stops reading stops the board's sends.
- Throughput is better than notifications and write-without-response, with less overhead per byte.

The PSM is allocated by the stack and published in a readable characteristic, as Apple's guidance has it,
so the apps never assume a number.

GATT (a write-without-response characteristic in, notifications out, the same frames) would be the
fallback for Web Bluetooth, which has no L2CAP, and so for the desktop app if it ever relays from a browser
engine. It is not built: GATT has no flow control from board to phone beyond the link's, and the board would
need a buffer for notifications. The Mac app can use L2CAP as the iPhone app does.

### Frames

The channel is a byte stream to the apps, so every message is a frame: a type byte, a 16-bit little-endian
length, and that many bytes (at most 512). `src/policy/ble_relay_proto.h` defines them; the apps' tests hold
the same sample bytes that `build/ble_relay_tests --print` prints.

| Type | Name | From | Payload |
| --- | --- | --- | --- |
| 0x01 | HELLO | board | version (1), flags (0), largest DATA it takes (u16), thing name |
| 0x02 | OPEN | board | port (u16), host |
| 0x03 | OPENED | phone | none |
| 0x04 | DATA | either | bytes of the TLS stream |
| 0x05 | CLOSE | either | reason: 0 normal, 1 refused, 2 connect failed, 3 peer closed, 4 timeout, 5 protocol, 6 hand-back |

A reader skips a frame type it does not know, so a later version can add frames. One channel carries one
stream at a time; after a CLOSE the next OPEN starts a new one on the same channel. The board sends one frame
per SDU of at most 247 bytes; the phone may send frames split or joined across SDUs as it likes.

## Wi-Fi or relay

`src/policy/ble_relay_policy.c` decides, and the host tests cover it:

- **Offer.** The board advertises the relay when it is provisioned, not in factory mode, has a passkey of its
  own that is not locked, no Bluetooth update window or post-update status is open, and Wi-Fi has been down for
  60 s without a break. A window that opens
  takes the radio: the relay's advertising stops and its phone is let go. The offer comes back when the window
  closes.
- **Path.** Each cloud connection picks its path when it starts: Wi-Fi if Wi-Fi is up, else the relay if a
  channel is open. A connection keeps its path to the end.
- **Hand-back.** A relayed connection ends once Wi-Fi has been back for 30 s; the board then connects again at
  once, over Wi-Fi.
- **Updates.** No firmware comes over the relay: the image download is HTTPS straight from S3, which the relay
  socket does not carry. A job offer that arrives over the relay is left queued in AWS IoT, and the board takes
  it once it is on Wi-Fi again. An update already under way goes on as it would with no network.
- **Trials.** An image on trial is not confirmed by a relayed connection (`ota_on_cloud_up()`): that connection
  takes no update, so it proves nothing about the next one, and an image that broke Wi-Fi would otherwise be
  kept for good. The trial passes on the first Wi-Fi connection, the hand-back's for example, or times out and
  the bootloader goes back to the image before, as it does with no Wi-Fi at all.
- The board's restart rules (`stuck.c`) count Wi-Fi link time only, so a relay that cannot reach the cloud
  never restarts the board.

## Reconnection and buffering

The relay is a pipe, not a store:

- When the Bluetooth link or the channel goes, the stream ends (reason "link"), the TLS socket reads an error,
  MQTT goes down, and the board's usual back-off reconnects over whatever is there: Wi-Fi, or the same phone
  once it is back, or another.
- When the phone's TCP connection ends, the phone sends CLOSE "peer closed"; the board sees the end of the
  stream, and reconnects the same way.
- OPENED must come within 15 s of OPEN, or the stream ends with "timeout".
- A phone whose L2CAP MTU is smaller than the longest OPEN (133 bytes) is let go when its channel opens; the
  board's frames are never longer than the phone's MTU. iOS and Android normally offer far more; the console
  says what each phone took ("RELAY channel open").
- Nothing is replayed across connections. TLS forbids it, and the board's own logic already deals with
  reconnects: QoS 1 shadow reports are sent again by the next report, events wait in their queue, Memfault
  chunks wait for their acknowledgement.
- Buffers on the board: 768 bytes in (three credits of 247), two 247-byte SDUs out. The phone buffers at most
  64 KB from TCP before it stops reading the socket.

## Security

**What the phone can do:** drop bytes, delay them, end the connection, or refuse to relay. That is what any
router on the path can do.

**What it cannot do:** read or change what the board and AWS IoT say, or speak for the board.

- The board runs TLS itself, as before, with peer verification required (`ZSOCK_TLS_PEER_VERIFY_REQUIRED`), the
  Amazon root CA from its own protected storage and the endpoint's name for SNI and the certificate check. The
  address 192.0.2.1 plays no part in that check. A phone that connected somewhere else could not show a
  certificate for the endpoint's name, so the handshake would fail.
- The board's private key never leaves TF-M. The phone gets nothing that would let it connect as the board.
  AWS IoT's policy ties the certificate to the thing name, as always.
- TLS stops replay, reordering and changed bytes within a connection; each connection has a new handshake.
- The board names in OPEN, and its DNS hook resolves, only its own AWS IoT endpoint from its provisioned
  settings, exactly (`ble_relay_host_is_own()`): another endpoint in the same region is not resolved. The phone
  connects only to the host in OPEN, only if it is exactly the fleet's endpoint from the app's configuration
  (`iotEndpoint`, from `GET /api/apps/config` or `apps/configure.sh`), and only on port 8883. An app with no
  endpoint configured does not relay. A board, or anything pretending to be one, cannot use a phone as a proxy
  to anywhere else, not even to another AWS IoT endpoint in the region.
- The app relays only for the board the user named. Before it connects, it takes only a board advertising the
  Bluetooth name the user gave (`Cranium-` and four hex digits, the name its passkey goes by): the pairing comes
  before HELLO, so with several boards off the same Wi-Fi, a passkey typed for one board would otherwise count as a
  wrong one on another's lock. After the pairing it checks the thing name against HELLO. Neither is signed: the
  checks are of what the board says it is, not proof of it, so "Relaying for <board>" means "for a device that says
  it is <board>". The board's own TLS is what proves the board to AWS IoT.

**Pairing.** The relay needs a link paired with the board's own passkey, the one Bluetooth update and offline
mode use (`BT_OFFLINE|NEW`, `src/bt/bt_passkey.h`): LE Secure Connections with MITM protection and a 16-byte
key, as an update window's link. A board without a passkey of its own, or with it locked, does not offer the
relay: with no cloud there is no other passkey a phone could know.

- The board asks for the pairing as soon as the phone connects (`bt_conn_set_security(BT_SECURITY_L4)`), the PSM
  characteristic is readable only at that level (`BT_GATT_PERM_READ_LESC`), and so is the L2CAP server
  (`sec_level = BT_SECURITY_L4`). `on_accept()` and `on_chan_connected()` check the link again
  (`ble_relay_link_paired()`): a channel on a link that has not paired is let go with no HELLO
  (`ble_relay_on_channel(..., paired = false)`), so nothing, not even the thing name, goes to a phone that has
  not paired. Host tests: `test_a_channel_on_an_unpaired_link_is_refused`,
  `test_a_link_pairs_as_an_update_windows_does`, `test_never_offered_without_the_boards_own_passkey`.
- The passkey is read out of protected storage when the relay is offered and wiped when the offer ends, as for
  a window. Each wrong passkey counts towards its lock (3, across restarts), as in a window, and three failed
  pairings end the offer until the next one, at once, also while the third phone is still connected: the tick
  then keeps disconnecting it, as for a window that has closed.
- The relay is advertised under the name of the passkey stored when it is offered (`Cranium-` and its four hex
  digits), whatever a window earlier in the boot advertised. A passkey stored during an offer (`BT_OFFLINE|NEW`,
  `BT_PASSKEY|`), also one that three failures have ended while Wi-Fi is still down, lets the relay's phone go,
  since it paired with the old one; the tick keeps disconnecting it, as for a window, and once it has gone the
  offer goes on under the new passkey and its name. Erasing the passkey ends the offer
  (`bt_ota_relay_passkey_changed()`).
- Host tests of `bt_ota.c` with the relay compiled in (`test_bt_ota_relay.c`, which runs every test of
  `test_bt_ota_passkey.c` again first): the advertising and its name, pairing only while offered and only at full
  strength, no command for a paired relay link, Button 1 during a relay, three failures, no offer without the
  board's own passkey, a passkey stored or erased during an offer or after three failures, and a phone of the old
  passkey or of the third failed pairing that cannot be disconnected. `test_console_bt_offline_relay.c`: `BT_PASSKEY|` and `BT_OFFLINE|NEW` tell
  the relay once the passkey is stored, and only then.
- No bond is kept: bonds stay forbidden (`CONFIG_BT_BONDABLE`, `CONFIG_BT_SETTINGS` are `#error`s in
  `bt_ota.c`). Each new link pairs again, so a phone that lost the link asks for the passkey again.
- A relay link gets nothing else that pairing opens: no SMP command (they need a window, `GATE_OPEN`, and a
  window that opens first drops the relay link and clears its pairing, `relay_yield()`), and nothing of offline
  mode (`bt_offline.c` refuses a relay link).

What is left for a listener: nothing of HELLO, OPEN or the board's TLS handshake, which all go over the
encrypted link. Someone who recorded a whole pairing could work the passkey out afterwards, as for a window
(`bt_passkey.h`), and the relay pairs far more often than windows do: on every new link, with nobody at the
board. Store a new one with `BT_OFFLINE|NEW` when that may have happened. **Denial of service:** the board takes
one Bluetooth connection at a time. A phone that holds the link without pairing keeps others away until the
pairing times out (30 s), and can connect again at once; three failed pairings end the offer, and a window opened
with Button 1 drops it. **The passkey's lock:** each wrong passkey on a relay link counts towards the passkey's
budget of 3, across restarts, and only storing a new passkey resets it; a cancelled passkey box counts as well
(Passkey Entry Failed is `BT_SECURITY_ERR_AUTH_FAIL` to the host). So anyone in range of a board that offers the
relay can lock its passkey with three tries, with no Button 1. The board then offers no relay, and offline mode's
windows show a new passkey on the serial console for each pairing, until a new one is stored there.

## The apps

The iPhone and Android apps have the same relay (#408, the apps' draft paired with this one; it replaces #398, #396, #394, #392, #382, #373 and #363):

- `RelayProtocol` (frames, a streaming reader, the host check) and `RelayPump` (the state machine and the
  bounded pipe), with no Bluetooth or sockets in them, tested with a fake channel and a fake socket.
- `RelayLink`: scan for the relay service, connect only to the board advertising the Bluetooth name given
  (`RelayCandidates.isNamed`), read the PSM, which makes the phone's system ask for the
  board's passkey and pair, then open the L2CAP channel on the paired link (iOS `CBL2CAPChannel`, Android
  `createL2capChannel`), then TCP with `NWConnection` (iOS) or a plain `Socket` (Android). No TLS in the app:
  the bytes are already the board's TLS. While the system asks for the passkey the app reports "pairing", for
  up to 60 s. A pairing that fails (a wrong passkey, none typed, or the board letting the link go) ends the
  relay ("stopped", with its words): the app does not try again by itself, because each wrong passkey counts
  towards the board's lock.
- Shell bridge: feature `bleRelay`, methods `ble.relay.start {thing, name}` (`name`: `Cranium-XXXX`, as offline
  mode lists it) and `ble.relay.stop`, event
  `ble.relay.state {state, thing, bytesUp, bytesDown, error}`. The page shows "Pairing with <board>: type its
  passkey when the phone asks", then "Relaying for <board>".
- The endpoint: the app's configuration has `iotEndpoint`, the fleet's AWS IoT endpoint, which
  `apps/configure.sh` copies from the stack (`cloud/.deploy/outputs.json`) and `GET /api/apps/config` returns. It
  is never written into the repository. The app takes the host from OPEN and opens TCP only if it is exactly
  that endpoint (above), and TCP goes to that name as configured, not to the board's spelling of it. An app
  built with no endpoint does not relay, and says why.
- A board whose HELLO names another board is let go and left alone for a minute, so that a phone looking for
  one board does not hold another's only link in a loop. A board that only went out of reach is tried again at
  once.
- **In the background, the relay stops.** Both apps end the relay when they go to the background and let go of
  the board's link, so that the board can take another phone; the page shows the relay as off when the app comes
  back, and the person starts it again. Without that, a suspended iPhone app would keep the link and relay
  nothing: iOS keeps a suspended app's connections and holds their events. The iPhone app has no Bluetooth
  background mode; with `bluetooth-central` CoreBluetooth would wake the app for incoming data, but iOS still
  suspends it between events and may close its TCP connection, so even then it would relay only while iOS lets
  it. On Android, a foreground service with a "Relaying for <board>" notification is what would let the relay
  go on with the app in the background or the screen off.
- The Mac and desktop apps come later. The Mac app can share the iPhone code (CraniumKit already builds for
  macOS). The desktop app would need the GATT fallback.

## Cost in flash and RAM

nRF7002 DK, application image, measured with `tools/memory_budget.py` on builds made with
`scripts/firmware/build.sh --keep --no-upload --without-key`:

| Build | Flash free | RAM free | Floors (flash / RAM) |
| --- | ---: | ---: | --- |
| default (no relay) | 37,986 | 932 | 37,888 / 900, unchanged; main's 1.19.6 has 37,970 / 932 |
| BLE relay (`--cmake-arg -DSB_EXTRA_CONF_FILE=ble_relay_sysbuild.conf`) | 23,970 | 916 | 23,552 / 900, new |

The relay takes **14,016 bytes of flash and 2,576 bytes of RAM**; 496 bytes of the flash are the pairing, the
exact endpoint and the offer's name and passkey (2026-11-28). The relay build is 418 bytes over its flash floor of 23,552. That floor was 24,064 until main's 1.19.4 and 1.19.5 (the longer HELP, then the golden promotion's last look) took 136 bytes of flash from this build, which left it 94 bytes under; main's 1.19.6 took none, the relay's own code is unchanged, and main's default build is 82 bytes over its own floor. The default build has none of the relay's code but `cloud_is_relayed()`, always false there (on main 1.19.5 and 1.19.6 it has 16 bytes more flash free than main's own build; on 1.19.3 and 1.19.4 the two were the same); it has 932 bytes of RAM free,
so the relay cannot simply be switched on there: it is opt-in, and its build gives it 2,560 of the 4,096 bytes
that `bt_ota.conf` adds to the kernel heap for Bluetooth (`CONFIG_HEAP_MEM_POOL_SIZE` 44,240 down to 41,680).
That leaves the application 916 bytes of RAM free, about what the default build keeps; a larger cut would only
leave static RAM unused, out of the heap that Wi-Fi, Bluetooth and TLS share. Whether the heap is still enough
with all three running is the first thing to check on hardware (`HEAP` on the serial console). No measured
low-water mark exists yet: the console's Vitals (least free heap over 7 days) for boards already on a Bluetooth
build would show whether 2.5 KB less is plausible before then.

Where the RAM goes: the 768-byte receive ring, two transmit buffers (596 bytes), the L2CAP channel (232), the
endpoint's name while routing (129), about 100 bytes of state, and about 740 bytes in the Bluetooth host's
dynamic-channel support and the offload hook. The flash: the dynamic-channel code in the Bluetooth host, the
relay module and socket, and the DNS hook. The ring and the transmit buffers are Kconfig options
(`CONFIG_APP_BLE_RELAY_RX_SIZE`, `CONFIG_APP_BLE_RELAY_TX_BUFFERS`); halving the ring would save 512 bytes at
some cost in throughput.

## What is left

- Everything on hardware: L2CAP with iOS and Android, a full TLS handshake through the relay (the AWS
  certificate chain is about 5 KB), MQTT keep-alive across the relay, hand-back to Wi-Fi, a link lost mid-stream.
- RAM: whether the relay build leaves enough heap for the Wi-Fi stack and TLS at the same time, under load.
- Android: a foreground service for relaying with the screen off. iOS: the `bluetooth-central` background mode
  and state restoration for the Bluetooth connection.
- On hardware, the pairing: after one wrong passkey from the phone, `STATUS|bluetooth` shows `bt failures 1 of 3`;
  whether cancelling the passkey box counts, on each phone; a phone relaying, then Button 1: the window opens and
  the relay link goes before the window's phone connects; the same with a phone that connected and never paired;
  `BT_OFFLINE|NEW` after a window, then Wi-Fi off: the phone finds the board under the new name; `BT_OFFLINE|NEW`
  while a phone relays: that phone goes, and the next one pairs with the new passkey; three failed pairings with
  fewer than three wrong passkeys (a passkey box left until it times out, say), then `BT_OFFLINE|NEW` with Wi-Fi
  still off: the phone finds the board under the new name; Android's `createL2capChannel` on a link that is paired but not bonded (a
  second passkey box would draw on the same budget).
- For the owner: the passkey's lock through the relay (Security). It could shrink to one try per outage (the first
  failed pairing ends the offer until Wi-Fi has come back), or the relay could have a passkey and budget of its
  own, apart from offline mode's.
- For the owner, with the lock: a device that advertises a board's Bluetooth name and the relay service can learn
  that board's passkey from the phone. In LE Secure Connections Passkey Entry the phone gives the passkey away
  bit by bit as the rounds go, so each failed attempt against the impostor teaches it at least one more of the 20
  bits, and none of those failures reach the real board's lock. The app can't tell the two apart before the
  pairing, and after a failure it asks the person to try again, so about 20 tries would give the passkey away. A
  check that costs little: after a failed pairing, if the real board's `STATUS|bluetooth` shows no new failure,
  the phone wasn't talking to that board, and a new passkey (`BT_OFFLINE|NEW`) is the safe move.
- The desktop app (GATT fallback) and the Mac app.
- The console could show "via Bluetooth relay" for a board, from a field in its report.

## Decided for the owner

The owner left these to judgement for the best result; decided 2026-11-28:

1. **The RAM cost:** the relay build keeps its 2,560 bytes of kernel heap for the relay, and its floors stay
   23,552 bytes of flash (24,064 until main's 1.19.4 and 1.19.5 took 136 bytes of it, 112 of them 1.19.5's; for the
   owner to confirm) and 900 of RAM.
   The default build is unchanged.
2. **Pairing:** required, with the board's own passkey and LE Secure Connections, as for Bluetooth update and
   offline mode (Security). The apps pair before they open the channel and stop on a failed or wrong passkey.
3. **The endpoint:** exact. The board resolves and names only its own endpoint from its provisioned settings,
   and the apps open TCP only to the fleet's endpoint from their configuration; another endpoint in the same
   region is refused on both sides.
