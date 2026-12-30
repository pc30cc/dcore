package app.core.feature.onboarding

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.auth.Root
import app.core.feature.auth.authSideInsets
import app.core.feature.auth.authTopInsets
import app.core.feature.deck.CoilPhotoFetcher
import app.core.feature.deck.PhotoFetcher
import app.core.feature.legal.PrivacyNoticeScreen
import app.core.i18n.brandString
import app.core.push.AppLinks
import app.core.push.OpenTarget
import app.core.sync.DeckRepository
import app.core.ui.components.AppDialog
import app.core.ui.components.PrimaryButton
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.skeleton
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapNotNull

/**
 * Sign-up. The step comes from the server's account ([OnboardingPlan]), so
 * a person who stopped on another phone carries on where they were; what they
 * had typed here and not sent is still there ([SignUpDrafts]). The [guests]
 * are the questions other parts of the app ask on the way, those whose switch
 * is on.
 */
@Composable
fun OnboardingRoute(guests: List<SignUpGuest> = emptyList()) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val model: OnboardingViewModel = viewModel(
        factory = viewModelFactory {
            initializer {
                val app = context.applicationContext
                OnboardingViewModel(
                    api = graph.api,
                    gate = graph.auth,
                    legal = graph.legal,
                    clock = graph.clock,
                    diag = graph.diag,
                    drafts = SignUpDrafts(graph.secureStore),
                    config = { graph.config.config.value },
                    uploader = graph.photoUploader,
                    photoCache = graph.photoCache,
                    notificationsAskable = { notificationsAskable(app) },
                    refreshConfig = { graph.config.refresh() },
                    guests = guests.map { it.stop },
                )
            }
        },
    )
    val state by model.state.collectAsStateWithLifecycle()
    var leaving by rememberSaveable { mutableStateOf(false) }

    // A guest's switch may change while sign-up is open.
    val stops = guests.map { it.stop }
    LaunchedEffect(stops) { model.guestsAre(stops) }
    // Back to the app (from the photo picker, the settings, another app): the account may have moved on.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.refresh(quiet = true) }
    // Out of it, maybe for good: nothing typed is lost.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { model.keepNow() }
    // The store's own age signal, where it has one (Play), once per install: under 18 ends the sign-up.
    val host = LocalActivity.current
    LaunchedEffect(host) {
        if (host != null && graph.ageCheck.minor(host)) graph.auth.ended(app.core.feature.auth.GateNotice.AccountClosed)
    }
    // The first card is fetched while the person looks at their own, so it is there when they go on.
    val done = state.done
    LaunchedEffect(done) { if (Root.of(done) == Root.Main) firstCard(graph.deck, CoilPhotoFetcher(context)) }
    // Back from the first step leaves sign-up, after asking; from any other, the step before.
    val back: () -> Unit = { if (state.canGoBack) model.back() else leaving = true }
    BackHandler(enabled = state.done == null && !state.loading) { back() }

    val phase = when {
        state.done != null -> SignUpPhase.Done
        state.loadError != null && !state.loading -> SignUpPhase.Failed
        else -> SignUpPhase.Steps
    }
    SignUpTheme {
        AnimatedContent(
            targetState = phase,
            // The next one covers the last, which stays whole behind it: no pale moment between them.
            transitionSpec = { fadeIn(tween(Motion.EMPHASIZED_MS)) togetherWith ExitTransition.KeepUntilTransitionsFinished using null },
            label = "signUp",
        ) { now ->
            when (now) {
                SignUpPhase.Steps -> OnboardingSteps(state, model, guests, back)
                SignUpPhase.Failed -> OnboardingLoadFailed(state.loadError, onRetry = model::load, onSignOut = { leaving = true })
                SignUpPhase.Done -> DoneStep(state, model, onLeave = { model.leave(toDeck = graph.push.links::openDeck) })
            }
        }
    }
    if (leaving) {
        AppDialog(
            title = brandString(R.string.dialog_sign_out_title),
            body = null,
            confirm = brandString(R.string.dialog_sign_out_confirm),
            onConfirm = {
                leaving = false
                model.signOut()
            },
            dismiss = brandString(R.string.dialog_sign_out_stay),
            onDismiss = { leaving = false },
            destructive = false,
        )
    }
}

/** Asks for the deck and has the photo of its first card ready to draw. */
private suspend fun firstCard(deck: DeckRepository, photos: PhotoFetcher) {
    deck.start()
    photos.fetch(deck.state.mapNotNull { it.cards.firstOrNull()?.photos?.firstOrNull() }.first(), ready = true)
}

/** The first thing somebody new sees is another person, whatever tab the app opens with; a link that brought them here goes first. */
private fun AppLinks.openDeck() {
    if (pending.value == null) open(OpenTarget.InApp("/"))
}

/** Android 13+ asks for the notification permission; earlier versions have it from the install. */
internal fun notificationsAskable(context: Context): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED

/** Sign-up as a whole: its steps (reading the account first), the account that could not be read, or the end of it. */
private enum class SignUpPhase { Steps, Failed, Done }

/** The steps, one after another in one frame; while the account is read or sign-up is finished, the frame with a step's shape in it. */
@Composable
internal fun OnboardingSteps(state: OnboardingUiState, model: OnboardingViewModel, guests: List<SignUpGuest>, back: () -> Unit) {
    val step = state.step.takeUnless { state.loading }
    val chrome = StepChrome(position = state.position, count = state.count, onBack = back)
    val place = when {
        step != null -> state.position
        state.finishing -> state.count + 1
        else -> 0
    }
    SignUpPages(step, place) { current ->
        CompositionLocalProvider(LocalStepChrome provides chrome) {
            when (current) {
                null -> OnboardingLoading(if (state.finishing) chrome else StepChrome(0, 0, back))
                // One whose switch went off a moment ago is on its way out: its page has gone already.
                is GuestStop -> guests.firstOrNull { it.stop == current }?.let { it.page { model.guestDone(it.stop.id) } }
                OnboardingStep.Privacy -> PrivacyNoticeScreen(onBack = back, onAccept = model::acceptPrivacy, busy = state.busy)
                OnboardingStep.Name -> NameStep(state, model, chrome)
                OnboardingStep.BirthDate -> BirthDateStep(state, model, chrome)
                OnboardingStep.Gender -> GenderStep(state, model, chrome)
                OnboardingStep.InterestedIn -> InterestedInStep(state, model, chrome)
                OnboardingStep.Intention -> IntentionStep(state, model, chrome)
                OnboardingStep.Photos -> PhotosStep(state, model, chrome)
                OnboardingStep.Prompts -> PromptsStep(state, model, chrome)
                OnboardingStep.Fields -> FieldsStep(state, model, chrome)
                OnboardingStep.Location -> LocationStep(state, model, chrome)
                OnboardingStep.Notifications -> NotificationsStep(state, model, chrome)
                OnboardingStep.Guidelines -> GuidelinesStep(state, model, chrome)
            }
        }
    }
}

/** Where a step is in the sign-up, and its back (the step before, or leaving sign-up from the first). */
data class StepChrome(
    val position: Int,
    val count: Int,
    val onBack: () -> Unit,
)

/** While the account is read: the shape of a step (the line as far as it is known, the title, two rows), not a spinner. */
@Composable
private fun OnboardingLoading(steps: StepChrome) {
    val label = brandString(R.string.ui_loading)
    FramedPage(PageTop(steps, onBack = null, room = remember { PhotoRoom(ScrollState(0)) })) {
        // One node for TalkBack («در حال بارگذاری»): the shapes inside say nothing of their own.
        Column(
            Modifier
                .fillMaxSize()
                .clearAndSetSemantics { contentDescription = label }
                .authTopInsets()
                .authSideInsets()
                .padding(horizontal = Space.gutter)
                .padding(top = SignUpLook.header + OnboardingLayout.titleTop)
                .staysInPlace(),
            verticalArrangement = Arrangement.spacedBy(OnboardingLayout.optionGap),
        ) {
            Box(Modifier.fillMaxWidth(LOADING_TITLE).height(LoadingShapes.title).skeleton())
            Gap(OnboardingLayout.optionsTop - OnboardingLayout.optionGap)
            repeat(LOADING_ROWS) { Box(Modifier.fillMaxWidth().height(LoadingShapes.row).skeleton()) }
        }
    }
}

private const val LOADING_TITLE = 0.6f
private const val LOADING_ROWS = 2

private object LoadingShapes {
    val title = 34.dp
    val row = 60.dp
}

/** The account could not be read: one line, try again, or leave sign-up. */
@Composable
private fun OnboardingLoadFailed(error: StepError?, onRetry: () -> Unit, onSignOut: () -> Unit) {
    val t = AppTheme.template
    Box(Modifier.fillMaxSize().background(t.colors.bg).authTopInsets().padding(Space.gutter), contentAlignment = Alignment.Center) {
        Column(
            Modifier.widthIn(max = FailedWidth),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(Space.lg),
        ) {
            Text(
                stepErrorText(error) ?: brandString(R.string.error_generic),
                style = t.type.h2,
                color = t.colors.text,
                textAlign = TextAlign.Center,
                modifier = Modifier.semantics { heading() },
            )
            PrimaryButton(brandString(R.string.action_try_again), onRetry)
            TextAction(brandString(R.string.dialog_sign_out_confirm), onSignOut, kind = TextActionKind.Neutral)
        }
    }
}

private val FailedWidth = 420.dp

/** The sentence for a step's error, or null. */
@Composable
fun stepErrorText(error: StepError?): String? = when (error) {
    null -> null
    StepError.Offline -> brandString(R.string.error_offline)
    StepError.TextRefused -> brandString(R.string.onboarding_error_text_refused)
    StepError.ContactRefused -> brandString(R.string.onboarding_error_text_contact)
    StepError.Invalid -> brandString(R.string.onboarding_error_invalid)
    is StepError.RateLimited -> {
        val s = error.seconds
        if (s != null && s > 0) brandString(R.string.auth_error_rate_limited_wait, (s / 60).toInt(), (s % 60).toInt()) else brandString(R.string.auth_error_rate_limited)
    }
    StepError.Incomplete -> brandString(R.string.onboarding_error_incomplete)
    StepError.CountryClosed -> brandString(R.string.onboarding_error_country)
    StepError.Failed -> brandString(R.string.error_generic)
}
