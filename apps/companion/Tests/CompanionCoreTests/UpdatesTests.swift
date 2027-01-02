import Foundation
import Testing

@testable import CompanionCore

@Suite struct UpdatesTests {
    @Test func comparesDottedVersions() {
        #expect(Updates.isNewer("1.10.0", than: "1.9.2"))
        #expect(Updates.isNewer("2.0", than: "1.9.9"))
        #expect(Updates.isNewer("1.0.1", than: "1.0"))
        #expect(!Updates.isNewer("1.0.0", than: "1.0"))
        #expect(!Updates.isNewer("1.2.0", than: "1.2.1"))
    }

    private let now = Date(timeIntervalSinceReferenceDate: 800_000_000)

    @Test func looksOnceADay() {
        #expect(Updates.isDue(checked: nil, now: now))
        #expect(!Updates.isDue(checked: now, now: now))
        #expect(!Updates.isDue(checked: now.addingTimeInterval(-86_399), now: now))
        #expect(Updates.isDue(checked: now.addingTimeInterval(-86_400), now: now))
    }

    @Test func looksAgainAnHourAfterAFailure() {
        let checked = Updates.checkedAfterFailure(now: now)
        #expect(!Updates.isDue(checked: checked, now: now.addingTimeInterval(3_599)))
        #expect(Updates.isDue(checked: checked, now: now.addingTimeInterval(3_600)))
    }

    @Test func ignoresATimeInTheFuture() {
        #expect(Updates.isDue(checked: now.addingTimeInterval(60), now: now))
    }
}
