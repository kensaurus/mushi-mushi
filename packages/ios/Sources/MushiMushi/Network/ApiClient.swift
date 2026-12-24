import Foundation

final class ApiClient {
    private let config: MushiConfig
    private let session: URLSession
    private let queue: OfflineQueue
    /// One flush at a time: the timer, the network monitor and the JS
    /// `flushQueue()` can overlap, and two flushes of the same head would send
    /// it twice and then clear twice as many reports as were delivered.
    private let flushLock = NSLock()
    private var flushing = false

    /// `session` is for tests.
    init(config: MushiConfig, queue: OfflineQueue, session: URLSession? = nil) {
        self.config = config
        self.queue = queue
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 15
        cfg.timeoutIntervalForResource = 30
        self.session = session ?? URLSession(configuration: cfg)
    }

    /// Submits the report. Scrubs PII from description, then attempts delivery
    /// with retry+jitter. On final failure the payload is enqueued to the
    /// offline queue for later flushing. Mirrors the behaviour of the JS core
    /// SDK so client-side observability is consistent.
    func submitReport(_ report: [String: Any], completion: ((Result<Void, Error>) -> Void)? = nil) {
        var payload = report
        payload["projectId"] = config.projectId
        payload["sdkName"] = "@mushi-mushi/ios"
        payload["sdkVersion"] = MushiInfo.sdkVersion

        // PII scrubbing — applied to every free-text vector that can pick up
        // user-pasted secrets. Mirrors packages/core/src/pii-scrubber.ts so
        // server-side and SDK-side redaction stay in lockstep.
        if let desc = payload["description"] as? String { payload["description"] = scrubPii(desc) }
        if let summary = payload["summary"] as? String { payload["summary"] = scrubPii(summary) }
        if var crumbs = payload["breadcrumbs"] as? [[String: Any]] {
            for i in 0..<crumbs.count {
                if let msg = crumbs[i]["message"] as? String {
                    crumbs[i]["message"] = scrubPii(msg)
                }
            }
            payload["breadcrumbs"] = crumbs
        }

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

    // PII scrubbing — Wave S2 / D-16
    //
    // Mirrors packages/core/src/pii-scrubber.ts so an iOS user who pastes a
    // Stripe key, an OpenAI key, a JWT, or a credit card into a bug report
    // never ships it to our servers. Order matters: high-entropy / high-cost
    // tokens first so generic email/phone regex never wins a tie. We omit
    // IPv4/IPv6 by default (too noisy: `192.168.1.1` is rarely PII).
    private static let scrubPatterns: [(String, String)] = [
        (#"\b\d{3}-\d{2}-\d{4}\b"#,                                                 "[REDACTED_SSN]"),
        (#"\b(?:\d[ -]*){12,18}\d\b"#,                                              "[REDACTED_CC]"),
        (#"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"#,                                         "[REDACTED_AWS_KEY]"),
        (#"(?i)(?:aws_secret_access_key|secret_access_key)["'\s:=]+[A-Za-z0-9/+=]{40}\b"#, "aws_secret_access_key=[REDACTED_AWS_SECRET]"),
        (#"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b"#,                          "[REDACTED_STRIPE_KEY]"),
        (#"\bpk_(?:live|test)_[A-Za-z0-9]{24,}\b"#,                                 "[REDACTED_STRIPE_PK]"),
        (#"\bxox[abpor]-[A-Za-z0-9-]{10,}\b"#,                                      "[REDACTED_SLACK_TOKEN]"),
        (#"\bghp_[A-Za-z0-9]{36}\b"#,                                               "[REDACTED_GITHUB_PAT]"),
        (#"\bgithub_pat_[A-Za-z0-9_]{80,}\b"#,                                      "[REDACTED_GITHUB_PAT]"),
        (#"\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b"#,                                   "[REDACTED_OPENAI_KEY]"),
        (#"\bsk-ant-[A-Za-z0-9_-]{20,}\b"#,                                         "[REDACTED_ANTHROPIC_KEY]"),
        (#"\bAIza[0-9A-Za-z_-]{35}\b"#,                                             "[REDACTED_GOOGLE_KEY]"),
        (#"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b"#,                 "[REDACTED_JWT]"),
        (#"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b"#,                  "[REDACTED_EMAIL]"),
        (#"(?:\+\d{1,3}[\s.\-])?\(?\d{2,4}\)?[\s.\-]\d{3,4}[\s.\-]\d{3,4}\b"#,       "[REDACTED_PHONE]"),
    ]

    private func scrubPii(_ text: String) -> String {
        var result = text
        for (pattern, replacement) in Self.scrubPatterns {
            if let regex = try? NSRegularExpression(pattern: pattern) {
                let range = NSRange(result.startIndex..., in: result)
                result = regex.stringByReplacingMatches(in: result, range: range, withTemplate: replacement)
            }
        }
        return result
    }
}

enum MushiError: Error {
    case invalidEndpoint
    case serverError(Int)
    case notConfigured
}
