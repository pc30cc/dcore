package app.core

import android.app.Application
import android.content.Context
import androidx.work.Configuration
import app.core.crash.Crashes
import app.core.push.PushChannels
import app.core.push.PushConfig

/**
 * The process. [onCreate] does only what must exist before anything else can
 * run, and nothing that costs a cold start: the Firebase app a push is
 * delivered through (no network, no token), and the notification channels a
 * background push is drawn in. The graph is built the first time something
 * asks for it.
 *
 * WorkManager is started on demand from [workManagerConfiguration] instead
 * of by its content provider at every launch (see the manifest).
 */
class CoreApp : Application(), Configuration.Provider {
    val graph: AppGraph by lazy { AppGraph(this) }

    /** Writes a crash down and sends it at the next start (crash/). */
    lateinit var crashes: Crashes
        private set

    /** Before anything else of the app, its content providers included: whatever comes after this line may be what crashes. */
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        crashes = Crashes.of(this).also { it.begin() }
    }

    override fun onCreate() {
        super.onCreate()
        PushConfig.initialize(this)
        PushChannels.ensure(this)
        crashes.started()
    }

    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder().setMinimumLoggingLevel(android.util.Log.WARN).build()
}
