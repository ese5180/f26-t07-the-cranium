import CraniumKit
import Foundation

/// The bridge's usb.* on the Mac (apps/shared/bridge.json), as the Android app has it (`ShellUsb`): the page
/// uses it as its Web Serial (bridge.js createBridgeSerial) for the Serial console and Board setup. The page
/// runs the flows; this only carries bytes both ways, with no pacing of its own, so the bootloader's
/// half-second window after ENTER_BOOTLOADER is the page's to meet.
///
/// One of these serves the whole app: every window's bridge asks it, each port belongs to the window that
/// opened it (its `owner`, a window's stable id, which gets that port's usb.data and usb.closed), and a port open in one window is
/// busy in the others. Every usb.open asks the person which SEGGER J-Link to use (`choose`, a sheet on the
/// window that asked), as Chrome's chooser does on the website, Board setup's second open (the log port)
/// included; the next free port of that device opens, the console's (the last) first. A port the window
/// holds is no sign of which board a new flow means (the Serial console and Board setup live in one page),
/// so with two DKs plugged in Board setup never reaches a board without the person choosing it, and a window
/// holding a port of one board is refused another (#332).
@MainActor
final class MacSerial {
    typealias Emit = (String, [String: JSONValue]) -> Void

    /// A port a window opened: the window and the port's number on that window's board, as the page knows it.
    private struct Key: Hashable {
        let owner: String
        let port: Int
    }

    private enum Event {
        case data(key: Key, token: UUID, bytes: Data)
        case ended(key: Key, token: UUID, reason: SerialLine.Ending)
    }

    private struct Open {
        let line: SerialLine
        let token: UUID
        let emit: Emit
        /// The J-Link it is a port of (SerialBoard.key) and the port's path, busy in every window while open.
        let board: String
        let path: String
    }

    private let lister: SerialPortLister
    /// The question: which of these boards, for the window (`owner`) that asked.
    private let choose: ([SerialBoard], String) async -> SerialBoard?
    private var open: [Key: Open] = [:]
    private var asking = false
    /// Goes up when a window's page is left; an open that began before is not finished.
    private var generations: [String: Int] = [:]
    private let feed: AsyncStream<Event>.Continuation

    init(lister: SerialPortLister = IOKitSerialLister(), chooseFor choose: @escaping ([SerialBoard], String) async -> SerialBoard?) {
        self.lister = lister
        self.choose = choose
        var continuation: AsyncStream<Event>.Continuation!
        let events = AsyncStream<Event> { continuation = $0 }
        feed = continuation
        // One reader, so what the board sent reaches the page in the order it came.
        Task { @MainActor [weak self] in
            for await event in events {
                guard let self else { return }
                self.handle(event)
            }
        }
    }

    /// The question without the window that asked, for the tests.
    convenience init(lister: SerialPortLister = IOKitSerialLister(), choose: @escaping ([SerialBoard]) async -> SerialBoard?) {
        self.init(lister: lister, chooseFor: { boards, _ in await choose(boards) })
    }

    deinit {
        feed.finish()
    }

    // MARK: usb.*

    /// The next free port of the device the person chooses, for `owner`; `{port, ports}`.
    func open(baudRate: Int, owner: String, emit: @escaping Emit) async throws -> [String: JSONValue] {
        let who = owner
        // The sheet is waiting for the person; a second request meanwhile would stack another.
        if asking { throw BridgeError(.busy, "The board's USB port is being chosen already.") }
        asking = true
        defer { asking = false }
        let generation = generations[who, default: 0]
        let boards = SerialBoard.group(lister.list())
        if boards.isEmpty {
            throw BridgeError.failed("No SEGGER J-Link found on the USB cable. Connect the DK's J-Link USB port to the Mac, switch the DK on, and try again.")
        }
        // Every usb.open asks (#332): a port the window holds is no sign that a new flow means the same board.
        let picked = await choose(boards, who)
        // The page was reloaded or closed while the sheet was up: nothing opens for it.
        guard generations[who, default: 0] == generation else {
            throw BridgeError(.cancelled, "The page was left before a board was chosen.")
        }
        guard let picked else {
            throw BridgeError(.cancelled, "No board was chosen. Choose the board's USB port when the app asks.")
        }
        // A window holds one board at a time: while it has a port of one open, another is refused.
        if open.contains(where: { $0.key.owner == who && $0.value.board != picked.key }) {
            throw BridgeError(.busy, "This page has another board's port open already. Close it first, then connect this board.")
        }
        let board = picked
        // The console (VCOM1, the last) first, then the other one; a port open in any window is busy.
        let busy = Set(open.values.map(\.path))
        guard let index = stride(from: board.ports.count - 1, through: 0, by: -1).first(where: {
            !busy.contains(board.ports[$0].path) && open[Key(owner: who, port: $0)] == nil
        }) else {
            throw BridgeError(.busy, "Every port of the board is open already, in this app or another window.")
        }
        let key = Key(owner: who, port: index)
        let token = UUID()
        let feed = feed
        let line: SerialLine
        do {
            line = try SerialLine(path: board.ports[index].path, baudRate: baudRate,
                                  onData: { feed.yield(.data(key: key, token: token, bytes: $0)) },
                                  onEnd: { feed.yield(.ended(key: key, token: token, reason: $0)) })
        } catch {
            throw BridgeError.failed("The port could not be opened. Another app may have it: close that app, unplug the board and plug it in again.")
        }
        open[key] = Open(line: line, token: token, emit: emit, board: board.key, path: board.ports[index].path)
        return ["port": .int(index), "ports": .int(board.ports.count)]
    }

    /// The bytes (base64) to a port `owner` opened, once they are written.
    func write(port: Int, base64: String, owner: String) async throws {
        guard let line = open[Key(owner: owner, port: port)] else { throw BridgeError.failed("That port is not open.") }
        guard let bytes = Data(base64Encoded: base64) else { throw BridgeError.badRequest("data: not base64") }
        do {
            try await line.line.write(bytes)
        } catch {
            throw BridgeError.failed("The write to the board did not go.")
        }
    }

    /// Closes a port `owner` opened; nothing if it is not open. usb.closed is not sent for this.
    func close(port: Int, owner: String) {
        let key = Key(owner: owner, port: port)
        guard let entry = open.removeValue(forKey: key) else { return }
        entry.line.close()
    }

    /// The owner's page went away: its ports are closed, and an open still waiting for the person is dropped.
    /// A page that Back brings out of WebKit's back-forward cache still holds its old port objects, with numbers a
    /// later open of this window reuses (no usb.closed reaches a page that is gone): app.js reloads such a page on
    /// `pageshow` (persisted), so they never write to a port opened since (#332).
    func closeAll(owner: String) {
        let who = owner
        generations[who, default: 0] += 1
        for (key, entry) in open where key.owner == who {
            entry.line.close()
            open.removeValue(forKey: key)
        }
    }

    /// The numbers of the ports open, in every window.
    var openPorts: [Int] { open.keys.map(\.port).sorted() }

    /// Whether `owner`'s page has a port open: Reload in the main window keeps the current pages while a board's
    /// window has one.
    func holds(owner: String) -> Bool { open.keys.contains { $0.owner == owner } }

    private func handle(_ event: Event) {
        switch event {
        case .data(let key, let token, let bytes):
            guard let entry = open[key], entry.token == token, !bytes.isEmpty else { return }
            entry.emit("usb.data", ["port": .int(key.port), "data": .string(bytes.base64EncodedString())])
        case .ended(let key, let token, let reason):
            guard let entry = open[key], entry.token == token else { return }
            open.removeValue(forKey: key)
            entry.line.close()
            entry.emit("usb.closed", ["port": .int(key.port), "reason": .string(reason.rawValue)])
        }
    }
}
