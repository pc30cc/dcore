package app.core.push.news

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.core.appGraph
import app.core.net.anyNetwork
import java.util.concurrent.TimeUnit

/**
 * Asks for this phone's news with the app closed: one small request at the
 * server's pace (every 15 minutes at the most), only with a network (also one
 * over which Google cannot be reached), whenever the phone is awake for it
 * anyway. It holds nothing open and does nothing while somebody looks at the
 * app.
 */
class NewsCheckWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result = when (val answer = applicationContext.appGraph.push.news.check()) {
        is NewsAnswer.Later ->
            // A server that asked for a longer pause gets it: the next turn is soon enough.
            if (runAttemptCount < RETRIES && (answer.seconds ?: 0) <= BACKOFF_SECONDS) Result.retry() else Result.success()
        else -> Result.success()
    }

    companion object {
        /** A fixed neutral name: never derived from the brand. */
        const val NAME = "news-check"
        private const val RETRIES = 2
        private const val BACKOFF_SECONDS = 60L

        /** From one [seconds] on, every [seconds]. [changed]: the pace is another than the one the phone was given last. */
        fun schedule(context: Context, seconds: Long, changed: Boolean) {
            val request = PeriodicWorkRequestBuilder<NewsCheckWorker>(seconds, TimeUnit.SECONDS)
                .setInitialDelay(seconds, TimeUnit.SECONDS)
                // A phone older than Android 9 runs it without one too: it asks nothing then ([NewsWatch.check]).
                .setConstraints(anyNetwork(before = NetworkType.NOT_REQUIRED))
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_SECONDS, TimeUnit.SECONDS)
                .build()
            runCatching {
                WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                    NAME,
                    if (changed) ExistingPeriodicWorkPolicy.UPDATE else ExistingPeriodicWorkPolicy.KEEP,
                    request,
                )
            }
        }

        fun cancel(context: Context) {
            runCatching { WorkManager.getInstance(context).cancelUniqueWork(NAME) }
        }
    }
}
