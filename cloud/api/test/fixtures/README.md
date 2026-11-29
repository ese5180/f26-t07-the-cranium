# Test fixtures

Small firmware images made with MCUboot's `imgtool` from a 600-byte payload, used by
`../mcuboot.test.mjs` and by the API tests next to it, by the web tests and by the local
preview (`cloud/dev/`). They are not real firmware and no device trusts the keys that
signed them: those keys were generated for the tests and discarded, and only their
public halves (`test_signing_pub.pem`, `other_signing_pub.pem`) are kept here.

Every image was made with
`imgtool sign --header-size 0x200 --pad-header --align 4 --slot-size 0x10000` plus:

| File | Extra options |
| --- | --- |
| `valid-1.2.3+4.signed.bin`, `valid-1.2.3+5.signed.bin` | `-k test_key --version ... --rom-fixed 0x30000` |
| `valid-padded-signature.signed.bin` | as above with `--version 2.0.0 --pad-sig` |
| `with-security-counter.signed.bin` | `--security-counter 7` (adds a protected TLV area) |
| `no-rom-fixed.signed.bin` | no `--rom-fixed` |
| `other-load-address.signed.bin` | `--rom-fixed 0x10000` |
| `signed-with-other-key.signed.bin` | `-k other_key` |
| `signed-with-rsa.signed.bin` | an RSA-2048 key |
| `hash-only-unsigned.bin` | no key |
| `padded-and-confirmed.signed.bin` | `--pad --confirm` |
| `full-public-key.signed.bin` | `--public-key-format full` |

`pi-delta.json` holds two Raspberry Pi image packages as `tools/pi_image.py package` of PR #279 wrote them
(their headers and block tables; the images are rebuilt from the rule in its `about`) and what
`tools/pi_image.py diff` said of the pair. The key that signed them was generated for the test and discarded;
its public half is `pi_test_signing_pub.pem`. `../pi-images.test.mjs` reads them.

`pi-os.json` holds two Raspberry Pi OS update files as the Pi's own `pi/cranium_ota.py make` (feature/tryboot)
wrote them, whole, in base64: `delta` is 1.3.0 from 1.2.1 and `full` is a full image of 2.0.0, of small stand-in
partitions. The Ed25519 key that signed them was generated for the test and discarded; `publicKey` is its public
half, as base64 DER. `make_pi_os_fixture.py` makes the file again (`python3 make_pi_os_fixture.py <a checkout of
feature/tryboot> pi-os.json`, with OpenSSL 3). `../pi-os.test.mjs` and `../../../web/test/pi-os.test.mjs` read it.
