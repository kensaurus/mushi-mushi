import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mushi_mushi/src/api_client.dart';
import 'package:mushi_mushi/src/config.dart';
import 'package:mushi_mushi/src/offline_queue.dart';

/// The sentence and the values of packages/core/src/report-scrub.test.ts.
void main() {
  test('a report leaves without personal data in any field', () async {
    const email = 'jake@example.com';
    // In pieces, so that secret scanners do not take it for a real token.
    final jwt = [
      'eyJhbGciOiJIUzI1NiJ9',
      'eyJzdWIiOiIxIn0',
      'c2lnbmF0dXJl',
    ].join('.');
    const code = '4f9c2a71e8';
    final text = 'Mail $email, token $jwt, '
        'back from https://app.example/callback?code=$code&state=x';
    // The phone pattern matches inside this one.
    const id = '01a64ca8-1709-7093-8471-a1546dcc0001';
    const user = {'id': 'u1', 'email': email};

    final tmp = Directory.systemTemp.createTempSync('mushi_scrub_');
    addTearDown(() => tmp.deleteSync(recursive: true));
    late Map<String, dynamic> body;
    final api = ApiClient(
      config: const MushiConfig(
        projectId: 'p',
        apiKey: 'k',
        endpoint: 'https://api.test',
      ),
      queue: OfflineQueue(maxBytes: 100000, file: File('${tmp.path}/q.ndjson')),
      client: MockClient((req) async {
        body = jsonDecode(req.body) as Map<String, dynamic>;
        return http.Response('{}', 200);
      }),
    );
    await api.submitReport({
      'description': text,
      'summary': text,
      'breadcrumbs': [
        {
          'message': text,
          'data': {'note': text},
        },
      ],
      'metadata': {
        'note': text,
        'page': {
          'titles': [text],
        },
        'order': id,
        'count': 3,
        'user': user,
        'userEmail': email,
      },
    });

    final metadata = body['metadata'] as Map<String, dynamic>;
    expect(metadata.remove('user'), user);
    expect(metadata.remove('userEmail'), email);
    expect(metadata['order'], id);
    expect(metadata['count'], 3);
    expect(
      body['description'],
      endsWith('/callback?code=[Scrubbed]&state=x'),
    );
    for (final secret in [email, jwt, code]) {
      expect(jsonEncode(body), isNot(contains(secret)));
    }
  });
}
