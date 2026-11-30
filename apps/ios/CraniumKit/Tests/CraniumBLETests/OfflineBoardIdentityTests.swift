import Foundation
import Testing
@testable import CraniumBLE

@Suite struct OfflineBoardIdentityTests {
    @Test func parsesTheBoardSocId() {
        #expect(OfflineBoardIdentity.parse(Data("fe5b26c0c5b1dcd7".utf8)) == "fe5b26c0c5b1dcd7")
    }

    @Test func refusesMalformedIdentityValues() {
        for value in ["", "fe5b26c0c5b1dcd", "fe5b26c0c5b1dcd77", "FE5B26C0C5B1DCD7", "fe5b26c0c5b1dcdg"] {
            #expect(OfflineBoardIdentity.parse(Data(value.utf8)) == nil)
        }
        #expect(OfflineBoardIdentity.parse(Data(repeating: 0xff, count: 16)) == nil)
    }
}
