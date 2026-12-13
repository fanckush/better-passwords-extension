import Foundation
import Testing

@testable import CompanionCore

@Suite struct HideMyEmailTests {
    // the same examples as the extension's tests (hide-my-email.test.ts): both must agree
    @Test func labelsAreDifferentForEverySite() {
        #expect(HideMyEmail.label(for: "example.com") == "example-com")
        #expect(HideMyEmail.label(for: "my.site.com") == "my-site-com")
        #expect(HideMyEmail.label(for: "my-site.com") == "my--site-com")
        #expect(HideMyEmail.label(for: "xn--bcher-kva.example") == "xn----bcher--kva-example")
        #expect(HideMyEmail.label(for: "localhost") == "localhost")
    }

    @Test func takesOnlyHostnames() {
        for text in ["", ".", "a..b", "-a.com", "a-.com", "Example.com", "a_b.com", "a b", "--agent", "bücher.de"] {
            #expect(HideMyEmail.label(for: text) == nil, "\(text)")
        }
        #expect(HideMyEmail.label(for: String(repeating: "a", count: 64) + ".com") == nil)
    }

    @Test func readsTheLastLineTheSheetWrote() {
        let noise = Data("something of Apple's\n".utf8)
        #expect(
            HideMyEmail.Outcome.read(noise + HideMyEmail.Outcome.created("a@icloud.com").line)
                == .success("a@icloud.com"))
        #expect(HideMyEmail.Outcome.read(noise + HideMyEmail.Outcome.failed(.cancelled).line) == .failure(.cancelled))
        for output in [Data(), noise, Data("{}\n".utf8), Data(#"{"address":"no address"}"#.utf8)] {
            #expect(HideMyEmail.Outcome.read(output) == .failure(.hideMyEmail))
        }
    }

    @Test func findsTheAccountInTheToolsStatus() {
        let status = { (account: String) in Data(#"{"activeAccount":"<Account (x): altDSID:\#(account) more>"}"#.utf8) }
        #expect(HideMyEmail.accountID(inStatus: status("000123-45-abcdef")) == "000123-45-abcdef")
        #expect(HideMyEmail.accountID(inStatus: status("(null)")) == nil)
        #expect(HideMyEmail.accountID(inStatus: Data("not json".utf8)) == nil)
        #expect(HideMyEmail.accountID(inStatus: Data(#"{"activeAccount":null}"#.utf8)) == nil)
    }
}
