package com.smstransfer.sms_telephony

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import android.util.Log

/**
 * High-priority BroadcastReceiver listening for android.provider.Telephony.SMS_RECEIVED
 * Schedules a background upload; works even when the app is closed.
 */
class SmsReceiver : BroadcastReceiver() {
    companion object {
        private const val TAG = "SMSGatewayReceiver"
    }

    override fun onReceive(context: Context?, intent: Intent?) {
        if (context == null || intent == null) return
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return

        // The background job reads the message from the inbox, so the uploaded copy is identical
        // to the one a web request would upload and is never stored twice.
        Log.i(TAG, "Incoming SMS: scheduling upload")
        AutoSyncWorker.syncNow(context.applicationContext)
    }
}
