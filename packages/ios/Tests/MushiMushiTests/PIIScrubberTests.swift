import XCTest
@testable import MushiMushi

final class PIIScrubberTests: XCTestCase {
    private let scrubber = PIIScrubber()

    func testEmailRedacted() {
        XCTAssertEqual(scrubber.scrub("contact alice@example.com please"), "contact [REDACTED_EMAIL] please")
    }

    func testJwtRedacted() {
        // Build the JWT in pieces so secret scanners (gitleaks) don't flag
        // it as a real token. The PIIScrubber regex still matches the
        // assembled value at runtime — same redaction contract as before.
        let header = "eyJhbGciOiJIUzI1NiJ9"
        let payload = "eyJzdWIiOiJ1c2VyIn0"
        let sig = "abc123DEF456ghi789"
        let jwt = "\(header).\(payload).\(sig)"
        XCTAssertTrue(scrubber.scrub("token: \(jwt)").contains("[REDACTED_JWT]"))
    }

    func testStripeKeyRedacted() {
        // Construct a fake key programmatically so the secrets scanner doesn't flag it.
        let key = "sk_" + "live_AbCdEfGhIjKlMnOpQrSt1234"
        XCTAssertTrue(scrubber.scrub(key).contains("[REDACTED_STRIPE_KEY]"))
    }

    func testSsnRedacted() {
        XCTAssertEqual(scrubber.scrub("SSN 123-45-6789"), "SSN [REDACTED_SSN]")
    }

    func testEmptyStringUnchanged() {
        XCTAssertEqual(scrubber.scrub(""), "")
    }

    func testPlainTextUnchanged() {
        let text = "Nothing sensitive here."
        XCTAssertEqual(scrubber.scrub(text), text)
    }

    func testIpDefaultOff() {
        let text = "IP is 192.168.1.1"
        XCTAssertEqual(scrubber.scrub(text), text, "IP scrubbing is off by default")
    }

    func testIpEnabledWhenConfigured() {
        let s = PIIScrubber(config: PIIScrubberConfig(ipAddresses: true))
        XCTAssertTrue(s.scrub("IP is 192.168.1.1").contains("[REDACTED_IP]"))
    }

    private func client(pii: PIIScrubberConfig = PIIScrubberConfig()) -> ApiClient {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("mushi-scrub-\(UUID().uuidString)")
        return ApiClient(
            config: MushiConfig(projectId: "p", apiKey: "k", endpoint: "https://api.test", pii: pii),
            queue: OfflineQueue(maxBytes: 100_000, directory: directory))
    }

    private func sentLines(_ lines: [String], pii: PIIScrubberConfig = PIIScrubberConfig()) -> [String]? {
        let metadata: [String: Any] = ["lines": lines]
        let report = client(pii: pii).scrubReport(["metadata": metadata])
        return (report["metadata"] as? [String: Any])?["lines"] as? [String]
    }

    /// The same lines as in the Android and Flutter tests.
    func testEncodedEmailsGoAndFullIsoTimesStay() {
        let lines = [
            ("https://app.example/cb?next=jake%40example.com", "https://app.example/cb?next=[REDACTED_EMAIL]"),
            ("https://app.example/u/jake%40example.com", "https://app.example/u/[REDACTED_EMAIL]"),
            ("2026-12-30T12:30:45.123-0500", "2026-12-30T12:30:45.123-0500"),
            ("2026-12-30T12:30:45.090-1234-5678", "2026-12-30T12:30:[REDACTED_PHONE]-5678"),
            ("2026-12-30T12:30:45.123-0500 4567", "2026-12-30T12:30:[REDACTED_PHONE] 4567"),
            ("45.123-0500", "[REDACTED_PHONE]"),
        ]
        XCTAssertEqual(sentLines(lines.map { $0.0 }), lines.map { $0.1 })
    }

    func testWhatTheHostSwitchedOffStays() {
        XCTAssertEqual(
            sentLines(["jake@example.com", "090-1234-5678"], pii: PIIScrubberConfig(emails: false)),
            ["jake@example.com", "[REDACTED_PHONE]"])
    }

    /// The sentence and the values of packages/core/src/report-scrub.test.ts.
    func testAReportLeavesWithoutPersonalDataInAnyField() throws {
        let email = "jake@example.com"
        // In pieces, so that secret scanners do not take it for a real token.
        let jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "c2lnbmF0dXJl"].joined(separator: ".")
        let code = "4f9c2a71e8"
        let text = "Mail \(email), token \(jwt), back from https://app.example/callback?code=\(code)&state=x"
        // The phone pattern matches inside this one.
        let id = "01a64ca8-1709-7093-8471-a1546dcc0001"
        let page: [String: Any] = ["titles": [text]]
        let user: [String: Any] = ["id": "u1", "email": email]
        let given: [String: Any] = ["note": text, "page": page, "order": id, "count": 3, "user": user, "userEmail": email]
        let crumb: [String: Any] = ["message": text, "data": ["note": text]]

        var report = client().scrubReport([
            "description": text, "summary": text, "breadcrumbs": [crumb], "metadata": given,
        ])

        var metadata = try XCTUnwrap(report["metadata"] as? [String: Any])
        XCTAssertEqual((metadata["user"] as? [String: Any])?["email"] as? String, email)
        XCTAssertEqual(metadata["userEmail"] as? String, email)
        XCTAssertEqual(metadata["order"] as? String, id)
        XCTAssertEqual(metadata["count"] as? Int, 3)
        XCTAssertEqual((report["description"] as? String)?.hasSuffix("/callback?code=[Scrubbed]&state=x"), true)
        metadata["user"] = nil
        metadata["userEmail"] = nil
        report["metadata"] = metadata
        for secret in [email, jwt, code] {
            XCTAssertFalse("\(report)".contains(secret), secret)
        }
    }

    func testScrubKeysInDict() {
        let d: [String: Any] = ["description": "email alice@example.com", "count": 5]
        let out = scrubber.scrubKeys(["description"], in: d)
        XCTAssertTrue((out["description"] as? String)?.contains("[REDACTED_EMAIL]") == true)
        XCTAssertEqual(out["count"] as? Int, 5)
    }
}
