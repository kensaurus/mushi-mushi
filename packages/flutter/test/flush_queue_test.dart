import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mushi_mushi/src/api_client.dart';
import 'package:mushi_mushi/src/config.dart';
import 'package:mushi_mushi/src/offline_queue.dart';

void main() {
  late Directory tmp;
  late OfflineQueue queue;
  late List<String> sent;
  late List<(String?, String)> wire;

  setUp(() async {
    tmp = Directory.systemTemp.createTempSync('mushi_flush_');
    queue = OfflineQueue(maxBytes: 100000, file: File('${tmp.path}/q.ndjson'));
    for (final id in ['a', 'b', 'c']) {
      await queue.enqueue({'id': id});
    }
    sent = [];
    wire = [];
  });

  tearDown(() => tmp.deleteSync(recursive: true));

  /// Answers report `a` with [status] and [type], or with [encoded] when it
  /// comes encoded; every other one with 200.
  ApiClient client(int status, String type, {int? encoded}) => ApiClient(
        config: const MushiConfig(
          projectId: 'p',
          apiKey: 'k',
          endpoint: 'https://api.test',
        ),
        queue: queue,
        client: MockClient((req) async {
          wire.add((req.headers['content-type'], req.body));
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          final form = body['mushiBase64'] as String?;
          final plain = form == null
              ? body
              : jsonDecode(utf8.decode(base64Decode(form)))
                  as Map<String, dynamic>;
          final id = plain['id'] as String;
          sent.add(form == null ? id : '$id encoded');
          final ours = form != null && encoded != null;
          return http.Response(
            '{}',
            id != 'a' ? 200 : (ours ? encoded : status),
            headers: {
              'content-type': id == 'a' && !ours ? type : 'application/json',
            },
          );
        }),
      );

  Future<List<Object?>> queued() async =>
      (await queue.peek()).map((r) => r['id']).toList();

  const page = 'text/html; charset=UTF-8';
  const minute = 60 * 1000;

  test('a 403 that is not ours: the same report arrives encoded', () async {
    await client(403, page, encoded: 200).flushQueue();
    expect(sent, ['a', 'a encoded', 'b', 'c']);
    expect(await queued(), isEmpty);
    expect(wire[1].$1, 'application/json; encoded=base64');
    final field =
        (jsonDecode(wire[1].$2) as Map<String, dynamic>).values.single;
    expect(utf8.decode(base64Decode(field as String)), wire[0].$2);
  });

  for (final encoded in [null, 400, 413, 415, 422]) {
    test('not accepted encoded either ($encoded): kept', () async {
      await client(403, page, encoded: encoded).flushQueue();
      expect(sent, ['a', 'a encoded', 'b', 'c']);
      expect(await queued(), ['a']);
    });
  }

  test('a kept report waits 10 minutes, and is sent without its marks',
      () async {
    final before = DateTime.now().millisecondsSinceEpoch;
    await client(400, 'application/json').flushQueue();
    // A new queue on the same file, as after a restart of the app.
    queue = OfflineQueue(maxBytes: 100000, file: File('${tmp.path}/q.ndjson'));
    final kept = (await queue.peek()).single;
    final wait = (kept['_mushiWaitUntil'] as int) - before;
    expect(wait, inInclusiveRange(10 * minute, 11 * minute));

    sent.clear();
    await client(200, 'application/json').flushQueue();
    expect(sent, isEmpty);
    expect(await queued(), ['a']);

    await queue.clearDelivered(1, keep: [
      {...kept, '_mushiWaitUntil': before - 1},
    ]);
    wire.clear();
    await client(200, 'application/json').flushQueue();
    expect(jsonDecode(wire.single.$2), {'id': 'a'});
    expect(await queued(), isEmpty);
  });

  for (final (hours, left) in [
    (23, ['a']),
    (25, <String>[]),
  ]) {
    test('refused again $hours hours after the first time: $left', () async {
      final since = DateTime.now().millisecondsSinceEpoch - hours * 60 * minute;
      await queue.clearDelivered(3, keep: [
        {'id': 'a', '_mushiRefusedAt': since, '_mushiWaitUntil': since},
      ]);
      await client(400, 'application/json').flushQueue();
      expect(sent, ['a']);
      expect(await queued(), left);
    });
  }

  test('waiting reports do not hold up the ones behind them', () async {
    final later = DateTime.now().millisecondsSinceEpoch + minute;
    await queue.clearDelivered(3, keep: [
      {'id': 'a', '_mushiWaitUntil': later},
      {'id': 'b', '_mushiWaitUntil': later},
      {'id': 'c'},
    ]);
    final api = client(200, 'application/json');
    await api.flushQueue(maxBatch: 2);
    await api.flushQueue(maxBatch: 2);
    expect(sent, ['c']);
    expect(await queued(), unorderedEquals(['a', 'b']));
  });

  for (final (status, type) in [
    (400, 'application/json'),
    (413, 'application/json'),
    (422, 'application/json'),
  ]) {
    test('$status $type to one report: kept, the others are sent', () async {
      await client(status, type).flushQueue();
      expect(sent, ['a', 'b', 'c']);
      expect(await queued(), ['a']);
    });
  }

  for (final status in [401, 403, 404]) {
    test('$status from the API ends the pass, in the same order', () async {
      await client(status, 'application/json').flushQueue();
      expect(sent, ['a']);
      expect(await queued(), ['a', 'b', 'c']);
    });
  }

  test('a kept report waits behind the ones this pass did not reach', () async {
    await client(400, 'application/json').flushQueue(maxBatch: 2);
    expect(await queued(), ['c', 'a']);
  });
}
