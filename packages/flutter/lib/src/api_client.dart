import 'dart:convert';
import 'dart:math';

import 'package:http/http.dart' as http;

import 'config.dart';
import 'offline_queue.dart';
import 'pii_patterns.g.dart';

/// HTTP client for submitting reports. Scrubs PII from every text field before
/// sending. On any non-2xx (or transport error), the payload is enqueued to
/// [OfflineQueue] for later flushing with retry+jitter — mirrors the JS core
/// SDK behaviour for cross-platform parity.
class ApiClient {
  ApiClient({
    required this.config,
    required this.queue,
    http.Client? client,
    this.onSubmitted,
  }) : _client = client ?? http.Client();

  final MushiConfig config;
  final OfflineQueue queue;
  final void Function(Map<String, dynamic> payload)? onSubmitted;
  final http.Client _client;

  Uri get _reportsUri => Uri.parse('${config.endpoint}/v1/reports');

  Map<String, String> get _headers => <String, String>{
        'Content-Type': 'application/json',
        'X-Mushi-Api-Key': config.apiKey,
      };

  Future<void> submitReport(Map<String, dynamic> report) async {
    final payload = <String, dynamic>{
      ..._scrubReport(report),
      'projectId': config.projectId,
      'sdkName': MushiInfo.sdkName,
      'sdkVersion': MushiInfo.sdkVersion,
    };

    // Added: retry+jitter (Phase 2.4)
    try {
      await _sendWithRetry(jsonEncode(payload));
      onSubmitted?.call(payload);
    } catch (_) {
      await queue.enqueue(payload);
    }
  }

  // Kept in a queued report that was refused, never sent.
  static const _refusedAt = '_mushiRefusedAt';
  static const _waitUntil = '_mushiWaitUntil';
  static const _refusedWait = Duration(minutes: 10);
  static const _refusedMaxAge = Duration(hours: 24);

  /// Best-effort flush of the offline queue with retry+jitter. A report that
  /// was refused itself goes to the back of the queue and the next one is
  /// tried; it waits 10 minutes, and ends 24 hours after the first refusal.
  /// Any other failure ends the pass.
  Future<void> flushQueue({int maxBatch = 25}) async {
    final batch = await queue.peek(limit: maxBatch);
    if (batch.isEmpty) return;
    var done = 0;
    var tried = false;
    final keep = <Map<String, dynamic>>[];
    for (final queued in batch) {
      final now = DateTime.now().millisecondsSinceEpoch;
      if ((queued[_waitUntil] as num? ?? 0) > now) {
        keep.add(queued);
        done++;
        continue;
      }
      final payload = {...queued}
        ..remove(_refusedAt)
        ..remove(_waitUntil);
      try {
        await _sendWithRetry(jsonEncode(payload));
      } on _ReportRefused {
        final since = queued[_refusedAt] as num? ?? now;
        if (now - since < _refusedMaxAge.inMilliseconds) {
          keep.add({
            ...payload,
            _refusedAt: since,
            _waitUntil: now + _refusedWait.inMilliseconds,
          });
        }
      } catch (_) {
        break;
      }
      tried = true;
      done++;
    }
    // When the whole queue only waits, there is nothing to write.
    if (tried || done == maxBatch) {
      await queue.clearDelivered(done, keep: keep);
    }
  }

  // Added: retry+jitter (Phase 2.4)
  /// [encoded] sends the same JSON as base64 in one field, which the server
  /// decodes before every check it makes (ADR 0155).
  Future<void> _sendWithRetry(
    String data, {
    int attempt = 0,
    bool encoded = false,
  }) async {
    final response = await _client.post(
      _reportsUri,
      headers: {
        ..._headers,
        if (encoded) 'Content-Type': 'application/json; encoded=base64',
      },
      // As bytes: for a String the http package adds a charset to the type,
      // and the server takes this type only as it is.
      body: encoded
          ? utf8.encode('{"mushiBase64":"${base64Encode(utf8.encode(data))}"}')
          : data,
    );
    if ((response.statusCode == 429 || response.statusCode >= 500) &&
        attempt < 3) {
      final delay = Duration(
        milliseconds: min(1000 * (1 << attempt) + Random().nextInt(500), 10000),
      );
      await Future<void>.delayed(delay);
      await _sendWithRetry(data, attempt: attempt + 1, encoded: encoded);
      return;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final type = response.headers['content-type'] ?? '';
      // The API's own answers are JSON. A 403 that is not JSON says nothing
      // about the key: the report goes out once more, encoded.
      final notOurs = response.statusCode == 403 && !type.contains('json');
      if (notOurs && !encoded) return _sendWithRetry(data, encoded: true);
      if (notOurs ||
          const [400, 413, 422].contains(response.statusCode) ||
          (encoded && response.statusCode == 415)) {
        throw const _ReportRefused();
      }
      throw Exception('HTTP ${response.statusCode}');
    }
  }

  // PII scrubbing — Wave S2 / D-16
  //
  // Patterns live in pii_patterns.g.dart, generated from the single source of
  // truth shared with packages/core/src/pii-scrubber.ts (see
  // packages/core/src/pii-patterns.json) so the JS and Flutter SDKs can't
  // drift. Order matters: high-entropy / high-cost tokens first so generic
  // email/phone regex never wins a tie. IPv4/IPv6 are omitted by default
  // (too noisy: `192.168.1.1` is rarely PII).
  String _scrubPii(String text) {
    if (_idOnly.hasMatch(text)) return text;
    return text
        .splitMapJoin(_isoTail, onNonMatch: scrubPiiText)
        .replaceAll(_encodedEmail, '[REDACTED_EMAIL]')
        .replaceAllMapped(_secretInUrl, (m) => '${m[1]}[Scrubbed]');
  }

  /// The end of a full ISO time, `…T12:30:45.123-0500`, which the phone pattern
  /// takes for a number (ISO_HEAD, ISO_TAIL and ISO_JOINED in core).
  static final _isoTail = RegExp(
    r'(?<=\b\d{4}-\d\d-\d\dT\d\d:\d\d:)\d\d\.\d{3,4}-(?:0\d|1[0-2])[0-5]\d(?![\w@:/+-]|\.\w|\s\d{3})',
  );

  /// An email in an address, its `@` written as `%40`.
  static final _encodedEmail = RegExp(
    r'\b[A-Za-z0-9._%+\-]{1,64}%40[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b',
  );

  /// The whole text is one ID. The phone pattern takes some UUIDs for a
  /// number, so such a text stays, as in core.
  static final _idOnly = RegExp(
    r'^(https://\w+\.posthog\.com/project/phc_\w+/replay/)?[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}(\?t=\d+)?$',
    caseSensitive: false,
  );

  /// In an address, the value of a sign-in code, a token or an email goes and
  /// its name stays (core's scrubUrl).
  static final _secretInUrl = RegExp(
    r'''([?&#](?:[^=&?#\s"'<>]{0,80}(?:token|jwt|passw|pwd|secret|api[-_]?key|auth|session|signature|email|phone|ssn)[^=&?#\s"'<>]{0,80}|key|code|sig)=)[^&#\s"'<>]+''',
    caseSensitive: false,
  );

  static const _identity = {'user', 'userId', 'userEmail', 'userName'};

  /// The last scrub before a report is sent or queued: the same fields as
  /// `scrubReport` in packages/core/src/report-scrub.ts. Who the report is
  /// about stays as the host sent it.
  Map<String, dynamic> _scrubReport(Map<String, dynamic> report) {
    final metadata = report['metadata'];
    return <String, dynamic>{
      ...report,
      for (final key in ['description', 'summary', 'breadcrumbs'])
        if (report[key] != null) key: _deep(report[key]),
      if (metadata is Map)
        'metadata': <String, dynamic>{
          for (final e in metadata.entries)
            '${e.key}': _identity.contains(e.key) ? e.value : _deep(e.value, 1),
        },
    };
  }

  /// [value] with its text scrubbed. Past 8 levels a value is dropped, never
  /// sent unscrubbed; one that JSON cannot hold is lost alone, not the report.
  Object? _deep(Object? value, [int depth = 0]) {
    if (value is String) return _scrubPii(value);
    if (value == null || value is num || value is bool) return value;
    if (depth > 7) return null;
    if (value is Map) {
      return <String, dynamic>{
        for (final e in value.entries) '${e.key}': _deep(e.value, depth + 1),
      };
    }
    if (value is Iterable) {
      return <dynamic>[for (final item in value) _deep(item, depth + 1)];
    }
    try {
      return _deep((value as dynamic).toJson(), depth + 1);
    } catch (_) {
      return null;
    }
  }

  /// Reporter inbox — list reports filed from this device's reporter token.
  /// Requires HMAC reporter auth (wired via core SDK in web/Capacitor builds).
  Future<List<Map<String, dynamic>>> listReporterReports({
    required String reporterToken,
    required String reporterHmac,
  }) async {
    final uri = Uri.parse('${config.endpoint}/v1/reporter/reports');
    final res = await _client.get(
      uri,
      headers: {
        ..._headers,
        'X-Mushi-Reporter-Token': reporterToken,
        'X-Mushi-Reporter-Signature': reporterHmac,
      },
    );
    if (res.statusCode < 200 || res.statusCode >= 300) return [];
    final body = jsonDecode(res.body) as Map<String, dynamic>;
    final data = body['data'] as Map<String, dynamic>?;
    return (data?['reports'] as List<dynamic>? ?? [])
        .map((e) => Map<String, dynamic>.from(e as Map))
        .toList();
  }

  /// Reporter-initiated regression reopen.
  Future<Map<String, dynamic>?> reopenReporterReport({
    required String reportId,
    required String reporterToken,
    required String reporterHmac,
    String? note,
  }) async {
    final uri = Uri.parse(
      '${config.endpoint}/v1/reporter/reports/$reportId/reopen',
    );
    final res = await _client.post(
      uri,
      headers: {
        ..._headers,
        'X-Mushi-Reporter-Token': reporterToken,
        'X-Mushi-Reporter-Signature': reporterHmac,
      },
      body: jsonEncode({'note': note ?? ''}),
    );
    if (res.statusCode < 200 || res.statusCode >= 300) return null;
    final body = jsonDecode(res.body) as Map<String, dynamic>;
    return body['data'] as Map<String, dynamic>?;
  }
}

/// This report was refused, not the connection or the key.
class _ReportRefused implements Exception {
  const _ReportRefused();
}
