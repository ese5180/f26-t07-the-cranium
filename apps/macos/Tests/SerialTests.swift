import CraniumKit
import Darwin
import XCTest

/// The serial layer against a pseudo-terminal pair, never a real device: the slave side is the "port" the app
/// opens, the master side is the board.
final class SerialPortsTests: XCTestCase {
    private func properties(_ path: String, vendor: Int? = 0x1366, product: String? = "J-Link", serial: String? = "000683123456") -> [String: Any] {
        var found: [String: Any] = ["IOCalloutDevice": path]
        if let vendor { found["idVendor"] = vendor }
        found["idProduct"] = 0x1055
        if let product { found["USB Product Name"] = product }
        if let serial { found["USB Serial Number"] = serial }
        found["locationID"] = 0x1410_0000
        return found
    }

    func testAPortIsReadFromItsRegistryProperties() throws {
        let port = try XCTUnwrap(SerialPortInfo(properties: properties("/dev/cu.usbmodem0006831234561")))
        XCTAssertEqual(port.path, "/dev/cu.usbmodem0006831234561")
        XCTAssertEqual(port.vendorID, 0x1366)
        XCTAssertEqual(port.product, "J-Link")
        XCTAssertEqual(port.serialNumber, "000683123456")
    }

    func testOnlyCalloutPortsCount() {
        XCTAssertNil(SerialPortInfo(properties: properties("/dev/tty.usbmodem1")))
        XCTAssertNil(SerialPortInfo(properties: ["idVendor": 1]))
        XCTAssertNil(SerialPortInfo(properties: ["IOCalloutDevice": 5]))
    }

    func testTextIsTrimmedAndBounded() throws {
        let port = try XCTUnwrap(SerialPortInfo(properties: properties("/dev/cu.x", product: "  J-Link \n", serial: String(repeating: "9", count: 200))))
        XCTAssertEqual(port.product, "J-Link")
        XCTAssertEqual(port.serialNumber?.count, 80)
        XCTAssertNil(SerialPortInfo(properties: properties("/dev/cu.x", product: "   "))?.product)
    }

    func testPortsOfOneDeviceAreOneBoardWithTheConsoleLast() {
        let ports = [
            SerialPortInfo(path: "/dev/cu.usbmodem0006831234563", vendorID: 0x1366, productID: 0x1055, product: "J-Link", serialNumber: "000683123456"),
            SerialPortInfo(path: "/dev/cu.usbmodem0006831234561", vendorID: 0x1366, productID: 0x1055, product: "J-Link", serialNumber: "000683123456"),
        ]
        let boards = SerialBoard.group(ports)
        XCTAssertEqual(boards.count, 1)
        XCTAssertEqual(boards[0].title, "J-Link (000683123456)")
        XCTAssertEqual(boards[0].ports.map(\.path), ["/dev/cu.usbmodem0006831234561", "/dev/cu.usbmodem0006831234563"])
    }

    func testOnlySeggerJLinksAreOffered() {
        let ports = [
            SerialPortInfo(path: "/dev/cu.usbserial-1", vendorID: 0x0403, productID: 0x6001, product: "FT232R", serialNumber: "A1"),
            SerialPortInfo(path: "/dev/cu.Bluetooth-Incoming-Port", vendorID: nil),
            SerialPortInfo(path: "/dev/cu.usbmodem1", vendorID: 0x1366, productID: 0x1055, product: "J-Link", serialNumber: "S1"),
            SerialPortInfo(path: "/dev/cu.usbmodem9", vendorID: 0x2341, productID: 0x0043, product: "Uno", serialNumber: "U9"),
        ]
        XCTAssertEqual(SerialBoard.group(ports).map(\.title), ["J-Link (S1)"])
        XCTAssertTrue(SerialBoard.group(Array(ports.prefix(2))).isEmpty)
    }

    func testTwoBoardsWithoutSerialNumbersStayApartByWhereTheyArePlugged() {
        let first = SerialPortInfo(path: "/dev/cu.a", vendorID: 0x1366, productID: 1, product: "J-Link", locationID: 0x100)
        let second = SerialPortInfo(path: "/dev/cu.b", vendorID: 0x1366, productID: 1, product: "J-Link", locationID: 0x200)
        XCTAssertEqual(SerialBoard.group([first, second]).count, 2)
    }

    /// Two J-Links with one name (no serial number, or the same one, as an older J-Link set to SEGGER's USB-address
    /// identification has) are two lines of the sheet, each its own board's. NSPopUpButton's addItem(withTitle:)
    /// drops a title it has already, and every line after it would then give the board after the one it names (#332).
    func testEveryBoardHasATitleOfItsOwn() {
        let ports = [
            SerialPortInfo(path: "/dev/cu.usbmodem1001", vendorID: 0x1366, productID: 0x1051, product: "J-Link", locationID: 0x100),
            SerialPortInfo(path: "/dev/cu.usbmodem2001", vendorID: 0x1366, productID: 0x1051, product: "J-Link", locationID: 0x200),
            SerialPortInfo(path: "/dev/cu.usbmodem1234561", vendorID: 0x1366, productID: 0x0101, product: "J-Link", serialNumber: "000000123456"),
            SerialPortInfo(path: "/dev/cu.usbmodem1234563", vendorID: 0x1366, productID: 0x0102, product: "J-Link", serialNumber: "000000123456"),
            SerialPortInfo(path: "/dev/cu.usbmodem0010509999991", vendorID: 0x1366, productID: 0x1051, product: "J-Link", serialNumber: "001050999999"),
        ]
        let titles = SerialBoard.group(ports).map(\.title)
        XCTAssertEqual(titles.count, 5)
        XCTAssertEqual(Set(titles).count, titles.count, "two lines of the sheet would be one: \(titles)")
        XCTAssertTrue(titles.contains("J-Link (001050999999)"), "a board with a name of its own keeps it")
    }

    /// Two J-Links that report one identity (an older J-Link set to SEGGER's USB-address identification reports
    /// serial 123456 and product 0x0101 at USB address 0, whatever the J-Link) are still two boards: they are told
    /// apart by where they are plugged in, so no line of the sheet opens a port of the other J-Link (#332).
    func testTwoJLinksOfOneIdentityAreTwoBoards() {
        let ports = [
            SerialPortInfo(path: "/dev/cu.usbmodem0000001234561", vendorID: 0x1366, productID: 0x0101, product: "J-Link", serialNumber: "000000123456", locationID: 0x1410_0000),
            SerialPortInfo(path: "/dev/cu.usbmodem0000001234563", vendorID: 0x1366, productID: 0x0101, product: "J-Link", serialNumber: "000000123456", locationID: 0x1410_0000),
            SerialPortInfo(path: "/dev/cu.usbmodem142101", vendorID: 0x1366, productID: 0x0101, product: "J-Link", serialNumber: "000000123456", locationID: 0x1420_0000),
            SerialPortInfo(path: "/dev/cu.usbmodem142103", vendorID: 0x1366, productID: 0x0101, product: "J-Link", serialNumber: "000000123456", locationID: 0x1420_0000),
        ]
        let boards = SerialBoard.group(ports)
        XCTAssertEqual(boards.count, 2, "one line of the sheet would open either J-Link: \(boards.map(\.title))")
        XCTAssertEqual(Set(boards.map(\.title)).count, boards.count)
        for board in boards { XCTAssertEqual(Set(board.ports.map(\.locationID)).count, 1, "a board's ports are one J-Link's") }
    }

    func testAtMostEightPortsOfABoardAreKept() {
        let ports = (0..<12).map { SerialPortInfo(path: String(format: "/dev/cu.m%02d", $0), vendorID: 0x1366, productID: 1, serialNumber: "S") }
        XCTAssertEqual(SerialBoard.group(ports)[0].ports.count, 8)
    }

    func testTheRealRegistryAnswersWithoutOpeningAnything() {
        // Whatever is plugged in, listing only reads the registry and every entry is a callout path.
        for port in IOKitSerialLister().list() { XCTAssertTrue(port.path.hasPrefix("/dev/cu.")) }
    }
}

/// A pty pair: `slavePath` is opened by the code under test, `master` is the other end.
private final class Pty {
    let master: Int32
    let slavePath: String
    private(set) var slave: Int32

    init() throws {
        var master: Int32 = 0
        var slave: Int32 = 0
        var name = [CChar](repeating: 0, count: 128)
        guard openpty(&master, &slave, &name, nil, nil) == 0 else { throw NSError(domain: "openpty", code: Int(errno)) }
        self.master = master
        self.slave = slave
        slavePath = String(cString: name)
        // Keep the slave open (so the master does not see a hangup before the port is opened) until closeSlave.
        _ = fcntl(master, F_SETFL, O_NONBLOCK)
    }

    func closeSlave() {
        if slave >= 0 { Darwin.close(slave) }
        slave = -1
    }

    func send(_ bytes: [UInt8]) {
        var offset = 0
        while offset < bytes.count {
            let written = bytes.withUnsafeBytes { Darwin.write(master, $0.baseAddress! + offset, bytes.count - offset) }
            if written > 0 { offset += written } else { usleep(1000) }
        }
    }

    /// What the port wrote, read until `count` bytes or the time is up.
    func receive(count: Int, within seconds: TimeInterval = 5) -> [UInt8] {
        var got: [UInt8] = []
        let end = Date().addingTimeInterval(seconds)
        var buffer = [UInt8](repeating: 0, count: 4096)
        while got.count < count, Date() < end {
            let n = buffer.withUnsafeMutableBytes { Darwin.read(master, $0.baseAddress, 4096) }
            if n > 0 { got += buffer[0..<n] } else { usleep(2000) }
        }
        return got
    }

    func closeMaster() { Darwin.close(master) }
}

final class SerialLineTests: XCTestCase {
    private final class Collector: @unchecked Sendable {
        private let lock = NSLock()
        private var chunks: [Data] = []
        private var endings: [SerialLine.Ending] = []
        func add(_ data: Data) { lock.lock(); chunks.append(data); lock.unlock() }
        func end(_ ending: SerialLine.Ending) { lock.lock(); endings.append(ending); lock.unlock() }
        var all: [Data] { lock.lock(); defer { lock.unlock() }; return chunks }
        var bytes: [UInt8] { all.flatMap { [UInt8]($0) } }
        var ended: [SerialLine.Ending] { lock.lock(); defer { lock.unlock() }; return endings }
    }

    private func wait(_ what: String, _ condition: () -> Bool) {
        let end = Date().addingTimeInterval(5)
        while !condition(), Date() < end { usleep(5000) }
        XCTAssertTrue(condition(), what)
    }

    private func open(_ pty: Pty, _ collector: Collector, baud: Int = 115_200) throws -> SerialLine {
        try SerialLine(path: pty.slavePath, baudRate: baud, onData: collector.add, onEnd: collector.end)
    }

    func testWhatTheBoardSendsArrivesInOrder() throws {
        let pty = try Pty()
        let collector = Collector()
        let line = try open(pty, collector)
        defer { line.close(); pty.closeMaster(); pty.closeSlave() }
        pty.send(Array("uart:~$ ".utf8))
        pty.send(Array("help\r\n".utf8))
        wait("the bytes arrive") { collector.bytes.count == 14 }
        XCTAssertEqual(String(decoding: collector.bytes, as: UTF8.self), "uart:~$ help\r\n")
    }

    func testBytesAreRawNotTranslated() throws {
        let pty = try Pty()
        let collector = Collector()
        let line = try open(pty, collector)
        defer { line.close(); pty.closeMaster(); pty.closeSlave() }
        let all = (0...255).map { UInt8($0) }
        pty.send(all)
        wait("all 256 values arrive") { collector.bytes.count == 256 }
        XCTAssertEqual(collector.bytes, all)
    }

    func testALongStreamComesInChunksOfAtMostTheReadSize() throws {
        let pty = try Pty()
        let collector = Collector()
        let line = try open(pty, collector)
        defer { line.close(); pty.closeMaster(); pty.closeSlave() }
        let big = (0..<20_000).map { UInt8(truncatingIfNeeded: $0 &* 7) }
        DispatchQueue.global().async { pty.send(big) }
        wait("20000 bytes arrive") { collector.bytes.count == big.count }
        XCTAssertEqual(collector.bytes, big)
        XCTAssertTrue(collector.all.allSatisfy { $0.count <= SerialLine.readChunk && !$0.isEmpty })
    }

    func testWritesReachTheBoardWholeAndInOrder() async throws {
        let pty = try Pty()
        let collector = Collector()
        let line = try open(pty, collector)
        defer { line.close(); pty.closeMaster(); pty.closeSlave() }
        let first = (0..<12_288).map { UInt8(truncatingIfNeeded: $0 / 3) }
        let second: [UInt8] = [0, 1, 2, 255, 13, 10]
        let reader = Task.detached { pty.receive(count: first.count + second.count) }
        try await line.write(Data(first))
        try await line.write(Data(second))
        let got = await reader.value
        XCTAssertEqual(got, first + second)
    }

    func testClosingStopsTheReadingAndIsNotAnEnding() throws {
        let pty = try Pty()
        let collector = Collector()
        let line = try open(pty, collector)
        defer { pty.closeMaster(); pty.closeSlave() }
        line.close()
        line.close()
        pty.send(Array("late".utf8))
        usleep(300_000)
        XCTAssertTrue(collector.bytes.isEmpty)
        XCTAssertTrue(collector.ended.isEmpty)
    }

    func testAWriteAfterCloseFails() async throws {
        let pty = try Pty()
        let line = try open(pty, Collector())
        defer { pty.closeMaster(); pty.closeSlave() }
        line.close()
        do {
            try await line.write(Data([1]))
            XCTFail("a closed port took a write")
        } catch {
            // Expected.
        }
    }

    func testTheBoardGoingAwayEndsThePortOnce() throws {
        let pty = try Pty()
        let collector = Collector()
        let line = try open(pty, collector)
        defer { line.close() }
        pty.closeMaster()
        wait("the ending comes") { !collector.ended.isEmpty }
        usleep(700_000)
        XCTAssertEqual(collector.ended.count, 1)
        XCTAssertEqual(collector.ended.first, .unplugged)
        pty.closeSlave()
    }

    func testAPathThatIsNotThereDoesNotOpen() {
        XCTAssertThrowsError(try SerialLine(path: "/dev/cu.cranium-test-none", baudRate: 115_200, onData: { _ in }, onEnd: { _ in })) { error in
            XCTAssertEqual((error as? SerialLine.PortError)?.errno, ENOENT)
        }
    }

    func testTheLineIsRaw8N1WithoutFlowControl() throws {
        let pty = try Pty()
        let line = try open(pty, Collector(), baud: 9_600)
        defer { line.close(); pty.closeMaster(); pty.closeSlave() }
        var attributes = termios()
        XCTAssertEqual(tcgetattr(pty.master, &attributes), 0)
        XCTAssertEqual(attributes.c_cflag & tcflag_t(CSIZE), tcflag_t(CS8))
        XCTAssertEqual(attributes.c_cflag & tcflag_t(PARENB | CSTOPB | CRTSCTS), 0)
        XCTAssertEqual(attributes.c_lflag & tcflag_t(ECHO | ICANON | ISIG), 0)
    }

    // A close (the page's Disconnect) lets go of the port: the descriptor closes and the port opens again.

    private func fileOf(_ fd: Int32) -> stat {
        var info = stat()
        XCTAssertEqual(fstat(fd, &info), 0)
        return info
    }

    private func assertLetGo(_ line: SerialLine, _ was: stat, _ path: String) {
        wait("the descriptor is closed") { !stillOpen(line.fd, as: was) }
        XCTAssertNoThrow(try SerialLine(path: path, baudRate: 115_200, onData: { _ in }, onEnd: { _ in }).close(), "the port opens again")
    }

    func testACloseRightAfterOpenClosesTheDescriptor() throws {
        let pty = try Pty()
        defer { pty.closeMaster(); pty.closeSlave() }
        let line = try open(pty, Collector())
        let was = fileOf(line.fd)
        line.close()
        assertLetGo(line, was, pty.slavePath)
    }

    func testACloseDuringAWriteClosesTheDescriptor() async throws {
        let pty = try Pty()
        defer { pty.closeMaster(); pty.closeSlave() }
        let line = try open(pty, Collector())
        let was = fileOf(line.fd)
        // Nobody reads the other end, so the write waits for room that never comes.
        let writing = Task.detached { try await line.write(Data(count: 256 * 1024)) }
        try await Task.sleep(nanoseconds: 300_000_000)
        line.close()
        do {
            try await writing.value
            XCTFail("a write went through a closed port")
        } catch {
            // Expected.
        }
        assertLetGo(line, was, pty.slavePath)
    }

    func testACloseWhileTheBoardTalksClosesTheDescriptor() throws {
        let pty = try Pty()
        let collector = Collector()
        let line = try open(pty, collector)
        let was = fileOf(line.fd)
        let master = pty.master
        let talking = DispatchGroup()
        DispatchQueue.global().async(group: talking) {
            let chunk = [UInt8](repeating: 0x41, count: 512)
            for _ in 0..<2_000 {
                _ = chunk.withUnsafeBytes { Darwin.write(master, $0.baseAddress, chunk.count) }
                usleep(100)
            }
        }
        defer { talking.wait(); pty.closeMaster(); pty.closeSlave() }
        wait("the board's bytes arrive") { !collector.all.isEmpty }
        line.close()
        assertLetGo(line, was, pty.slavePath)
    }
}

/// Whether `fd` is still the descriptor that was open on the file `was` (its fstat then): a closed one, or
/// its number given to another file since, is not.
private func stillOpen(_ fd: Int32, as was: stat) -> Bool {
    var now = stat()
    guard fstat(fd, &now) == 0 else { return false }
    return now.st_dev == was.st_dev && now.st_ino == was.st_ino
}

/// This process's descriptors open on `path`, but for those in `except`.
private func descriptors(on path: String, except: Set<Int32> = []) -> [Int32] {
    var found: [Int32] = []
    var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
    for fd in 0..<getdtablesize() where !except.contains(fd) {
        if fcntl(fd, F_GETPATH, &buffer) == 0, String(cString: buffer) == path { found.append(fd) }
    }
    return found
}

@MainActor
final class MacSerialTests: XCTestCase {
    private final class Events: @unchecked Sendable {
        private let lock = NSLock()
        private var items: [(String, [String: JSONValue])] = []
        func add(_ name: String, _ data: [String: JSONValue]) { lock.lock(); items.append((name, data)); lock.unlock() }
        var all: [(String, [String: JSONValue])] { lock.lock(); defer { lock.unlock() }; return items }
        func named(_ name: String) -> [[String: JSONValue]] { all.filter { $0.0 == name }.map(\.1) }
    }

    private let owner = "window-1"
    private let events = Events()

    private func open(_ serial: MacSerial, _ baud: Int = 115_200, as who: String? = nil) async throws -> [String: JSONValue] {
        try await serial.open(baudRate: baud, owner: who ?? owner, emit: events.add)
    }

    private struct FakeLister: SerialPortLister {
        var ports: [SerialPortInfo]
        func list() -> [SerialPortInfo] { ports }
    }

    private func info(_ path: String, serial: String = "S1") -> SerialPortInfo {
        SerialPortInfo(path: path, vendorID: 0x1366, productID: 0x1055, product: "J-Link", serialNumber: serial)
    }

    private func wait(_ what: String, _ condition: () -> Bool) async {
        let end = Date().addingTimeInterval(5)
        while !condition(), Date() < end { try? await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertTrue(condition(), what)
    }

    func testEveryOpenAsksAndTheConsolePortOpensFirst() async throws {
        let first = try Pty(), second = try Pty()
        defer { [first, second].forEach { $0.closeMaster(); $0.closeSlave() } }
        // Sorted by path, the second is the last: the console.
        let paths = [first.slavePath, second.slavePath].sorted()
        let byPath = [first.slavePath: first, second.slavePath: second]
        var asked = 0
        let serial = MacSerial(lister: FakeLister(ports: paths.map { info($0) }), choose: { boards in
            asked += 1
            return boards.first
        })
        defer { serial.closeAll(owner: owner) }

        let one = try await open(serial, 115_200)
        XCTAssertEqual(one["port"], .int(1))
        XCTAssertEqual(one["ports"], .int(2))
        let two = try await open(serial, 115_200)
        XCTAssertEqual(two["port"], .int(0))
        XCTAssertEqual(asked, 2, "every open asks, the second port's (Board setup's log port) too (#332)")
        do {
            _ = try await open(serial, 115_200)
            XCTFail("a third open of two ports")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .busy)
        }

        let consolePty = try XCTUnwrap(byPath[paths[1]])
        consolePty.send(Array("hello".utf8))
        await wait("usb.data arrives") { !events.named("usb.data").isEmpty }
        let data = try XCTUnwrap(events.named("usb.data").first)
        XCTAssertEqual(data["port"], .int(1))
        XCTAssertEqual(data["data"], .string(Data("hello".utf8).base64EncodedString()))
    }

    /// Two DKs on one Mac (#332): Board setup of board A, then of board B. Up to 0.4.1 the second open reused
    /// the J-Link chosen first without asking, so B's Board setup (golden seal included) reached board A.
    func testWithTwoBoardsAnOpenAfterTheLastPortClosedAsksAgain() async throws {
        let a = try Pty(), b = try Pty()
        defer { [a, b].forEach { $0.closeMaster(); $0.closeSlave() } }
        var asked = 0
        var pick = "A1"
        let serial = MacSerial(lister: FakeLister(ports: [info(a.slavePath, serial: "A1"), info(b.slavePath, serial: "B2")]),
                               choose: { boards in
                                   asked += 1
                                   return boards.first { $0.title.contains(pick) }
                               })
        defer { serial.closeAll(owner: owner) }
        let first = try await open(serial)
        try await serial.write(port: try XCTUnwrap(first["port"]?.integerValue), base64: Data("A".utf8).base64EncodedString(), owner: owner)
        XCTAssertEqual(a.receive(count: 1), Array("A".utf8))
        serial.close(port: try XCTUnwrap(first["port"]?.integerValue), owner: owner)

        pick = "B2"
        let second = try await open(serial)
        XCTAssertEqual(asked, 2, "the second usb.open asks which J-Link")
        try await serial.write(port: try XCTUnwrap(second["port"]?.integerValue), base64: Data("B".utf8).base64EncodedString(), owner: owner)
        XCTAssertEqual(b.receive(count: 1), Array("B".utf8), "board B gets what B's page writes")
        XCTAssertEqual(a.receive(count: 1, within: 0.3), [], "board A gets nothing")
    }

    /// Another window holding a port of a board does not make the second window's open skip the question.
    func testAnotherWindowIsAskedWhileTheFirstHoldsItsBoard() async throws {
        let a = try Pty(), b = try Pty()
        defer { [a, b].forEach { $0.closeMaster(); $0.closeSlave() } }
        var asked = 0
        var pick = "A1"
        let serial = MacSerial(lister: FakeLister(ports: [info(a.slavePath, serial: "A1"), info(b.slavePath, serial: "B2")]),
                               choose: { boards in
                                   asked += 1
                                   return boards.first { $0.title.contains(pick) }
                               })
        let other = "window-2"
        defer { serial.closeAll(owner: owner); serial.closeAll(owner: other) }
        _ = try await open(serial)
        XCTAssertEqual(asked, 1)

        pick = "B2"
        let theirs = try await open(serial, as: other)
        XCTAssertEqual(asked, 2, "the other window is asked, not handed the first window's board")
        try await serial.write(port: try XCTUnwrap(theirs["port"]?.integerValue), base64: Data("B".utf8).base64EncodedString(), owner: other)
        XCTAssertEqual(b.receive(count: 1), Array("B".utf8))
        XCTAssertEqual(a.receive(count: 1, within: 0.3), [])
        // Both windows' ports are port 0 of their own board, and each window writes to its own.
        try await serial.write(port: 0, base64: Data("A".utf8).base64EncodedString(), owner: owner)
        XCTAssertEqual(a.receive(count: 1), Array("A".utf8))
        XCTAssertEqual(serial.openPorts, [0, 0])
    }

    /// After an unplug or a reload, the next open asks too.
    func testAnOpenAfterAnUnplugOrAReloadAsksToo() async throws {
        let a = try Pty(), b = try Pty()
        defer { b.closeMaster(); b.closeSlave(); a.closeSlave() }
        var asked = 0
        let serial = MacSerial(lister: FakeLister(ports: [info(a.slavePath, serial: "A1"), info(b.slavePath, serial: "B2")]),
                               choose: { boards in
                                   asked += 1
                                   return boards.first { $0.title.contains(asked == 2 ? "A1" : "B2") }
                               })
        defer { serial.closeAll(owner: owner) }
        _ = try await open(serial)
        serial.closeAll(owner: owner)
        _ = try await open(serial)
        XCTAssertEqual(asked, 2, "a reloaded page is asked again")
        a.closeMaster()
        await wait("usb.closed arrives") { !events.named("usb.closed").isEmpty }
        XCTAssertEqual(serial.openPorts, [])
        _ = try await open(serial)
        XCTAssertEqual(asked, 3, "after the board went away the next open asks again")
    }

    /// Two DKs, one window: the Serial console holds board A's console port, then Board setup's Connect, meant for
    /// board B, is asked which board. Picking B while the page holds a port of A is refused, so nothing reaches
    /// either board; picking A gives A's other port, the log port Board setup's seal watches. Up to the first
    /// fix of #332 this open was not asked and got A's other port, and Board setup's STATUS reached board A.
    func testASecondFlowInTheSameWindowIsAskedWhichBoard() async throws {
        let a0 = try Pty(), a1 = try Pty(), b0 = try Pty(), b1 = try Pty()
        defer { [a0, a1, b0, b1].forEach { $0.closeMaster(); $0.closeSlave() } }
        let aPaths = [a0.slavePath, a1.slavePath].sorted()
        let aBy = [a0.slavePath: a0, a1.slavePath: a1]
        var asked = 0
        var pick = "A1"
        let serial = MacSerial(lister: FakeLister(ports: aPaths.map { info($0, serial: "A1") } + [b0, b1].map { info($0.slavePath, serial: "B2") }),
                               choose: { boards in
                                   asked += 1
                                   return boards.first { $0.title.contains(pick) }
                               })
        defer { serial.closeAll(owner: owner) }
        _ = try await open(serial) // the Serial console, on board A
        pick = "B2"
        do {
            _ = try await open(serial) // Board setup's Connect, meant for board B
            XCTFail("board B opened while the page holds a port of board A")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .busy)
        }
        XCTAssertEqual(asked, 2, "Board setup's Connect is asked which board")
        XCTAssertEqual(serial.openPorts, [1], "nothing more opened")
        // Board setup's seal on the same board: the person picks A again and gets its other port.
        pick = "A1"
        let log = try await open(serial)
        XCTAssertEqual(asked, 3)
        XCTAssertEqual(log["port"], .int(0))
        try await serial.write(port: 0, base64: Data("S".utf8).base64EncodedString(), owner: owner)
        XCTAssertEqual(try XCTUnwrap(aBy[aPaths[0]]).receive(count: 1), Array("S".utf8))
        XCTAssertEqual(b0.receive(count: 1, within: 0.3) + b1.receive(count: 1, within: 0.3), [], "board B gets nothing")
    }

    /// Two windows: window 2 holds A's console port, window 1 watches A's log port. Window 2 lets A go; window 1's
    /// Board setup, meant for board B, is asked, and picking B while it holds A's log port is refused, so A's
    /// console port gets nothing. Up to the first fix of #332 it got A's console port without a question.
    func testBoardSetupInAWindowWatchingALogPortIsAsked() async throws {
        let a0 = try Pty(), a1 = try Pty(), b0 = try Pty(), b1 = try Pty()
        defer { [a0, a1, b0, b1].forEach { $0.closeMaster(); $0.closeSlave() } }
        let aPaths = [a0.slavePath, a1.slavePath].sorted()
        let aBy = [a0.slavePath: a0, a1.slavePath: a1]
        var asked = 0
        var pick = "A1"
        let serial = MacSerial(lister: FakeLister(ports: aPaths.map { info($0, serial: "A1") } + [b0, b1].map { info($0.slavePath, serial: "B2") }),
                               choose: { boards in
                                   asked += 1
                                   return boards.first { $0.title.contains(pick) }
                               })
        let other = "window-2"
        defer { serial.closeAll(owner: owner); serial.closeAll(owner: other) }
        let theirs = try await open(serial, as: other) // window 2: Board setup of A, A's console port
        _ = try await open(serial) // window 1: the Serial console on A, which gets A's log port
        serial.close(port: try XCTUnwrap(theirs["port"]?.integerValue), owner: other) // window 2 is done with A
        pick = "B2"
        do {
            _ = try await open(serial) // window 1: Board setup's Connect, meant for board B
            XCTFail("board B opened while the window holds a port of board A")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .busy)
        }
        XCTAssertEqual(asked, 3, "window 1's Board setup is asked which board")
        XCTAssertEqual(try XCTUnwrap(aBy[aPaths[1]]).receive(count: 1, within: 0.3), [], "nothing reached board A's console port")
    }

    /// The question names the window that asked, so the sheet goes on that window and not on the one in front.
    func testTheQuestionNamesTheWindowThatAsked() async throws {
        let pty = try Pty()
        defer { pty.closeMaster(); pty.closeSlave() }
        var askedBy: [String] = []
        let serial = MacSerial(lister: FakeLister(ports: [info(pty.slavePath)]), chooseFor: { boards, who in
            askedBy.append(who)
            return boards.first
        })
        let other = "window-2"
        defer { serial.closeAll(owner: other) }
        _ = try await open(serial, as: other)
        XCTAssertEqual(askedBy, [other])
    }

    /// Two DKs, two windows: window 2's Serial console holds board A, window 1's Board setup connects to board B and
    /// then chooses the port for the seal watch. Picking A there (A is the other board, held by another window) is
    /// refused, and picking B gives B's log port: the seal watch never lands on A, and each window writes to its own.
    func testTheSealWatchCannotLandOnTheBoardAnotherWindowHolds() async throws {
        let a0 = try Pty(), a1 = try Pty(), b0 = try Pty(), b1 = try Pty()
        defer { [a0, a1, b0, b1].forEach { $0.closeMaster(); $0.closeSlave() } }
        let aPaths = [a0.slavePath, a1.slavePath].sorted(), bPaths = [b0.slavePath, b1.slavePath].sorted()
        let by = [a0.slavePath: a0, a1.slavePath: a1, b0.slavePath: b0, b1.slavePath: b1]
        var asked = 0
        var pick = "A1"
        let serial = MacSerial(lister: FakeLister(ports: aPaths.map { info($0, serial: "A1") } + bPaths.map { info($0, serial: "B2") }),
                               choose: { boards in
                                   asked += 1
                                   return boards.first { $0.title.contains(pick) }
                               })
        let other = "window-2"
        defer { serial.closeAll(owner: owner); serial.closeAll(owner: other) }
        let console = try await open(serial, as: other) // window 2: the Serial console on A
        XCTAssertEqual(console["port"], .int(1))
        pick = "B2"
        let setup = try await open(serial) // window 1: Board setup's Connect on B
        XCTAssertEqual(setup["port"], .int(1))
        pick = "A1"
        do {
            _ = try await open(serial) // window 1: the seal watch, A picked by mistake
            XCTFail("window 1 holds B, and A's log port opened for its seal watch")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .busy)
        }
        pick = "B2"
        let log = try await open(serial)
        XCTAssertEqual(log["port"], .int(0))
        XCTAssertEqual(asked, 4)
        try await serial.write(port: 0, base64: Data("S".utf8).base64EncodedString(), owner: owner)
        try await serial.write(port: 1, base64: Data("C".utf8).base64EncodedString(), owner: owner)
        try await serial.write(port: 1, base64: Data("X".utf8).base64EncodedString(), owner: other)
        XCTAssertEqual(try XCTUnwrap(by[bPaths[0]]).receive(count: 1), Array("S".utf8), "B's log port")
        XCTAssertEqual(try XCTUnwrap(by[bPaths[1]]).receive(count: 1), Array("C".utf8), "B's console port")
        XCTAssertEqual(try XCTUnwrap(by[aPaths[1]]).receive(count: 1), Array("X".utf8), "window 2's own port of A")
        XCTAssertEqual(try XCTUnwrap(by[aPaths[0]]).receive(count: 1, within: 0.3), [], "A's log port gets nothing")
    }

    func testWritesGoToThePortAndBadOnesAreRefused() async throws {
        let pty = try Pty()
        defer { pty.closeMaster(); pty.closeSlave() }
        let serial = MacSerial(lister: FakeLister(ports: [info(pty.slavePath)]), choose: { $0.first })
        defer { serial.closeAll(owner: owner) }
        _ = try await open(serial, 115_200)
        try await serial.write(port: 0, base64: Data("ping\n".utf8).base64EncodedString(), owner: owner)
        XCTAssertEqual(pty.receive(count: 5), Array("ping\n".utf8))
        do {
            try await serial.write(port: 0, base64: "***", owner: owner)
            XCTFail("not base64")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .badRequest)
        }
        do {
            try await serial.write(port: 3, base64: "AA==", owner: owner)
            XCTFail("not open")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .failed)
        }
    }

    func testCloseFreesThePortAndSendsNothing() async throws {
        let pty = try Pty()
        defer { pty.closeMaster(); pty.closeSlave() }
        let serial = MacSerial(lister: FakeLister(ports: [info(pty.slavePath)]), choose: { $0.first })
        defer { serial.closeAll(owner: owner) }
        _ = try await open(serial, 115_200)
        serial.close(port: 0, owner: owner)
        serial.close(port: 0, owner: owner)
        XCTAssertEqual(serial.openPorts, [])
        let again = try await open(serial, 9_600)
        XCTAssertEqual(again["port"], .int(0))
        XCTAssertTrue(events.named("usb.closed").isEmpty)
    }

    func testUnpluggingTellsThePageAndFreesThePort() async throws {
        let pty = try Pty()
        let serial = MacSerial(lister: FakeLister(ports: [info(pty.slavePath)]), choose: { $0.first })
        defer { serial.closeAll(owner: owner); pty.closeSlave() }
        _ = try await open(serial, 115_200)
        pty.closeMaster()
        await wait("usb.closed arrives") { !events.named("usb.closed").isEmpty }
        let closed = try XCTUnwrap(events.named("usb.closed").first)
        XCTAssertEqual(closed["port"], .int(0))
        XCTAssertEqual(closed["reason"], .string("unplugged"))
        XCTAssertEqual(serial.openPorts, [])
        XCTAssertEqual(events.named("usb.closed").count, 1)
    }

    func testNoBoardAndNoChoiceAreSaidInWords() async {
        let none = MacSerial(lister: FakeLister(ports: []), choose: { $0.first })
        do {
            _ = try await open(none, 115_200)
            XCTFail("no board")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .failed)
            XCTAssertTrue(error.message.contains("No SEGGER J-Link found"))
        } catch {
            XCTFail("\(error)")
        }
        let refused = MacSerial(lister: FakeLister(ports: [info("/dev/cu.cranium-test-none")]), choose: { _ in nil })
        do {
            _ = try await open(refused, 115_200)
            XCTFail("the person said no")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .cancelled)
        } catch {
            XCTFail("\(error)")
        }
    }

    func testAPortThatWillNotOpenIsFailedNotCrashed() async {
        let serial = MacSerial(lister: FakeLister(ports: [info("/dev/cu.cranium-test-none")]), choose: { $0.first })
        do {
            _ = try await open(serial, 115_200)
            XCTFail("no such port")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .failed)
        } catch {
            XCTFail("\(error)")
        }
    }

    func testAPortBelongsToTheWindowThatOpenedItAndIsBusyInTheOthers() async throws {
        let pty = try Pty()
        defer { pty.closeMaster(); pty.closeSlave() }
        let serial = MacSerial(lister: FakeLister(ports: [info(pty.slavePath)]), choose: { $0.first })
        let other = "window-2"
        defer { serial.closeAll(owner: owner); serial.closeAll(owner: other) }
        _ = try await open(serial, 115_200)
        do {
            _ = try await open(serial, 115_200, as: other)
            XCTFail("the only port is open in the first window")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .busy)
        }
        // The other window can neither write to it nor close it.
        do {
            try await serial.write(port: 0, base64: "AA==", owner: other)
            XCTFail("not its port")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .failed)
        }
        serial.close(port: 0, owner: other)
        XCTAssertEqual(serial.openPorts, [0])
        serial.closeAll(owner: other)
        XCTAssertEqual(serial.openPorts, [0])
        // The first window's page is left: its port is free for the other.
        serial.closeAll(owner: owner)
        let taken = try await open(serial, 115_200, as: other)
        XCTAssertEqual(taken["port"], .int(0))
    }

    func testAPageLeftWhileTheSheetIsUpOpensNothing() async throws {
        let pty = try Pty()
        defer { pty.closeMaster(); pty.closeSlave() }
        var release: CheckedContinuation<SerialBoard?, Never>?
        let serial = MacSerial(lister: FakeLister(ports: [info(pty.slavePath)]), choose: { boards in
            await withCheckedContinuation { release = $0 }
        })
        let asked = Task { try await self.open(serial, 115_200) }
        await wait("the sheet is up") { release != nil }
        // The page reloads while the person is still choosing, then the person chooses.
        serial.closeAll(owner: owner)
        release?.resume(returning: SerialBoard.group([info(pty.slavePath)]).first)
        do {
            _ = try await asked.value
            XCTFail("the port opened for a page that was gone")
        } catch let error as BridgeError {
            XCTAssertEqual(error.code, .cancelled)
        }
        XCTAssertEqual(serial.openPorts, [])
    }

    func testDisconnectClosesThePortsDescriptor() async throws {
        let pty = try Pty()
        defer { pty.closeMaster(); pty.closeSlave() }
        let serial = MacSerial(lister: FakeLister(ports: [info(pty.slavePath)]), choose: { $0.first })
        defer { serial.closeAll(owner: owner) }
        _ = try await open(serial, 115_200)
        XCTAssertEqual(descriptors(on: pty.slavePath, except: [pty.slave]).count, 1)
        // A write the board is not taking is under way when Disconnect is pressed.
        let who = owner
        let big = Data(count: 256 * 1024).base64EncodedString()
        let writing = Task { try await serial.write(port: 0, base64: big, owner: who) }
        try await Task.sleep(nanoseconds: 200_000_000)
        // usb.close, as the page's Disconnect sends it.
        serial.close(port: 0, owner: owner)
        await wait("the descriptor is closed") { descriptors(on: pty.slavePath, except: [pty.slave]).isEmpty }
        do {
            try await writing.value
            XCTFail("a write went through a closed port")
        } catch {
            // Expected.
        }
        let again = try await open(serial, 115_200)
        XCTAssertEqual(again["port"], .int(0))
    }

    /// Disconnect while another program also has the port open (pyserial and screen open a port shared): the
    /// kernel keeps a port's exclusive use until the last descriptor on it closes, so up to 0.4.0 the port then
    /// refused every open, the app's own too, until that program let go (issue #289). A pseudo-terminal does
    /// not enforce exclusive use for a user who is not root, so this takes a real serial device: the Mac's own
    /// Bluetooth incoming port, opened and closed with nothing written. Skipped on a Mac without one.
    func testDisconnectEndsExclusiveUseWhileAnotherProgramHasThePort() async throws {
        let path = "/dev/cu.Bluetooth-Incoming-Port"
        let other = Darwin.open(path, O_RDWR | O_NOCTTY | O_NONBLOCK)
        let otherCode = errno
        try XCTSkipIf(other < 0, "the Mac's Bluetooth incoming port could not be opened (errno \(otherCode))")
        defer { Darwin.close(other) }
        let serial = MacSerial(lister: FakeLister(ports: [info(path)]), choose: { $0.first })
        defer { serial.closeAll(owner: owner) }
        _ = try await open(serial, 115_200)
        XCTAssertEqual(descriptors(on: path, except: [other]).count, 1)
        serial.close(port: 0, owner: owner)
        await wait("the app's descriptor is closed") { descriptors(on: path, except: [other]).isEmpty }
        let fresh = Darwin.open(path, O_RDWR | O_NOCTTY | O_NONBLOCK)
        let code = errno
        XCTAssertGreaterThanOrEqual(fresh, 0, "the port refused another program after Disconnect (errno \(code))")
        if fresh >= 0 { Darwin.close(fresh) }
        let again = try await open(serial, 115_200)
        XCTAssertEqual(again["port"], .int(0), "the app opens it again itself")
    }

    /// The sheet's line n is boards[n] even when two lines read the same, and with two or more boards it starts on
    /// a line that is no board, so Return alone chooses none (#332).
    func testEveryLineOfTheSheetIsItsOwnBoardAndNoneIsChosenForThePerson() {
        let one = SerialBoard(key: "a", title: "J-Link", ports: [info("/dev/cu.a1"), info("/dev/cu.a3")])
        let two = SerialBoard(key: "b", title: "J-Link", ports: [info("/dev/cu.b1"), info("/dev/cu.b3")])
        let three = SerialBoard(key: "c", title: "J-Link (001050999999)", ports: [info("/dev/cu.c1")])
        let boards = [one, two, three]
        let popup = MacSerialPicker.popup(for: boards)
        XCTAssertEqual(popup.itemTitles, ["J-Link, 2 ports", "J-Link, 2 ports", "J-Link (001050999999), 1 port", "Choose a board"])
        XCTAssertEqual(popup.indexOfSelectedItem, 3)
        XCTAssertNil(MacSerialPicker.board(at: popup.indexOfSelectedItem, of: boards), "Return on the first line chooses none")
        for (line, board) in boards.enumerated() {
            popup.selectItem(at: line)
            XCTAssertEqual(MacSerialPicker.board(at: popup.indexOfSelectedItem, of: boards)?.key, board.key)
        }
        // One board is chosen as it is: there is nothing else to pick.
        let alone = MacSerialPicker.popup(for: [three])
        XCTAssertEqual(alone.itemTitles, ["J-Link (001050999999), 1 port"])
        XCTAssertEqual(MacSerialPicker.board(at: alone.indexOfSelectedItem, of: [three])?.key, "c")
    }

    /// What Reload in the main window asks before it loads every window again: whether a window has a port open.
    func testAWindowHoldsItsPortUntilItsPageIsLeft() async throws {
        let pty = try Pty()
        defer { pty.closeMaster(); pty.closeSlave() }
        let serial = MacSerial(lister: FakeLister(ports: [info(pty.slavePath)]), choose: { $0.first })
        XCTAssertFalse(serial.holds(owner: owner))
        _ = try await open(serial)
        XCTAssertTrue(serial.holds(owner: owner))
        XCTAssertFalse(serial.holds(owner: "another window"), "a port is the window's that opened it")
        serial.closeAll(owner: owner)
        XCTAssertFalse(serial.holds(owner: owner))
    }
}

final class MacRoutesTests: XCTestCase {
    func testTheFirstNineSectionsHaveCommandKeys() {
        XCTAssertEqual(MacRoutes.shortcuts.count, 9)
        XCTAssertEqual((0..<9).compactMap(MacRoutes.key(at:)).map(String.init), ["1", "2", "3", "4", "5", "6", "7", "8", "9"])
        XCTAssertNil(MacRoutes.key(at: 9))
        XCTAssertEqual(MacRoutes.shortcuts.map(\.route).prefix(3), ["overview", "devices", "map"])
        XCTAssertTrue(MacRoutes.shortcuts.map(\.route).contains("serial"))
        let all = (MacRoutes.shortcuts + MacRoutes.others).map(\.route)
        XCTAssertEqual(Set(all).count, all.count)
        XCTAssertTrue(all.allSatisfy { $0.range(of: "^[a-z]{1,20}$", options: .regularExpression) != nil })
    }

    func testABoardsPageIsFoundAndNothingElseIs() {
        XCTAssertEqual(MacRoutes.thing(inFragment: "/devices/cranium-0123456789abcdef"), "cranium-0123456789abcdef")
        XCTAssertNil(MacRoutes.thing(inFragment: "/devices"))
        XCTAssertNil(MacRoutes.thing(inFragment: "/serial"))
        XCTAssertNil(MacRoutes.thing(inFragment: "/devices/a b"))
        XCTAssertNil(MacRoutes.thing(inFragment: "/devices/x?y=1"))
        XCTAssertNil(MacRoutes.thing(inFragment: nil))
        XCTAssertEqual(MacRoutes.boardURL("cranium-1")?.absoluteString, "cranium-app://bundle/admin#/devices/cranium-1")
        XCTAssertNil(MacRoutes.boardURL("../x"))
    }
}

final class MacKeepAwakeTests: XCTestCase {
    func testTheAssertionIsTakenOnceAndLetGo() {
        let awake = MacKeepAwake()
        awake.set(false)
        XCTAssertFalse(awake.isHeld)
        awake.set(true)
        awake.set(true)
        XCTAssertTrue(awake.isHeld)
        awake.set(false)
        awake.set(false)
        XCTAssertFalse(awake.isHeld)
    }
}

@MainActor
final class MacRadioHubTests: XCTestCase {
    private final class Inbox: @unchecked Sendable {
        var items: [String] = []
        func add(_ name: String, _ data: [String: JSONValue]) { items.append(name) }
    }

    private func make() -> (MacRadioHub, Inbox, Inbox) {
        let hub = MacRadioHub()
        let one = Inbox(), two = Inbox()
        hub.register("one", emit: one.add)
        hub.register("two", emit: two.add)
        return (hub, one, two)
    }

    func testTheHolderKeepsTheEventsAndTheOtherGetsNone() throws {
        let (hub, one, two) = make()
        try hub.claim("one")
        hub.deliver("ble.progress", ["sent": 1, "total": 2])
        hub.deliver("ble.boards", ["boards": []])
        XCTAssertEqual(one.items, ["ble.progress", "ble.boards"])
        XCTAssertTrue(two.items.isEmpty)
        // Another window cannot take it, or use it.
        XCTAssertThrowsError(try hub.claim("two")) { XCTAssertEqual(($0 as? BridgeError)?.code, .busy) }
        hub.deliver("ble.progress", ["sent": 2, "total": 2])
        XCTAssertEqual(one.items.count, 3)
        XCTAssertTrue(two.items.isEmpty)
    }

    func testAnotherWindowCannotCancelOrDisconnectTheHoldersUpload() throws {
        let (hub, _, _) = make()
        try hub.claim("one")
        XCTAssertThrowsError(try hub.require("two")) { XCTAssertEqual(($0 as? BridgeError)?.code, .busy) }
        XCTAssertNoThrow(try hub.require("one"))
        // Nobody else's release counts either.
        XCTAssertFalse(hub.release("two"))
        XCTAssertTrue(hub.owns("one"))
    }

    func testNobodyHoldingMeansAnyWindowMayClaim() throws {
        let (hub, _, _) = make()
        XCTAssertNoThrow(try hub.require("two"))
        try hub.claim("two")
        XCTAssertTrue(hub.owns("two"))
        try hub.claim("two")
    }

    func testLetGoOnPageLeaveOrCloseFreesItForTheOther() throws {
        let (hub, one, two) = make()
        try hub.claim("one")
        XCTAssertTrue(hub.release("one"))
        XCTAssertNoThrow(try hub.claim("two"))
        hub.deliver("ble.progress", [:])
        XCTAssertTrue(one.items.isEmpty)
        XCTAssertEqual(two.items, ["ble.progress"])
        // A closed window holds nothing and hears nothing.
        XCTAssertTrue(hub.release("two"))
        hub.unregister("two")
        try hub.claim("one")
        hub.deliver("ble.boards", [:])
        XCTAssertEqual(one.items, ["ble.boards"])
    }

    func testALinkThatDropsLetsTheRadioGoAndStoppingAScanDoesNotDropALink() throws {
        let (hub, one, _) = make()
        try hub.claim("one")
        hub.deliver("ble.link", ["state": "connected", "name": "x", "error": .null])
        hub.stoppedUsing("one")
        XCTAssertTrue(hub.owns("one"), "a scan stopped while linked keeps the radio")
        hub.deliver("ble.link", ["state": "disconnected", "name": "x", "error": .null])
        XCTAssertEqual(one.items, ["ble.link", "ble.link"])
        XCTAssertNil(hub.owner)
        XCTAssertNoThrow(try hub.claim("two"))
        hub.stoppedUsing("two")
        XCTAssertNil(hub.owner, "a scan alone is let go when stopped")
    }
}
