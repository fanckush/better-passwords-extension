import Foundation

/// Creating a Hide My Email address in Apple's own sheet: what goes in, and what comes back from the
/// process that shows it. The sheet itself is in the app (HideMyEmailSheet).
public enum HideMyEmail {
    /// What the address is listed under in iCloud, made from the site's hostname. Apple's server
    /// takes no dots there, so a dot becomes a dash and a dash two. A hostname never has a dash next
    /// to a dot, so no two sites share a name. The extension finds the address again by this name
    /// (sheetLabel in apps/extension/src/aliases/icloud/hide-my-email.ts): change both together.
    public static func label(for hostname: String) -> String? {
        guard isHostname(hostname) else { return nil }
        return hostname.replacingOccurrences(of: "-", with: "--").replacingOccurrences(of: ".", with: "-")
    }

    /// A hostname as browsers write them: lowercase ASCII labels (punycode for others).
    public static func isHostname(_ text: String) -> Bool {
        guard (1...253).contains(text.utf8.count) else { return false }
        return text.split(separator: ".", omittingEmptySubsequences: false).allSatisfy { label in
            (1...63).contains(label.utf8.count) && label.first != "-" && label.last != "-"
                && label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
        }
    }

    /// What the sheet's process writes as its last line, for the agent that started it.
    public struct Outcome: Codable, Equatable, Sendable {
        public var address: String?
        public var error: CompanionError?

        public static func created(_ address: String) -> Outcome { Outcome(address: address, error: nil) }
        public static func failed(_ error: CompanionError) -> Outcome { Outcome(address: nil, error: error) }

        public var line: Data {
            ((try? JSONEncoder().encode(self)) ?? Data("{}".utf8)) + Data("\n".utf8)
        }

        /// Reads it back. Apple's code runs in that process too and may write lines of its own first.
        public static func read(_ output: Data) -> Result<String, CompanionError> {
            let last = output.split(separator: UInt8(ascii: "\n")).last
            guard let last, let outcome = try? JSONDecoder().decode(Outcome.self, from: Data(last)) else {
                return .failure(.hideMyEmail)
            }
            if let address = outcome.address, address.contains("@") { return .success(address) }
            return .failure(outcome.error ?? .hideMyEmail)
        }
    }

    /// The account's ID in `otctl status --json`, Apple's own diagnostic tool.
    public static func accountID(inStatus json: Data) -> String? {
        guard let status = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
            let active = status["activeAccount"] as? String,
            let start = active.range(of: "altDSID:")?.upperBound
        else { return nil }
        let id = active[start...].prefix { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
        return id.count > 8 ? String(id) : nil
    }
}
