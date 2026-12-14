package app.core.feature.safety

import android.Manifest
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import app.core.MainActivity
import app.core.R
import app.core.appGraph
import app.core.i18n.brandString
import app.core.i18n.runtimeAppName
import app.core.model.Id
import app.core.push.OpenTargets
import app.core.push.PushChannels
import java.time.Duration
import java.util.concurrent.TimeUnit

/** Check-ins on WorkManager: one unique job per conversation, all under one tag so sign-out cancels them together. */
class WorkCheckInScheduler(private val context: Context) : CheckInScheduler {
    override fun schedule(checkIn: CheckIn, delay: Duration) {
        val request = OneTimeWorkRequestBuilder<SafetyCheckInWorker>()
            .setInitialDelay(delay.toMillis(), TimeUnit.MILLISECONDS)
            .setInputData(workDataOf(SafetyCheckInWorker.KEY_CONVERSATION to checkIn.conversationId))
            .addTag(TAG)
            .build()
        runCatching { WorkManager.getInstance(context).enqueueUniqueWork(name(checkIn.conversationId), ExistingWorkPolicy.REPLACE, request) }
    }

    override fun cancel(conversationId: Id) {
        runCatching { WorkManager.getInstance(context).cancelUniqueWork(name(conversationId)) }
    }

    override fun cancelAll() {
        runCatching { WorkManager.getInstance(context).cancelAllWorkByTag(TAG) }
    }

    private companion object {
        /** Fixed neutral names: never derived from the brand. */
        const val TAG = "safety-checkin"
        fun name(conversationId: Id) = "$TAG:$conversationId"
    }
}

/** Due: the check-in leaves the list and its notification is shown. The name stays out of WorkManager's own records. */
class SafetyCheckInWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val conversationId = inputData.getString(KEY_CONVERSATION) ?: return Result.success()
        val due = applicationContext.appGraph.safetyCheckIns.fired(conversationId) ?: return Result.success()
        CheckInNotices.show(applicationContext, due)
        return Result.success()
    }

    companion object {
        const val KEY_CONVERSATION = "conversationId"
    }
}

/**
 * The check-in's notification: "How's your date with Sara?", private on the
 * lock screen (the public version names nobody). Tapping it opens the safety
 * page with the emergency numbers; «I'm OK» only clears it.
 */
object CheckInNotices {
    const val ACTION_OK = "app.core.action.SAFETY_OK"
    const val EXTRA_TAG = "tag"

    fun tag(conversationId: Id) = "safety:$conversationId"

    fun show(context: Context, checkIn: CheckIn) {
        val allowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        val manager = NotificationManagerCompat.from(context)
        if (!allowed || !manager.areNotificationsEnabled()) return
        val tag = tag(checkIn.conversationId)
        val open = PendingIntent.getActivity(
            context,
            tag.hashCode(),
            OpenTargets.safetyIntent(context),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val ok = PendingIntent.getBroadcast(
            context,
            tag.hashCode(),
            Intent(context, SafetyActionReceiver::class.java).setAction(ACTION_OK).putExtra(EXTRA_TAG, tag),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        fun builder() = NotificationCompat.Builder(context, PushChannels.SAFETY)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setColor(ContextCompat.getColor(context, R.color.brand_primary))
            .setAutoCancel(true)
            .setContentIntent(open)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
        val public = builder()
            .setContentTitle(runtimeAppName())
            .setContentText(context.brandString(R.string.safety_checkin_public))
            .build()
        val body = context.brandString(R.string.safety_checkin_body)
        val notification = builder()
            .setContentTitle(context.brandString(R.string.safety_checkin_title, checkIn.name))
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .addAction(0, context.brandString(R.string.safety_checkin_ok), ok)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(public)
            .build()
        try {
            manager.notify(tag, 0, notification)
        } catch (_: SecurityException) {
            // The permission was taken back between the check above and the post.
        }
    }
}

/** «I'm OK»: the reminder goes; nothing else happens and nobody is told. */
class SafetyActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != CheckInNotices.ACTION_OK) return
        val tag = intent.getStringExtra(CheckInNotices.EXTRA_TAG)?.takeIf { it.startsWith("safety:") } ?: return
        NotificationManagerCompat.from(context).cancel(tag, 0)
    }
}
