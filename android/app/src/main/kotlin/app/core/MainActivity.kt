package app.core

import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import kotlinx.coroutines.launch
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.brand.AppBrand
import app.core.controls.AppControls
import app.core.controls.LocalControls
import app.core.controls.rememberControls
import app.core.feature.call.CallActivityHooks
import app.core.feature.call.CallHost
import app.core.feature.call.ProvideCallsToChat
import app.core.feature.card.LocalDistanceUnit
import app.core.feature.card.LocalOwnProfile
import app.core.feature.hints.LocalOpeningQuestions
import app.core.i18n.AppLocales
import app.core.i18n.LocalAppName
import app.core.i18n.LocalTextOverrides
import app.core.media.LocalProfileVoice
import app.core.media.LocalVideoPlayers
import app.core.media.SharedPictures
import app.core.model.OwnProfile
import app.core.push.OpenTargets
import app.core.ui.nav.AppNavHost
import app.core.template.TemplateStore
import app.core.ui.components.LocalVerifiedBadges
import app.core.ui.season.LocalSeason
import app.core.ui.season.rememberSeason
import app.core.ui.theme.AppTheme
import app.core.ui.theme.ApplySystemBars
import app.core.ui.theme.LocalSystemBars
import app.core.ui.theme.SystemBarRequests
import app.core.ui.theme.Templates
import androidx.compose.runtime.getValue
import androidx.compose.runtime.withFrameNanos

/**
 * The one activity. Compose draws everything, edge to edge, with predictive
 * back (`enableOnBackInvokedCallback` in the manifest; Navigation 3 animates
 * the pop as the finger moves).
 */
class MainActivity : ComponentActivity() {

    /** Rings' taps, the call over the lock screen and picture-in-picture (feature/call). */
    private lateinit var calls: CallActivityHooks

    /** The app's language, applied before anything reads a resource. */
    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AppLocales.wrap(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // The window (and, from the next launch on Android 13+, the system
        // splash) in the template the last run drew, before the first frame.
        // The phone's dark mode first: a "system" choice follows it (a change recreates the activity).
        val templates = TemplateStore.get(this).apply { phoneNight(TemplateStore.isNight(this@MainActivity)) }
        val launchTemplate = templates.effective.value
        setTheme(launchTheme(launchTemplate))
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val graph = appGraph
        graph.config.start()
        // The template follows config.ui and sends a choice left pending.
        graph.templates.start(graph.config.config, graph.config.fresh)
        calls = CallActivityHooks(this, graph.calls) { graph.realtime }.also { it.onCreate(savedInstanceState) }
        if (savedInstanceState == null) openFrom(intent)
        val restored = savedInstanceState != null

        setContent {
            // What the first screen does not need waits until it is drawn.
            LaunchedEffect(graph) {
                repeat(FRAMES_FIRST) { withFrameNanos { } }
                startBehind(graph, restored)
            }
            val templateId by graph.templates.effective.collectAsStateWithLifecycle()
            val templateState by graph.templates.state.collectAsStateWithLifecycle()
            val followsPhone = templateState.followsPhone
            val template = remember(templateId) { Templates.of(templateId) }
            // The bar icons have one owner: the template's scheme (light
            // icons on a dark template, dark on a light one), unless a scene
            // or a call drawn over everything asks for its own.
            val bars = remember { SystemBarRequests() }
            ApplySystemBars(this, template, bars)
            // The next cold start's window and splash.
            LaunchedEffect(templateId, followsPhone) { rememberLaunchTemplate(templateId, followsPhone) }
            val config by graph.config.config.collectAsStateWithLifecycle()
            val appName = config?.appName?.takeIf { it.isNotBlank() } ?: AppBrand.appName
            // The panel's text overrides of that copy, used where they are in the language on screen.
            val overrides by graph.config.overrides.collectAsStateWithLifecycle()
            val distanceUnit by graph.distanceUnit.collectAsStateWithLifecycle()
            // The festival or the quiet day it is, by Tehran's calendar.
            val season = rememberSeason(config?.seasons.orEmpty(), graph.clock)
            // What the panel's control centre says about the app's order, buttons, pictures and ways.
            val builtControls by graph.config.builtControls.collectAsStateWithLifecycle()
            val controls = rememberControls(config?.controls, graph.clock, builtControls)
            // Taken over when the app is opened anew: nothing changes its way of moving while it moves.
            val effects = remember(controls.turn) { controls.now[AppControls.LookEffects] }

            // What open profiles compare interests with: the account's profile as stored on the phone.
            val ownProfile: suspend () -> OwnProfile? = remember(graph) { { graph.api.cachedMe()?.profile } }

            AppTheme(template, effects) {
                CompositionLocalProvider(
                    LocalAppGraph provides graph,
                    LocalAppName provides appName,
                    LocalTextOverrides provides overrides,
                    LocalSystemBars provides bars,
                    LocalDistanceUnit provides distanceUnit,
                    LocalSeason provides season,
                    LocalControls provides controls,
                    LocalProfileVoice provides graph.profileVoice,
                    LocalVideoPlayers provides graph.videoPlayers,
                    LocalOwnProfile provides ownProfile,
                    LocalVerifiedBadges provides (config?.verification?.enabled == true),
                    LocalOpeningQuestions provides graph.openingQuestions,
                ) {
                    Box(Modifier.fillMaxSize()) {
                        Surface(Modifier.fillMaxSize()) {
                            // The conversations' call buttons and call-back lines.
                            ProvideCallsToChat { AppNavHost(config = config) }
                        }
                        // Over everything, so a call survives every navigation.
                        CallHost(calls)
                    }
                }
            }
        }
    }

    /** Everything that works behind the screens; each starts once, however often the activity does. [restored]: the screens that were open come back. */
    private fun startBehind(graph: AppGraph, restored: Boolean) {
        // The origins list is checked alongside the config, and dead lines are closed.
        graph.startNetwork()
        // Whether crash reports are kept, and how many go out a day, is the panel's word.
        (application as CoreApp).crashes.follow(graph.config.config, graph.appScope)
        // Realtime follows the app to the front and the account in; push
        // registers the device for whoever signs in.
        graph.chat.start()
        graph.push.start(graph.auth, graph.config.config)
        // Swipes the last launch did not get to send; the saved cards come along.
        graph.deck.resume()
        // The store's install referrer (Play), once per install: an invite link followed to the store.
        graph.appScope.launch { graph.referrals.readInstallReferrer() }
        // A film of the face check that an ended process left is deleted.
        graph.appScope.launch { graph.faceClips.sweep(restored) }
        graph.appScope.launch { SharedPictures.sweep(applicationContext) }
    }

    /** Back in front: a configuration older than an hour is read again (catalogue, texts, maintenance, minimum). */
    override fun onStart() {
        super.onStart()
        appGraph.config.refreshIfStale()
    }

    /** In the background: a profile's voice answer pauses where it is. */
    override fun onStop() {
        appGraph.profileVoice.pause()
        super.onStop()
    }

    /** A notification tap (the app's own, or one the system drew from a push) opens what it is about. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // A ring's Answer or tap is the call's; anything else opens what it is about.
        if (calls.onNewIntent(intent)) return
        openFrom(intent)
    }

    /**
     * The system splash of the next launch (Android 13+ keeps it for this
     * activity): the template drawn now, or, while the choice follows the
     * phone's dark mode, the theme the system resolves by that mode then.
     */
    private fun rememberLaunchTemplate(id: String, followsPhone: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            runCatching { splashScreen.setSplashScreenTheme(if (followsPhone) R.style.Theme_App_Phone else launchTheme(id)) }
        }
    }

    /**
     * A dark-mode change recreates this activity today (uiMode is not in its
     * configChanges), and onCreate reads the mode again; this keeps a
     * "system" choice following the phone if the manifest ever handles it.
     */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        TemplateStore.get(this).phoneNight((newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES)
    }

    private fun openFrom(intent: Intent?) {
        OpenTargets.fromIntent(intent)?.let(appGraph.push.links::open)
        // An invite link: its code waits on the phone until the account can claim it.
        if (intent?.action == Intent.ACTION_VIEW) appGraph.appScope.launch { appGraph.referrals.keepFrom(intent) }
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        calls.onUserLeaveHint()
    }

    override fun onDestroy() {
        calls.onDestroy()
        super.onDestroy()
    }

    private companion object {
        /** Drawn before anything starts behind the first screen. */
        const val FRAMES_FIRST = 2

        /** The window theme drawn before the first frame for template [id]. */
        fun launchTheme(id: String): Int = if (Templates.of(id).dark) R.style.Theme_App else R.style.Theme_App_Light
    }
}
