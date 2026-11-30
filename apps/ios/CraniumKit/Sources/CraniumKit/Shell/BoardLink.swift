import Foundation

/// A board's QR code, as Scan board reads it (bridge.json `camera.scan`; docs/mobile-apps.md "Scan board").
/// The QR is used only to select a board inside this app, never opened as a web link. Its identifier is
/// accepted from a secure board-label URL, then the signed-in API and authenticated BLE identity check access.
public enum BoardLink {
    public enum Refusal: Error, Equatable, Sendable {
        /// Not a link at all, or one too long to be a board's.
        case notALink
        /// An insecure or credential-bearing URL.
        case otherConsole
        /// A URL that does not contain a board label.
        case notABoard

        /// What the page is told, with not_allowed.
        public var message: String {
            switch self {
            case .notALink: return "That code is not a link to a board."
            case .otherConsole: return "That code must use HTTPS and cannot contain sign-in details."
            case .notABoard: return "That code is not a Cranium board label."
            }
        }
    }

    /// The longest link a label holds: the console's origin and the longest thing name, with room to spare.
    public static let maxLength = 2048

    /// The console's origin as a label has it, or nil for one a label never has: https, or plain http on
    /// this computer, with no user and nothing past the origin.
    public static func origin(of console: URL) -> (scheme: String, host: String, port: Int)? {
        guard let parts = URLComponents(url: console, resolvingAgainstBaseURL: false),
              let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased(), !host.isEmpty,
              parts.user == nil, parts.password == nil, ["", "/"].contains(parts.percentEncodedPath),
              parts.query == nil, parts.fragment == nil else { return nil }
        guard scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1"].contains(host)) else { return nil }
        return (scheme, host, parts.port ?? (scheme == "https" ? 443 : 80))
    }

    /// The board's thing name in a scanned label URL, or why the app refuses it.
    public static func thing(in text: String, console: URL) -> Result<String, Refusal> {
        guard text.utf8.count <= maxLength, origin(of: console) != nil,
              let parts = URLComponents(string: text), let scheme = parts.scheme?.lowercased(),
              let host = parts.host?.lowercased(), !host.isEmpty else { return .failure(.notALink) }
        guard (scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1"].contains(host))),
              parts.user == nil, parts.password == nil else {
            return .failure(.otherConsole)
        }
        guard ["", "/"].contains(parts.percentEncodedPath), parts.query == nil,
              let fragment = parts.percentEncodedFragment else { return .failure(.notABoard) }
        let prefix = "/devices/"
        guard fragment.hasPrefix(prefix) else { return .failure(.notABoard) }
        let thing = String(fragment.dropFirst(prefix.count))
        guard isThing(thing) else { return .failure(.notABoard) }
        return .success(thing)
    }

    /// A thing name as AWS IoT takes it: 1 to 128 of A-Z a-z 0-9 _ : -.
    public static func isThing(_ text: String) -> Bool {
        (1...128).contains(text.utf8.count) && text.utf8.allSatisfy { byte in
            (0x41...0x5A).contains(byte) || (0x61...0x7A).contains(byte) || (0x30...0x39).contains(byte)
                || byte == 0x5F || byte == 0x3A || byte == 0x2D
        }
    }
}
