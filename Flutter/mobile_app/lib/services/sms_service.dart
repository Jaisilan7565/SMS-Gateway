import 'package:flutter/services.dart';
import 'package:permission_handler/permission_handler.dart';
import 'auto_sync_service.dart';

class SMSService {
  static const MethodChannel _channel = MethodChannel('com.smstransfer.sms/telephony');

  /// Requests Android runtime SMS and Phone permissions
  static Future<bool> requestPermissions() async {
    final smsStatus = await Permission.sms.request();
    await Permission.phone.request();
    // Battery optimization is a common reason for Android to stop background uploads
    if (!await Permission.ignoreBatteryOptimizations.isGranted) {
      await Permission.ignoreBatteryOptimizations.request();
    }
    return smsStatus.isGranted;
  }

  /// Checks if SMS permission is granted
  static Future<bool> hasPermission() async {
    return await Permission.sms.isGranted;
  }

  /// Reads SMS messages from native Android Telephony ContentProvider
  /// Safe to call in both background isolates and foreground UI!
  static Future<List<Map<String, dynamic>>> queryInbox({
    int limit = 100,
    int? dateFrom,
    int? dateTo,
  }) async {
    final result = await _channel.invokeMethod<List<dynamic>>('getMessages', {
      'limit': limit,
      'dateFrom': dateFrom,
      'dateTo': dateTo,
    });

    if (result == null) return [];

    return result.map((item) => Map<String, dynamic>.from(item as Map)).toList();
  }

  /// Displays a local Android system notification via MethodChannel
  static Future<void> showNotification({required String title, required String body}) async {
    try {
      await _channel.invokeMethod('showNotification', {
        'title': title,
        'body': body,
      });
    } catch (_) {}
  }

  /// Detects active SIM cards and carrier display names
  static Future<Map<String, dynamic>> getSimSlots() async {
    try {
      final result = await _channel.invokeMethod<Map<dynamic, dynamic>>('getSimSlots');
      if (result == null) return {};
      return Map<String, dynamic>.from(result);
    } catch (_) {
      return {
        'sim1': {'carrier': 'Not detected', 'slotIndex': 0},
        'sim2': {'carrier': 'Not detected', 'slotIndex': 1},
      };
    }
  }

  /// Turns on background uploads and sends anything the server is missing
  static Future<void> enableAutoSync() => _channel.invokeMethod('enableAutoSync');

  static Future<void> disableAutoSync() => _channel.invokeMethod('disableAutoSync');

  /// Schedules a background upload that retries until it succeeds
  static Future<void> syncNow() => _channel.invokeMethod('syncNow');

  /// Notifies the open app screen when a background upload finishes
  static void listenToAutoSync(void Function(int count) onSynced) {
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'onAutoSync') onSynced(call.arguments as int);
    });
  }

  static Future<void> reportAutoSync(int count) =>
      _channel.invokeMethod('reportAutoSync', {'count': count});

  static Future<SmsCursor?> getSyncCursor() async {
    final c = await _channel.invokeMapMethod<String, int>('getSyncCursor');
    return c == null ? null : SmsCursor(c['date']!, c['id']!);
  }

  static Future<void> saveSyncCursor(SmsCursor cursor) =>
      _channel.invokeMethod('saveSyncCursor', {'date': cursor.date, 'id': cursor.id});

  /// Inbox messages after [after], oldest first
  static Future<List<Map<String, dynamic>>> queryInboxAfter(SmsCursor after, int limit) async {
    final result = await _channel.invokeMethod<List<dynamic>>('getMessagesAfter', {
      'date': after.date,
      'id': after.id,
      'limit': limit,
    });
    return (result ?? []).map((item) => Map<String, dynamic>.from(item as Map)).toList();
  }
}
