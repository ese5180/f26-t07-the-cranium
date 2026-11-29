# firmware/app/src

The application's sources. Every folder here is on the include path (`firmware/app/CMakeLists.txt`, and
`firmware/tests/host/Makefile` for the host tests), so an `#include` names only the header.

| Folder | What is in it |
| --- | --- |
| `.` | The main loop (`main.c`), the serial console (`console*.c`), Wi-Fi (`net.c`), and the shared core: device ID, identity, storage, LEDs and buttons, health, diagnostics, reset cause, boot diary, factory reset |
| `bt/` | Firmware update over Bluetooth, its status characteristic, the board's own passkey, and offline mode (`bt_offline.c`) |
| `cloud/` | AWS IoT: the connection, jobs and shadow (`cloud.c`), commands, events and location |
| `ota/` | Firmware update over the air: the job, the download, the outcome after a restart, image compatibility and versions, and the golden image promotion job (`golden_promote.c`) |
| `mflt/` | Memfault, in a build with it (`memfault.conf`): its hooks, and its chunks over AWS IoT |
| `own/` | Our own diagnostics, the default build's from 1.22.0: the crash record, filled by Zephyr's fatal error hook, and the hourly heartbeat line; the supply readings both heartbeats use |
| `policy/` | Decisions kept apart from the hardware, so the host tests can run them: when to join Wi-Fi, when a board is stuck, what an update over Bluetooth may do, which passkey is allowed, which golden promotion job to take (`golden_job_policy`), what offline mode may do (`bt_offline_policy`) |

The console, `net.c`, `device.c` and `identity.c` stay at the top because the cloud tests read their
limits and command table from these paths (`cloud/web/test/serial.test.mjs`, `cloud/api/test/release.test.mjs`).
