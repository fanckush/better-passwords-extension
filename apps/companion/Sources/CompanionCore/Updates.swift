import Foundation

/// When the agent looks for an update, and which versions are newer. Sparkle does the rest.
public enum Updates {
    /// Between looks.
    static let interval: TimeInterval = 24 * 60 * 60
    /// After a failed look (offline, say).
    static let retry: TimeInterval = 60 * 60

    /// Whether it's time to look, having last looked at `checked`. A time in the future (the clock
    /// was wrong) doesn't count.
    public static func isDue(checked: Date?, now: Date) -> Bool {
        guard let checked, checked <= now else { return true }
        return now.timeIntervalSince(checked) >= interval
    }

    /// What to keep as the last look when it failed, so the next one is due after `retry`.
    public static func checkedAfterFailure(now: Date) -> Date {
        now.addingTimeInterval(retry - interval)
    }

    /// Whether `version` is newer than `current`, comparing dotted numbers: 1.10.0 is newer than 1.9.2.
    public static func isNewer(_ version: String, than current: String) -> Bool {
        let a = components(version)
        let b = components(current)
        for index in 0..<max(a.count, b.count) {
            let x = index < a.count ? a[index] : 0
            let y = index < b.count ? b[index] : 0
            if x != y { return x > y }
        }
        return false
    }

    private static func components(_ version: String) -> [Int] {
        version.split(separator: ".").map { Int($0) ?? 0 }
    }
}
