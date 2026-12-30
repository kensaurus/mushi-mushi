import Foundation

final class ApiClient {
    private let config: MushiConfig
    private let session: URLSession
    private let queue: OfflineQueue
    private let scrubber: PIIScrubber
    /// One flush at a time: the timer, the network monitor and the JS
    /// `flushQueue()` can overlap, and two flushes of the same head would send
    /// it twice and then clear twice as many reports as were delivered.
    private let flushLock = NSLock()
    private var flushing = false

    /// `session` is for tests.
    init(config: MushiConfig, queue: OfflineQueue, session: URLSession? = nil) {
        self.config = config
        self.queue = queue
        self.scrubber = PIIScrubber(config: config.pii)
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 15
        cfg.timeoutIntervalForResource = 30
        self.session = session ?? URLSession(configuration: cfg)
    }

    /// Submits the report. Scrubs PII from every text field, then attempts delivery
    /// with retry+jitter. On final failure the payload is enqueued to the
    /// offline queue for later flushing. Mirrors the behaviour of the JS core
    /// SDK so client-side observability is consistent.
    func submitReport(_ report: [String: Any], completion: ((Result<Void, Error>) -> Void)? = nil) {
        var payload = scrubReport(report)
        payload["projectId"] = config.projectId
        payload["sdkName"] = "@mushi-mushi/ios"
        payload["sdkVersion"] = MushiInfo.sdkVersion

        guard URL(string: "\(config.endpoint)/v1/reports") != nil else {
            queue.enqueue(payload)
            completion?(.failure(MushiError.invalidEndpoint))
            return
        }

        // Added: retry+jitter (Phase 2.4)
        Task { [weak self] in
            guard let self else { return }
            if await self.deliver(payload) == .sent {
                completion?(.success(()))
            } else {
                self.queue.enqueue(payload)
                completion?(.failure(MushiError.serverError(-1)))
            }
        }
    }

    // Kept in a queued report that was refused, never sent.
    static let refusedAt = "_mushiRefusedAt"
    static let waitUntil = "_mushiWaitUntil"
    private static let refusedWait: TimeInterval = 10 * 60
    private static let refusedMaxAge: TimeInterval = 24 * 60 * 60

    /// Flushes the offline queue in order, one report at a time. A report that
    /// was refused itself goes to the back of the queue and the next one is
    /// tried; it waits 10 minutes, and ends 24 hours after the first refusal.
    /// Any other failure ends the pass, to avoid hammering a degraded server,
    /// and that report keeps its place. Mirrors Android.
    func flushQueue(maxBatch: Int = 25, completion: ((Int) -> Void)? = nil) {
        flushLock.lock()
        if flushing {
            flushLock.unlock()
            completion?(0)
            return
        }
        flushing = true
        flushLock.unlock()

        let batch = queue.peek(limit: maxBatch)
        guard !batch.isEmpty else {
            endFlush()
            completion?(0)
            return
        }
        Task {
            var delivered = 0
            var done = 0
            var tried = false
            var keep: [[String: Any]] = []
            for queued in batch {
                let now = Date().timeIntervalSince1970
                if let until = queued[Self.waitUntil] as? Double, until > now {
                    keep.append(queued)
                    done += 1
                    continue
                }
                var payload = queued
                payload[Self.refusedAt] = nil
                payload[Self.waitUntil] = nil
                let outcome = await self.deliver(payload)
                if outcome == .failed { break }
                if outcome == .sent {
                    delivered += 1
                } else {
                    let since = queued[Self.refusedAt] as? Double ?? now
                    if now - since < Self.refusedMaxAge {
                        payload[Self.refusedAt] = since
                        payload[Self.waitUntil] = now + Self.refusedWait
                        keep.append(payload)
                    }
                }
                tried = true
                done += 1
            }
            // When the whole queue only waits, there is nothing to write.
            if tried || done == maxBatch { self.queue.clearDelivered(count: done, keep: keep) }
            self.endFlush()
            completion?(delivered)
        }
    }

    private func endFlush() {
        flushLock.lock()
        flushing = false
        flushLock.unlock()
    }

    /// `refused` is about this one report, `failed` about the connection, the key or the server.
    private enum Outcome { case sent, refused, failed }

    /// One POST /v1/reports with retry+jitter. Never touches the queue.
    private func deliver(_ payload: [String: Any]) async -> Outcome {
        guard let url = URL(string: "\(config.endpoint)/v1/reports"),
              let data = try? JSONSerialization.data(withJSONObject: payload) else {
            return .failed
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(config.apiKey, forHTTPHeaderField: "X-Mushi-Api-Key")
        request.setValue(config.projectId, forHTTPHeaderField: "X-Mushi-Project")
        request.setValue("@mushi-mushi/ios", forHTTPHeaderField: "X-Mushi-SDK-Package")
        request.setValue(MushiInfo.sdkVersion, forHTTPHeaderField: "X-Mushi-SDK-Version")

        let outcome = await sendWithRetry(request: request, data: data)
        if outcome == .sent {
            NotificationCenter.default.post(
                name: Notification.Name("dev.mushimushi.report.submitted"),
                object: nil,
                userInfo: payload
            )
        }
        return outcome
    }

    /// The same JSON as base64 in one field. The server decodes it before every check it makes (ADR 0155).
    static func encoded(_ json: Data) -> Data {
        Data("{\"mushiBase64\":\"\(json.base64EncodedString())\"}".utf8)
    }

    // Added: retry+jitter (Phase 2.4)
    private func sendWithRetry(request: URLRequest, data: Data, encoded: Bool = false, attempt: Int = 0) async -> Outcome {
        do {
            let (_, response) = try await session.upload(for: request, from: data)
            if let http = response as? HTTPURLResponse {
                if http.statusCode == 429 || http.statusCode >= 500 {
                    let delay = min(1.0 * pow(2.0, Double(attempt)) + Double.random(in: 0...0.5), 10.0)
                    try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                    if attempt < 3 { return await sendWithRetry(request: request, data: data, encoded: encoded, attempt: attempt + 1) }
                    return .failed
                }
                if (200...299).contains(http.statusCode) { return .sent }
                if [400, 413, 422].contains(http.statusCode) { return .refused }
                if encoded && http.statusCode == 415 { return .refused }
                // The API's own answers are JSON. A 403 that is not JSON says nothing about the
                // key: the report goes out once more, encoded.
                let type = http.value(forHTTPHeaderField: "Content-Type") ?? ""
                guard http.statusCode == 403 && !type.lowercased().contains("json") else { return .failed }
                if encoded { return .refused }
                var second = request
                second.setValue("application/json; encoded=base64", forHTTPHeaderField: "Content-Type")
                return await sendWithRetry(request: second, data: Self.encoded(data), encoded: true)
            }
            return .failed
        } catch {
            return .failed
        }
    }

    private static let identity: Set<String> = ["user", "userId", "userEmail", "userName"]

    /// The last scrub before a report is sent or queued: the same fields as `scrubReport` in
    /// packages/core/src/report-scrub.ts. Who the report is about stays as the host sent it.
    func scrubReport(_ report: [String: Any]) -> [String: Any] {
        var out = report
        for key in ["description", "summary", "breadcrumbs"] {
            if let value = report[key] { out[key] = deep(value) }
        }
        if let metadata = report["metadata"] as? [String: Any] {
            var clean = metadata
            for (key, value) in metadata where !Self.identity.contains(key) {
                clean[key] = deep(value, depth: 1)
            }
            out["metadata"] = clean
        }
        return out
    }

    /// `value` with its text scrubbed. Past 8 levels a value is dropped, never sent unscrubbed.
    private func deep(_ value: Any, depth: Int = 0) -> Any? {
        if let text = value as? String { return scrubber.scrub(text) }
        if let map = value as? [String: Any] {
            guard depth <= 7 else { return nil }
            return map.compactMapValues { deep($0, depth: depth + 1) }
        }
        if let list = value as? [Any] {
            guard depth <= 7 else { return nil }
            return list.compactMap { deep($0, depth: depth + 1) }
        }
        return value
    }
}

enum MushiError: Error {
    case invalidEndpoint
    case serverError(Int)
    case notConfigured
}
