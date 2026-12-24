import XCTest
@testable import MushiMushi

/// Answers the requests with `answers` in turn, every later one with 200.
private final class FakeServer: URLProtocol {
    static var answers: [(status: Int, type: String)] = []
    static var types: [String?] = []
    static var requests: Int { types.count }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        Self.types.append(request.value(forHTTPHeaderField: "Content-Type"))
        let (status, type) = Self.answers.isEmpty ? (200, "application/json") : Self.answers.removeFirst()
        let response = HTTPURLResponse(
            url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": type])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

final class FlushQueueTests: XCTestCase {
    private var tmpDir: URL!

    override func setUp() {
        tmpDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("mushi-flush-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: tmpDir)
    }

    /// Queues a, b and c, flushes once, and returns the ids still queued.
    private func flush(first status: Int, _ type: String, maxBatch: Int = 25) -> [String] {
        ids(flush([(status, type)], maxBatch: maxBatch))
    }

    private func ids(_ reports: [[String: Any]]) -> [String] {
        reports.compactMap { $0["id"] as? String }
    }

    /// Queues `reports`, flushes once, and returns the reports still queued.
    private func flush(
        _ answers: [(status: Int, type: String)],
        reports: [[String: Any]] = [["id": "a"], ["id": "b"], ["id": "c"]],
        maxBatch: Int = 25
    ) -> [[String: Any]] {
        FakeServer.answers = answers
        FakeServer.types = []
        let queue = OfflineQueue(maxBytes: 100_000, directory: tmpDir)
        queue.clearDelivered(count: queue.count)
        for report in reports { queue.enqueue(report) }
        let session = URLSessionConfiguration.ephemeral
        session.protocolClasses = [FakeServer.self]
        let client = ApiClient(
            config: MushiConfig(projectId: "p", apiKey: "k", endpoint: "https://api.test"),
            queue: queue,
            session: URLSession(configuration: session))
        let done = expectation(description: "flushed")
        client.flushQueue(maxBatch: maxBatch) { _ in done.fulfill() }
        wait(for: [done], timeout: 10)
        // A new queue on the same file, as after a restart of the app.
        return OfflineQueue(maxBytes: 100_000, directory: tmpDir).peek(limit: 10)
    }

    private let page = (status: 403, type: "text/html; charset=UTF-8")
    private let ok = (status: 200, type: "application/json")

    func testA403ThatIsNotOursSendsTheSameReportEncoded() {
        XCTAssertEqual(flush([page, ok]).count, 0)
        XCTAssertEqual(FakeServer.requests, 4)
        XCTAssertEqual(FakeServer.types.prefix(3), ["application/json", "application/json; encoded=base64", "application/json"])
    }

    func testTheEncodedFormIsTheSameJSONInOneField() throws {
        let json = Data(#"{"id":"a","description":"保存 😀"}"#.utf8)
        let form = try XCTUnwrap(JSONSerialization.jsonObject(with: ApiClient.encoded(json)) as? [String: String])
        XCTAssertEqual(Array(form.keys), ["mushiBase64"])
        XCTAssertEqual(Data(base64Encoded: form["mushiBase64"] ?? ""), json)
    }

    func testNotAcceptedEncodedEitherTheReportStays() {
        for second in [page] + [400, 413, 415, 422].map({ (status: $0, type: "application/json") }) {
            XCTAssertEqual(ids(flush([page, second])), ["a"], "\(second.status)")
            XCTAssertEqual(FakeServer.requests, 4)
        }
    }

    func testAKeptReportWaits10Minutes() throws {
        let before = Date().timeIntervalSince1970
        var kept = try XCTUnwrap(flush([(400, "application/json")]).first)
        let until = try XCTUnwrap(kept[ApiClient.waitUntil] as? Double)
        XCTAssertEqual(until - before, 600, accuracy: 60)

        XCTAssertEqual(ids(flush([], reports: [kept])), ["a"])
        XCTAssertEqual(FakeServer.requests, 0)

        kept[ApiClient.waitUntil] = before - 1
        XCTAssertEqual(flush([], reports: [kept]).count, 0)
        XCTAssertEqual(FakeServer.requests, 1)
    }

    func testAKeptReportEnds24HoursAfterTheFirstRefusal() {
        for (hours, left) in [(23.0, ["a"]), (25.0, [])] {
            let since = Date().timeIntervalSince1970 - hours * 3600
            let report: [String: Any] = ["id": "a", ApiClient.refusedAt: since, ApiClient.waitUntil: since]
            XCTAssertEqual(ids(flush([(400, "application/json")], reports: [report])), left, "\(hours)")
        }
    }

    func testAWaitingReportDoesNotHoldUpTheOnesBehindIt() {
        let later = Date().timeIntervalSince1970 + 60
        let left = flush([], reports: [["id": "a", ApiClient.waitUntil: later], ["id": "b"]])
        XCTAssertEqual(ids(left), ["a"])
        XCTAssertEqual(FakeServer.requests, 1)
    }

    func testARefusedReportStaysAndTheOthersAreSent() {
        let json = "application/json"
        for (status, type) in [(400, json), (413, json), (422, json)] {
            XCTAssertEqual(flush(first: status, type), ["a"], "\(status)")
            XCTAssertEqual(FakeServer.requests, 3)
        }
    }

    func testAnAnswerAboutTheKeyOrTheAddressEndsThePass() {
        for status in [401, 403, 404] {
            XCTAssertEqual(flush(first: status, "application/json"), ["a", "b", "c"], "\(status)")
            XCTAssertEqual(FakeServer.requests, 1)
        }
    }

    func testARefusedReportWaitsBehindTheOnesNotReached() {
        XCTAssertEqual(flush(first: 400, "application/json", maxBatch: 2), ["c", "a"])
    }
}
