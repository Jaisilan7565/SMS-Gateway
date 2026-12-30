import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile_app/services/auto_sync_service.dart';

DioException httpError(int? code) {
  final options = RequestOptions(path: '/sms/batch-upload');
  return DioException(
    requestOptions: options,
    response: code == null ? null : Response(requestOptions: options, statusCode: code),
  );
}

void main() {
  late List<Map<String, dynamic>> inbox;
  late List<int> uploaded;
  late SmsCursor saved;

  Future<int> sync({Future<void> Function(List<Map<String, dynamic>>)? before}) =>
      AutoSyncService.uploadPending(
        start: saved,
        fetch: (c, limit) async => inbox
            .where((m) =>
                m['messageDate'] > c.date || (m['messageDate'] == c.date && m['smsId'] > c.id))
            .take(limit)
            .toList(),
        upload: (batch) async {
          await before?.call(batch);
          uploaded.addAll(batch.map((m) => m['smsId'] as int));
        },
        saveCursor: (c) async => saved = c,
      );

  Map<String, dynamic> sms(int id, {int? date, String body = 'hi'}) =>
      {'smsId': id, 'messageDate': date ?? id * 10, 'sender': 'A', 'body': body};

  setUp(() {
    inbox = [for (var i = 1; i <= 250; i++) sms(i)];
    uploaded = [];
    saved = const SmsCursor(0, 0);
  });

  test('uploads a backlog larger than one batch, then has nothing left', () async {
    expect(await sync(), 250);
    expect(uploaded, [for (var i = 1; i <= 250; i++) i]);
    expect(await sync(), 0);
  });

  test('a network failure keeps the position so the next run loses nothing', () async {
    var calls = 0;
    await expectLater(
        sync(before: (_) async {
          if (++calls == 2) throw httpError(null);
        }),
        throwsA(isA<DioException>()));
    expect(saved.id, 100);
    expect(await sync(), 150);
    expect(uploaded, [for (var i = 1; i <= 250; i++) i]);
  });

  test('a server outage (503) is retried, never skipped', () async {
    await expectLater(
        sync(before: (_) async => throw httpError(503)), throwsA(isA<DioException>()));
    expect(saved.id, 0);
  });

  test('messages with the same timestamp are all uploaded', () async {
    inbox = [sms(1, date: 5), sms(2, date: 5)];
    saved = const SmsCursor(5, 1);
    expect(await sync(), 1);
    expect(uploaded, [2]);
  });

  test('an empty or rejected SMS does not block the others', () async {
    inbox = [sms(1), sms(2, body: ''), sms(3), sms(4)];
    await sync(before: (b) async {
      if (b.any((m) => m['smsId'] == 3)) throw httpError(400);
    });
    expect(uploaded, [1, 4]);
    expect(saved.id, 4);
  });
}
