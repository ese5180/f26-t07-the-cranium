import Foundation

/// The identity characteristic is exactly the board's 16-byte lowercase hexadecimal SoC id.
enum OfflineBoardIdentity {
    static func parse(_ value: Data) -> String? {
        guard let id = String(data: value, encoding: .utf8),
              id.utf8.count == 16,
              id.utf8.allSatisfy({ ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }) else {
            return nil
        }
        return id
    }
}
