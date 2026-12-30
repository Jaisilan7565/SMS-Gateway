package com.smstransfer.sms_telephony

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.concurrent.futures.CallbackToFutureAdapter
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.ListenableWorker
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.google.common.util.concurrent.ListenableFuture
import io.flutter.FlutterInjector
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.dart.DartExecutor
import io.flutter.plugin.common.MethodChannel
import java.util.concurrent.TimeUnit

/**
 * Uploads new inbox SMS without needing the app UI to be open.
 * Runs the Dart `autoSyncDispatcher` in a headless engine; WorkManager persists the job
 * across process death and reboots, waits for a network, and retries with backoff.
 */
class AutoSyncWorker(context: Context, params: WorkerParameters) : ListenableWorker(context, params) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var engine: FlutterEngine? = null
    private var completer: CallbackToFutureAdapter.Completer<Result>? = null
    private val timeout = Runnable { finish(Result.retry()) }

    // Called on the main thread, as FlutterEngine requires
    override fun startWork(): ListenableFuture<Result> = CallbackToFutureAdapter.getFuture { c ->
        completer = c
        try {
            val loader = FlutterInjector.instance().flutterLoader()
            loader.startInitialization(applicationContext)
            loader.ensureInitializationComplete(applicationContext, null)

            val newEngine = FlutterEngine(applicationContext)
            engine = newEngine
            MethodChannel(newEngine.dartExecutor.binaryMessenger, WORKER_CHANNEL)
                .setMethodCallHandler { call, result ->
                    if (call.method == "finished") {
                        result.success(null)
                        val retry = call.argument<Boolean>("retry") ?: false
                        // Let the reply go out before the engine is destroyed
                        mainHandler.post { finish(if (retry) Result.retry() else Result.success()) }
                    } else {
                        result.notImplemented()
                    }
                }
            newEngine.dartExecutor.executeDartEntrypoint(
                DartExecutor.DartEntrypoint(loader.findAppBundlePath(), DART_LIBRARY, DART_FUNCTION)
            )
            mainHandler.postDelayed(timeout, TimeUnit.MINUTES.toMillis(9))
        } catch (e: Exception) {
            Log.e(TAG, "Could not start auto-sync: ${e.message}", e)
            finish(Result.retry())
        }
        "AutoSyncWorker"
    }

    override fun onStopped() {
        mainHandler.post { finish(Result.retry()) }
    }

    // Used only for expedited work on Android 11 and below
    override fun getForegroundInfoAsync(): ListenableFuture<ForegroundInfo> =
        CallbackToFutureAdapter.getFuture { c ->
            val notification = SmsTelephonyPlugin.buildNotification(
                applicationContext, "SMS Gateway Sync", "Uploading new SMS..."
            )
            c.set(ForegroundInfo(FOREGROUND_NOTIF_ID, notification))
            "AutoSyncForegroundInfo"
        }

    private fun finish(result: Result) {
        mainHandler.removeCallbacks(timeout)
        completer?.set(result)
        completer = null
        engine?.destroy()
        engine = null
    }

    companion object {
        private const val TAG = "SMSGatewayAutoSync"
        private const val WORKER_CHANNEL = "com.smstransfer.sms/worker"
        private const val DART_LIBRARY = "package:mobile_app/services/auto_sync_service.dart"
        private const val DART_FUNCTION = "autoSyncDispatcher"
        private const val FOREGROUND_NOTIF_ID = 1002
        private const val NOW_WORK = "sms_auto_sync_now"
        private const val PERIODIC_WORK = "sms_auto_sync_periodic"

        private const val PREFS = "sms_gateway_prefs"
        private const val KEY_ENABLED = "auto_sync_enabled"
        private const val KEY_DATE = "auto_sync_date"
        private const val KEY_ID = "auto_sync_id"

        private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

        private val networkRequired =
            Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        /** Turns auto-sync on (user is signed in) and uploads any backlog. */
        fun enable(context: Context) {
            // The old plaintext queue is obsolete: the inbox itself is now the queue
            prefs(context).edit().putBoolean(KEY_ENABLED, true).remove("pending_sms_json").apply()
            val periodic = PeriodicWorkRequest.Builder(AutoSyncWorker::class.java, 15, TimeUnit.MINUTES)
                .setInitialDelay(15, TimeUnit.MINUTES) // syncNow below covers the first run
                .setConstraints(networkRequired)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork(PERIODIC_WORK, ExistingPeriodicWorkPolicy.KEEP, periodic)
            syncNow(context)
        }

        /** Turns auto-sync off and forgets the position (user signed out). */
        fun disable(context: Context) {
            prefs(context).edit().remove(KEY_ENABLED).remove(KEY_DATE).remove(KEY_ID).commit()
            WorkManager.getInstance(context).cancelUniqueWork(NOW_WORK)
            WorkManager.getInstance(context).cancelUniqueWork(PERIODIC_WORK)
        }

        fun syncNow(context: Context) {
            if (!prefs(context).getBoolean(KEY_ENABLED, false)) return
            val work = OneTimeWorkRequest.Builder(AutoSyncWorker::class.java)
                .setConstraints(networkRequired)
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            // REPLACE restarts a run in progress so a newer SMS is never missed; the server
            // ignores anything that gets uploaded twice.
            WorkManager.getInstance(context)
                .enqueueUniqueWork(NOW_WORK, ExistingWorkPolicy.REPLACE, work)
        }

        /** Last SMS confirmed by the server, or null when not known yet. */
        fun getCursor(context: Context): Map<String, Long>? {
            val p = prefs(context)
            if (!p.contains(KEY_DATE)) return null
            return mapOf("date" to p.getLong(KEY_DATE, 0), "id" to p.getLong(KEY_ID, 0))
        }

        @Synchronized
        fun saveCursor(context: Context, date: Long, id: Long) {
            val p = prefs(context)
            if (!p.getBoolean(KEY_ENABLED, false)) return
            val oldDate = p.getLong(KEY_DATE, -1)
            // Two runs may overlap: never move backwards
            if (date < oldDate || (date == oldDate && id <= p.getLong(KEY_ID, -1))) return
            p.edit().putLong(KEY_DATE, date).putLong(KEY_ID, id).commit()
        }
    }
}
