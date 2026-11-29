import AppKit

/// The question the page's requestPort comes down to: which USB device is the board. A sheet on the window
/// whose page asked (or a dialog when it is not on screen), never on another window, with the devices by
/// product name and serial number.
@MainActor
enum MacSerialPicker {
    static func choose(from boards: [SerialBoard], on window: NSWindow?) async -> SerialBoard? {
        guard !boards.isEmpty else { return nil }
        let alert = NSAlert()
        alert.messageText = "Choose the board's USB port"
        alert.informativeText = "The Serial console or Board setup wants to use a board's serial port. Pick the board: the app opens its next free port (the console's first) and talks to nothing else. Board setup asks a second time, for the board's log port: pick the same board."
        alert.addButton(withTitle: "Use This Board")
        alert.addButton(withTitle: "Cancel")
        let popup = popup(for: boards)
        alert.accessoryView = popup
        let response: NSApplication.ModalResponse
        if let window, window.isVisible {
            response = await alert.beginSheetModal(for: window)
        } else {
            response = alert.runModal()
        }
        guard response == .alertFirstButtonReturn else { return nil }
        return board(at: popup.indexOfSelectedItem, of: boards)
    }

    /// The sheet's popup: line n is boards[n], and with two or more boards one more line, the one it starts on.
    static func popup(for boards: [SerialBoard]) -> NSPopUpButton {
        let popup = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 360, height: 26), pullsDown: false)
        // Straight into the menu: addItem(withTitle:) drops a title the popup has already, and line n would then no
        // longer be boards[n] (#332). SerialBoard.group gives every board a title of its own as well.
        for board in boards {
            let ports = board.ports.count == 1 ? "1 port" : "\(board.ports.count) ports"
            popup.menu?.addItem(NSMenuItem(title: "\(board.title), \(ports)", action: nil, keyEquivalent: ""))
        }
        // With two or more boards none is chosen for the person, as in Chrome's chooser: the popup starts on a line
        // that is no board, so Return alone chooses none rather than the first board listed.
        if boards.count > 1 {
            popup.menu?.addItem(NSMenuItem(title: "Choose a board", action: nil, keyEquivalent: ""))
            popup.selectItem(at: boards.count)
        }
        return popup
    }

    /// The board on the popup's line `index`; nil on the "Choose a board" line or none.
    static func board(at index: Int, of boards: [SerialBoard]) -> SerialBoard? {
        boards.indices.contains(index) ? boards[index] : nil
    }
}
