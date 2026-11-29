# Mac app changelog

## 0.4.2

- With two DKs plugged in, Board setup and the Serial console reach only the board the person chose for them. Up to 0.4.1 the first `usb.open` of a run asked which SEGGER J-Link to use, and every later one reopened that J-Link without asking, from any window, so Board setup of a second board (golden seal included) would have run on the first. Every `usb.open` now asks, as Chrome's port chooser does on the website, Board setup's log port included (the person picks the same board again). While a window has a port of one board open, choosing another is refused as busy. The sheet goes on the window whose page asked, not on the one in front. A port open in one window stays busy in the others, by its path (#332). Not yet tried with two boards plugged in; the tests cover MacSerial, but not which window the sheet goes on (MacShared and MacShellModel are not in the test target).
- Every board is a line of its own in the sheet. Two J-Links of one name (no serial number, or the same one, as an older J-Link set to SEGGER's USB-address identification reports) are told apart by their first port's name. Two J-Links that report the same serial number and product too (two at one USB address under that identification) are two boards, told apart by where each is plugged in (its USB location), as J-Links without a serial number already were. Up to 0.4.1 the popup dropped a name it had already, and every line after it opened the board after the one it named, so of two J-Links without a serial number only the first could be chosen (#332). With two or more boards the sheet starts on "Choose a board", as Chrome's chooser starts with none picked, so Return alone chooses no board. The sheet says Board setup asks a second time, for the log port.
- Reload in the main window, when a newer kept bundle is there, loads every window's page again, as Sign Out does. A board's window was left on the old pages, and its Board setup and Serial console were then not found (they load from the old build's folder). While a board's window has a serial port open or holds the Bluetooth radio (Board setup, the Serial console, a Bluetooth update), Reload loads the main window's page again on the pages it has, and says the newer ones open once that window is done, so no Board setup or update is cut short.
- A page asked for by its file's own address (`/admin/index.html`, `/index.html`) is not found, so no page comes without its Content-Security-Policy: CraniumKit's `lookup` and `ShellPolicy.headers`, shared with the iPhone app 0.9.7 (#333).

## 0.4.1

- Disconnect on the Serial console frees the board's serial port again, for other programs and the app itself. The app takes a port for its own use (TIOCEXCL), and macOS kept that until every program with the port open closed it, so with another program also holding it (a serial monitor, the bench's pyserial) later opens failed as busy. A close now ends exclusive use (TIOCNXCL) first. #289; not yet tried with a board.

## 0.4.0

- Offline mode: the console's Offline page (console 2.27.0) talks to a board over Bluetooth with no network. The app offers the bridge feature `bleOffline` and answers `ble.offline.connect`, `ble.offline.status`, `ble.offline.accept` and `ble.offline.disconnect` with the iPhone's `ShellRadio` and CraniumKit's `OfflineLink`; macOS asks for the board's passkey in its own pairing box. The radio is held by one window as for an update (MacRadioHub): an offline link keeps it until it goes, and a window's page leaving lets it go. Needs firmware 1.19.0. A middle number: the bridge gained methods.

## 0.3.0

- The Serial console and Board setup are back. The app gives the pages the board's USB serial port through the bridge (`usb.open`, `usb.write`, `usb.close`, `usb.data`, `usb.closed`), as the Android app does: a sheet to choose the board the first time, then POSIX termios at the page's baud (8N1, no flow control), unplug reported to the page. The sandbox gets the serial entitlement and nothing else new. The hello now says platform `macos` and feature `usb`. docs/mac-app.md.
- The Firmware page's file chooser works again (an open panel). The app keeps the Mac awake during a Bluetooth update or while a serial port is open. Menus as in 0.1.0: Command-1 to Command-9 for the console's sections (a Go menu), Open Board in New Window, Sign Out, Help (Command-?), Settings in the app menu; Show Sidebar is gone. The unused Mac-only code of the old native screens (the live socket, the serial console, AppModel's and CustomerModel's Mac parts) is removed from the iPhone app's sources.

## 0.3.0 (review fixes)

- Board windows share the app's sign-ins, Touch ID lock, bundle store, serial bridge and Bluetooth radio with the first window: Lock Now and Sign Out cover every window, one Touch ID prompt, one bundle updater, a port busy in all windows once open. The menus act on the window in front.
- The serial picker offers SEGGER J-Links only. A reload while the sheet is up opens no port. A port gone at open ends cleanly. Keep-awake is held only while a page asks for it.

## 0.3.0 (second review)

- The Bluetooth radio has one holder: the window that scans, connects or watches keeps it, with its events, until the link ends, it lets go, its page leaves or its window closes. Other windows get a busy error and cannot cancel or disconnect it.
- Closing a window (the main one too) lets go of its serial ports, keep-awake and radio. Serial state is kept per stable window id. The app's own model is made once, so a board window restored first at launch follows it. Settings opens on the window in front.

## 0.2.0

- The app shows the console's own pages and the customer site's from the web bundle the iPhone and desktop apps host, in a web view, so it looks the same as the website. The native SwiftUI screens (Overview, Boards, Firmware and the rest) are removed. The bundle is kept on the Mac and refreshed from the console with every file checked, through the iPhone app's code in CraniumKit; sign-in, Touch ID and the Bluetooth update go through the bridge. View menu: Back, Forward, Reload (Developer Tools in Debug).

## 0.1.0

- First version: a native SwiftUI app for the console (team) and the customer site, sharing CraniumKit and the iPhone app models. Builds and passes its tests; the look waits for review. Board setup over serial and account management stay in the web console for now.

- Scheduled deployments and Weekly report pages, and Your listening on the customer side, as the console and customer site pages in a web view. docs/mac-app.md.
