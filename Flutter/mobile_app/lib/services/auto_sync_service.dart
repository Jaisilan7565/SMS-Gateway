import 'dart:ui';
import 'package:battery_plus/battery_plus.dart';
import 'package:dio/dio.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'api_client.dart';
import 'crypto_service.dart';
import 'sms_service.dart';

/// Entry point started by AutoSyncWorker.kt in a headless engine.
/// Keep the file path and function name in step with the constants there.
@pragma('vm:entry-point')
Future<void> autoSyncDispatcher() async {
  WidgetsFlutterBinding.ensureInitialized();
  DartPluginRegistrant.ensureInitialized();

  bool retry = false;
  try {
    await AutoSyncService.run();
  } on PlatformException catch (e) {
    // SMS permission was removed: retrying cannot help, the periodic run checks again
    debugPrint('Auto-sync cannot read SMS: ${e.code}');
  } catch (e) {
    debugPrint('Auto-sync will retry: $e');
    retry = true;
  }
  await const MethodChannel('com.smstransfer.sms/worker')
      .invokeMethod('finished', {'retry': retry});
}

class SmsCursor {
  final int date;
  final int id;
  const SmsCursor(this.date, this.id);
}

class AutoSyncService {
  static const int batchSize = 100;

  static Future<void> run() async {
    await ApiClient.initialize();
    await CryptoService.initialize();
    if (!await ApiClient.isLoggedIn()) return;
    final deviceId = await ApiClient.getSavedDeviceId();
    if (deviceId == null || deviceId.isEmpty) return;

    // The SMS broadcast can arrive just before the message is written to the inbox
    await Future.delayed(const Duration(seconds: 4));

    // Checks SMS permission first, so a phone that cannot read SMS is not reported as healthy
    await SMSService.queryInbox(limit: 1);

    final device = await _heartbeat(deviceId);
    var cursor = await SMSService.getSyncCursor();
    if (cursor == null) {
      // First run: continue from what the server already has. A brand-new device starts
      // from now; older messages stay a deliberate choice through the "sync all" button.
      final watermark = (device['lastSyncWatermark'] as num?)?.toInt() ?? 0;
      cursor = SmsCursor(
          watermark > 0 ? watermark : DateTime.now().millisecondsSinceEpoch, 0);
      await SMSService.saveSyncCursor(cursor);
    }

    final count = await uploadPending(
      start: cursor,
      fetch: SMSService.queryInboxAfter,
      saveCursor: SMSService.saveSyncCursor,
      upload: (messages) async {
        final encrypted = <Map<String, dynamic>>[];
        for (final msg in messages) {
          final box = await CryptoService.encrypt(msg['body'] as String);
          encrypted.add({
            'smsId': msg['smsId'],
            'sender': msg['sender'],
            'encryptedBody': box['ciphertext'],
            'iv': box['iv'],
            'authTag': box['authTag'],
            'messageDate': msg['messageDate'],
            'simSlot': msg['simSlot'],
            'isRead': msg['isRead'],
          });
        }
        await ApiClient.uploadSmsBatch(
          deviceId: deviceId,
          triggerSource: 'AUTO_REALTIME_PUSH',
          messages: encrypted,
        );
      },
    );

    if (count > 0) {
      await SMSService.reportAutoSync(count);
      await SMSService.showNotification(
        title: '⚡ SMS Auto-Forwarded',
        body: 'Forwarded $count message${count == 1 ? '' : 's'} to Gateway.',
      );
    }
  }

  /// Uploads everything after [start], oldest first. The cursor only moves once the server
  /// has accepted a batch, so a failure at any point is picked up again by the next run.
  static Future<int> uploadPending({
    required SmsCursor start,
    required Future<List<Map<String, dynamic>>> Function(SmsCursor after, int limit) fetch,
    required Future<void> Function(List<Map<String, dynamic>> messages) upload,
    required Future<void> Function(SmsCursor cursor) saveCursor,
  }) async {
    var cursor = start;
    var uploaded = 0;
    while (true) {
      final batch = await fetch(cursor, batchSize);
      if (batch.isEmpty) return uploaded;

      // The server rejects empty text, which would otherwise block the queue forever
      final valid = batch
          .where((m) =>
              (m['body'] as String? ?? '').isNotEmpty &&
              (m['sender'] as String? ?? '').isNotEmpty)
          .toList();
      if (valid.isNotEmpty) {
        try {
          await upload(valid);
          uploaded += valid.length;
        } on DioException catch (e) {
          if (e.response?.statusCode != 400) rethrow;
          // One bad message must not hold back the others
          for (final msg in valid) {
            try {
              await upload([msg]);
              uploaded++;
            } on DioException catch (e) {
              if (e.response?.statusCode != 400) rethrow;
              debugPrint('Auto-sync skipped an SMS the server rejected');
            }
          }
        }
      }

      cursor = SmsCursor(batch.last['messageDate'] as int, batch.last['smsId'] as int);
      await saveCursor(cursor);
    }
  }

  static Future<Map<String, dynamic>> _heartbeat(String deviceId) async {
    int? battery;
    String? fcmToken;
    try {
      battery = await Battery().batteryLevel;
    } catch (_) {}
    try {
      // Keeps web requests working if Google changed the push token while the app was closed
      await Firebase.initializeApp();
      fcmToken = await FirebaseMessaging.instance
          .getToken()
          .timeout(const Duration(seconds: 15));
    } catch (_) {}
    return ApiClient.heartbeat(
        deviceId: deviceId, batteryLevel: battery, fcmToken: fcmToken);
  }
}
