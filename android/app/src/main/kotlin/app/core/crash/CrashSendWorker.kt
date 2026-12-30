package app.core.crash

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.core.CoreApp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit

/** Sends the crash reports that found no network at the start, once there is one. */
class CrashSendWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val crashes = (applicationContext as? CoreApp)?.crashes ?: return Result.success()
        val done = withContext(Dispatchers.IO) { crashes.sendWaiting() }
        // Given up here, they wait for the app's next start.
        return if (done || runAttemptCount >= RETRIES) Result.success() else Result.retry()
    }

    companion object {
        /** A fixed neutral name: never derived from the brand. */
        private const val NAME = "crash-reports"
        private const val RETRIES = 5

        fun enqueue(context: Context) {
            val request = OneTimeWorkRequestBuilder<CrashSendWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
                .build()
            runCatching { WorkManager.getInstance(context).enqueueUniqueWork(NAME, ExistingWorkPolicy.KEEP, request) }
        }
    }
}
