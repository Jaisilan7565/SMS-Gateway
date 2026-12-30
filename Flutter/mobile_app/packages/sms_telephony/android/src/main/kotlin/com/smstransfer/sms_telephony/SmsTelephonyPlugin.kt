package com.smstransfer.sms_telephony

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.provider.Telephony
import android.telephony.SubscriptionInfo
import android.telephony.SubscriptionManager
import android.util.Log
import androidx.annotation.NonNull
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

class SmsTelephonyPlugin: FlutterPlugin, MethodChannel.MethodCallHandler {
    private var channel: MethodChannel? = null
    private var appContext: Context? = null
    private val CHANNEL_NAME = "com.smstransfer.sms/telephony"

    companion object {
        private const val TAG = "SMSGatewayPlugin"
        private const val NOTIF_CHANNEL_ID = "sms_gateway_sync"
        private val instances = mutableSetOf<SmsTelephonyPlugin>()

        fun createNotificationChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val channel = NotificationChannel(
                    NOTIF_CHANNEL_ID,
                    "SMS Gateway Sync",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Notifications for SMS Gateway synchronization events"
                    enableVibration(true)
                    setShowBadge(true)
                }
                val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                manager?.createNotificationChannel(channel)
            }
        }

        fun buildNotification(context: Context, title: String, body: String): Notification {
            createNotificationChannel(context)
            val iconRes = context.resources.getIdentifier("ic_notification", "drawable", context.packageName).takeIf { it != 0 }
                ?: android.R.drawable.stat_notify_sync
            return NotificationCompat.Builder(context, NOTIF_CHANNEL_ID)
                .setSmallIcon(iconRes)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .build()
        }
    }

    override fun onAttachedToEngine(@NonNull flutterPluginBinding: FlutterPlugin.FlutterPluginBinding) {
        val context = flutterPluginBinding.applicationContext
        appContext = context
        channel = MethodChannel(flutterPluginBinding.binaryMessenger, CHANNEL_NAME)
        channel?.setMethodCallHandler(this)
        createNotificationChannel(context)
        instances.add(this)
        Log.i(TAG, "SmsTelephonyPlugin attached to engine (background or foreground)")
    }

    override fun onDetachedFromEngine(@NonNull binding: FlutterPlugin.FlutterPluginBinding) {
        channel?.setMethodCallHandler(null)
        channel = null
        instances.remove(this)
        appContext = null
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        val context = appContext ?: run {
            result.error("NO_CONTEXT", "Application context is null", null)
            return
        }

        when (call.method) {
            "getMessages" -> {
                val limit = call.argument<Int>("limit") ?: 100
                val dateFrom = call.argument<Long>("dateFrom")
                val dateTo = call.argument<Long>("dateTo")

                // Check READ_SMS permission natively without needing an Activity!
                val permCheck = ContextCompat.checkSelfPermission(context, Manifest.permission.READ_SMS)
                if (permCheck != PackageManager.PERMISSION_GRANTED) {
                    Log.w(TAG, "READ_SMS permission not granted on device")
                    result.error("PERMISSION_DENIED", "READ_SMS permission is not granted on this device", null)
                    return
                }

                try {
                    val messages = readSms(context, limit, dateFrom, dateTo)
                    Log.i(TAG, "readSms returning ${messages.size} records")
                    result.success(messages)
                } catch (e: Exception) {
                    Log.e(TAG, "Error in getMessages: ${e.message}", e)
                    result.error("SMS_QUERY_ERROR", e.localizedMessage, null)
                }
            }
            "getSimSlots" -> {
                try {
                    val simSlots = getActiveSimSlots(context)
                    result.success(simSlots)
                } catch (e: Exception) {
                    result.error("SIM_QUERY_ERROR", e.localizedMessage, null)
                }
            }
            "showNotification" -> {
                val title = call.argument<String>("title") ?: "⚡ SMS Gateway Sync"
                val body = call.argument<String>("body") ?: "Syncing SMS messages..."
                try {
                    showLocalNotification(context, title, body)
                    result.success(true)
                } catch (e: Exception) {
                    result.error("NOTIF_ERROR", e.localizedMessage, null)
                }
            }
            "getMessagesAfter" -> {
                val permCheck = ContextCompat.checkSelfPermission(context, Manifest.permission.READ_SMS)
                if (permCheck != PackageManager.PERMISSION_GRANTED) {
                    result.error("PERMISSION_DENIED", "READ_SMS permission is not granted on this device", null)
                    return
                }
                val date = call.argument<Number>("date")!!.toLong()
                val id = call.argument<Number>("id")!!.toLong()
                val limit = call.argument<Int>("limit") ?: 100
                try {
                    result.success(querySmsAfter(context, date, id, limit))
                } catch (e: Exception) {
                    result.error("SMS_QUERY_ERROR", e.localizedMessage, null)
                }
            }
            "enableAutoSync" -> {
                AutoSyncWorker.enable(context)
                result.success(null)
            }
            "disableAutoSync" -> {
                AutoSyncWorker.disable(context)
                result.success(null)
            }
            "syncNow" -> {
                AutoSyncWorker.syncNow(context)
                result.success(null)
            }
            "getSyncCursor" -> result.success(AutoSyncWorker.getCursor(context))
            "saveSyncCursor" -> {
                AutoSyncWorker.saveCursor(
                    context,
                    call.argument<Number>("date")!!.toLong(),
                    call.argument<Number>("id")!!.toLong()
                )
                result.success(null)
            }
            "reportAutoSync" -> {
                // Tell the open app screen, which runs in a different engine
                instances.filter { it !== this }.forEach {
                    it.channel?.invokeMethod("onAutoSync", call.argument<Int>("count"))
                }
                result.success(null)
            }
            else -> {
                result.notImplemented()
            }
        }
    }

    private fun showLocalNotification(context: Context, title: String, body: String) {
        val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        notificationManager.notify(1001, buildNotification(context, title, body))
    }

    private fun getActiveSimSlots(context: Context): Map<String, Any> {
        val result = mutableMapOf<String, Any>()
        val sim1 = mutableMapOf<String, Any>("carrier" to "Not detected", "slotIndex" to 0)
        val sim2 = mutableMapOf<String, Any>("carrier" to "Not detected", "slotIndex" to 1)

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP_MR1) {
                val subscriptionManager = context.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE) as? SubscriptionManager
                val activeList: List<SubscriptionInfo>? = subscriptionManager?.activeSubscriptionInfoList

                if (activeList != null) {
                    for (info in activeList) {
                        val carrierName = info.displayName?.toString() ?: info.carrierName?.toString() ?: "Carrier"
                        if (info.simSlotIndex == 0) {
                            sim1["carrier"] = carrierName
                            sim1["subId"] = info.subscriptionId
                        } else if (info.simSlotIndex == 1) {
                            sim2["carrier"] = carrierName
                            sim2["subId"] = info.subscriptionId
                        }
                    }
                }
            }
        } catch (_: Exception) {}

        result["sim1"] = sim1
        result["sim2"] = sim2
        return result
    }

    private fun readSms(context: Context, limit: Int, dateFrom: Long?, dateTo: Long?): List<Map<String, Any>> {
        var messages = querySmsFromUri(context, Telephony.Sms.Inbox.CONTENT_URI, limit, dateFrom, dateTo)
        if (messages.isEmpty()) {
            Log.d(TAG, "Telephony.Sms.Inbox returned 0 messages, trying Telephony.Sms.CONTENT_URI...")
            messages = querySmsFromUri(context, Telephony.Sms.CONTENT_URI, limit, dateFrom, dateTo)
        }
        return messages
    }

    private fun querySmsFromUri(context: Context, uri: Uri, limit: Int, dateFrom: Long?, dateTo: Long?): List<Map<String, Any>> {
        val selectionParts = mutableListOf<String>()
        val selectionArgs = mutableListOf<String>()

        if (dateFrom != null && dateFrom > 0) {
            selectionParts.add("${Telephony.Sms.DATE} > ?")
            selectionArgs.add(dateFrom.toString())
        }

        if (dateTo != null && dateTo > 0) {
            selectionParts.add("${Telephony.Sms.DATE} <= ?")
            selectionArgs.add(dateTo.toString())
        }

        val selection = if (selectionParts.isNotEmpty()) selectionParts.joinToString(" AND ") else null
        val args = if (selectionArgs.isNotEmpty()) selectionArgs.toTypedArray() else null
        return querySms(context, uri, limit, selection, args, "${Telephony.Sms.DATE} DESC")
    }

    /** Inbox messages that come after the given one, oldest first. */
    private fun querySmsAfter(context: Context, date: Long, id: Long, limit: Int): List<Map<String, Any>> {
        val d = Telephony.Sms.DATE
        val i = Telephony.Sms._ID
        return querySms(
            context, Telephony.Sms.Inbox.CONTENT_URI, limit,
            "($d > ? OR ($d = ? AND $i > ?))",
            arrayOf(date.toString(), date.toString(), id.toString()),
            "$d ASC, $i ASC"
        )
    }

    private fun querySms(
        context: Context, uri: Uri, limit: Int, selection: String?, args: Array<String>?, sortOrder: String
    ): List<Map<String, Any>> {
        val messages = mutableListOf<Map<String, Any>>()
        val projection = arrayOf(
            Telephony.Sms._ID,
            Telephony.Sms.ADDRESS,
            Telephony.Sms.BODY,
            Telephony.Sms.DATE,
            Telephony.Sms.READ
        )

        var cursor: Cursor? = null
        try {
            cursor = context.contentResolver.query(uri, projection, selection, args, sortOrder)
            Log.d(TAG, "Querying $uri cursor count: ${cursor?.count ?: 0}")

            if (cursor != null && cursor.moveToFirst()) {
                val addressIdx = cursor.getColumnIndex(Telephony.Sms.ADDRESS)
                val bodyIdx = cursor.getColumnIndex(Telephony.Sms.BODY)
                val dateIdx = cursor.getColumnIndex(Telephony.Sms.DATE)
                val readIdx = cursor.getColumnIndex(Telephony.Sms.READ)
                val idIdx = cursor.getColumnIndex(Telephony.Sms._ID)

                val subIdIdx = try {
                    cursor.getColumnIndex("sub_id").takeIf { it != -1 }
                        ?: cursor.getColumnIndex("subscription_id").takeIf { it != -1 }
                        ?: cursor.getColumnIndex("sim_id")
                } catch (_: Exception) { -1 }

                do {
                    val address = if (addressIdx != -1) cursor.getString(addressIdx) ?: "UNKNOWN" else "UNKNOWN"
                    val body = if (bodyIdx != -1) cursor.getString(bodyIdx) ?: "" else ""
                    val date = if (dateIdx != -1) cursor.getLong(dateIdx) else System.currentTimeMillis()
                    val read = if (readIdx != -1) cursor.getInt(readIdx) == 1 else false
                    val smsId = if (idIdx != -1) cursor.getLong(idIdx) else -1L
                    val subId = if (subIdIdx != -1) {
                        try { cursor.getInt(subIdIdx) } catch (_: Exception) { -1 }
                    } else -1

                    val simSlot = when (subId) {
                        0 -> "SIM 1"
                        1 -> "SIM 2"
                        else -> if (subId > 1) "SIM 2" else "SIM 1"
                    }

                    val msgMap = mapOf(
                        "smsId" to smsId,
                        "sender" to address,
                        "body" to body,
                        "messageDate" to date,
                        "isRead" to read,
                        "simSlot" to simSlot
                    )
                    messages.add(msgMap)

                    if (messages.size >= limit) {
                        break
                    }
                } while (cursor.moveToNext())
            }
        } finally {
            cursor?.close()
        }

        return messages
    }
}
