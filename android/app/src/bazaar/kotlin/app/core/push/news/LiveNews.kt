package app.core.push.news

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import app.core.MainActivity
import app.core.R
import app.core.appGraph
import app.core.common.Diag
import app.core.i18n.AppLanguage
import app.core.i18n.AppLocales
import app.core.i18n.brandString
import app.core.model.NewsMode
import app.core.push.PushChannels
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/**
 * «همیشه خبرم کن» in the Cafe Bazaar build: the service that keeps the quiet
 * connection while the app is closed ([NewsConnectionService]), started and
 * stopped.
 */
object LiveNews {
    const val OFFERED = true

    /** The service stands in this process, and has not been told to go. */
    @Volatile internal var running = false

    /** The language its notification is written in. */
    @Volatile internal var language: AppLanguage? = null

    /**
     * Free when it runs already; where the app has another language by now,
     * its notification is written anew. Android lets a service start plainly
     * while the app is in front; from the background only in a few moments
     * (the phone's start, an update, an app the battery saver leaves alone),
     * and then as one that shows itself at once. Refused, it waits for the
     * app to be opened: the background questions go on meanwhile.
     */
    fun start(context: Context) {
        if (running && language == AppLocales.current(context)) return
        val intent = Intent(context, NewsConnectionService::class.java)
        val inFront = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
        runCatching { if (inFront) context.startService(intent) else ContextCompat.startForegroundService(context, intent) }
            .onFailure { Diag.Android.info(AREA, "the connection may not start now: ${it.javaClass.simpleName}") }
    }

    fun stop(context: Context) {
        if (!running) return
        // It goes a moment later: asked for again until then, it is another one that starts.
        running = false
        runCatching { context.stopService(Intent(context, NewsConnectionService::class.java)) }
    }

    /** Whether the phone's battery saver may end the connection while nobody looks at the app. */
    fun mayBeEnded(context: Context): Boolean =
        context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == false

    /** The phone's own question whether it may leave the app out of its battery saver; on a phone without it the list of those it leaves out, or the app's page. */
    @SuppressLint("BatteryLife") // Asked once, after the person chose to be told at once; what they answer is theirs.
    fun askToBeSpared(context: Context) {
        val own = Uri.fromParts("package", context.packageName, null)
        listOf(
            Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, own),
            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, own),
        ).firstOrNull { runCatching { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess }
    }

    internal const val AREA = "News"
}

/**
 * Keeps the quiet connection ([QuietConnection]) open while nobody looks at
 * the app, for whoever asked to hear at once. Android ends the connections of
 * an app that is not on screen; a service that shows a notification may keep
 * one. It is typed `specialUse`, with the reason in the manifest.
 *
 * The notification is as small as Android allows: silent, in a channel of its
 * own, never on a locked screen, and it says nothing about anybody. Its one
 * button turns the choice off.
 *
 * It lives as long as the choice, the panel's switch and the session
 * ([NewsWatch.stayConnected]). Sticky: a phone that ends the process for want
 * of memory brings it back.
 */
class NewsConnectionService : Service() {

    private val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Default + CoroutineExceptionHandler { _, e ->
            Diag.Android.warn(LiveNews.AREA, "the connection ended: ${e.javaClass.simpleName}")
            stopSelf()
        },
    )
    private val wakefulness by lazy { PhoneWakefulness(this) }
    private var keeping: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        LiveNews.running = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Before anything else, whatever it was started for: one started from the background has seconds to show itself.
        if (!showItself()) {
            stopSelf()
            return START_NOT_STICKY
        }
        val push = appGraph.push
        if (intent?.action == ACTION_OFF) {
            // The answer to it stops this service; what the server is told outlives it.
            appGraph.appScope.launch { push.news.choose(always = false) }
            return START_NOT_STICKY
        }
        if (keeping == null) {
            keeping = scope.launch {
                push.news.stayConnected(push.quietConnection(wakefulness), line())
                stopSelf()
            }
        }
        return START_STICKY
    }

    /** The network to be connected over: none while somebody looks at the app, which has a connection of its own then. */
    private fun line() = combine(ProcessLifecycleOwner.get().lifecycle.currentStateFlow, network()) { app, network ->
        network.takeUnless { app.isAtLeast(Lifecycle.State.STARTED) }
    }

    override fun onDestroy() {
        LiveNews.running = false
        scope.cancel()
        wakefulness.release()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    private fun showItself(): Boolean {
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        return runCatching { ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), type) }
            .onFailure { Diag.Android.info(LiveNews.AREA, "the connection may not show itself: ${it.javaClass.simpleName}") }
            .isSuccess
    }

    private fun notification(): Notification {
        LiveNews.language = AppLocales.current(this)
        val text = AppLocales.wrap(this)
        ensureChannel(text)
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                action = Intent.ACTION_MAIN
                addCategory(Intent.CATEGORY_LAUNCHER)
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val off = PendingIntent.getService(
            this,
            0,
            Intent(this, NewsConnectionService::class.java).setAction(ACTION_OFF),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, PushChannels.CONNECTION)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setColor(ContextCompat.getColor(this, R.color.brand_primary))
            .setContentTitle(text.brandString(R.string.push_live_title))
            .setContentText(text.brandString(R.string.push_live_body))
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setLocalOnly(true)
            .setContentIntent(open)
            .addAction(0, text.brandString(R.string.push_live_off), off)
            .build()
    }

    /** The channel, made with the first connection: a phone that never keeps one has no such line in its settings. */
    private fun ensureChannel(text: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(PushChannels.CONNECTION, text.brandString(R.string.push_channel_connection), NotificationManager.IMPORTANCE_LOW).apply {
            description = text.brandString(R.string.push_channel_connection_about)
            lockscreenVisibility = Notification.VISIBILITY_SECRET
            setSound(null, null)
            enableVibration(false)
            setShowBadge(false)
        }
        runCatching { getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel) }
    }

    /** Awake for as long as a question takes, and never longer than a few seconds. */
    private class PhoneWakefulness(context: Context) : Wakefulness {
        private val lock = context.getSystemService(PowerManager::class.java)
            ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "app:news")
            ?.apply { setReferenceCounted(false) }

        override fun hold() {
            runCatching { lock?.acquire(LONGEST_MS) }
        }

        override fun release() {
            runCatching { if (lock?.isHeld == true) lock.release() }
        }

        private companion object {
            const val LONGEST_MS = 15_000L
        }
    }

    companion object {
        const val ACTION_OFF = "app.core.action.NEWS_OFF"

        /** Fixed: one connection, one notification. */
        const val NOTIFICATION_ID = 0x7e35
    }
}

/** The phone was started, or the app updated: the quiet connection stands again, where the person asked for it. */
class NewsStartReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        // The choice is read alone: a phone without it loads nothing of the app for this.
        if (!NewsMemory.of(context).always) return
        if (context.appGraph.push.news.mode() == NewsMode.Live) LiveNews.start(context)
    }
}
