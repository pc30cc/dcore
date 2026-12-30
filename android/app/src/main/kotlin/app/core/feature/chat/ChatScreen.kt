package app.core.feature.chat

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.card.DetailsNotice
import app.core.feature.card.DetailsSource
import app.core.feature.card.ProfileDetailsDialog
import app.core.feature.card.isolate
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.i18n.brandString
import app.core.media.VoicePlayback
import app.core.model.CallKind
import app.core.model.Catalog
import app.core.model.ChatMedia
import app.core.model.ChatMediaKind
import app.core.model.Conversation
import app.core.model.GifConfig
import app.core.model.GifItem
import app.core.model.Id
import app.core.model.MessageMedia
import app.core.model.ReportReason
import app.core.sync.ChatMessage
import app.core.ui.components.AppDialog
import app.core.ui.components.AppSnackbar
import app.core.ui.components.EmptyState
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.glassSource
import app.core.ui.components.liquidGlass
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import java.io.File
import java.time.Instant
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * What another feature adds to a thread's top bar, for the conversation on
 * screen: the call buttons. Provided around [ChatRoute]; nothing by default.
 */
val LocalChatHeaderActions = staticCompositionLocalOf<@Composable RowScope.(Conversation) -> Unit> { {} }

/** What a tap on the line of a call of this kind does ("call back"); the call layer provides it. Null: the line is not tappable. */
val LocalChatCallBack = staticCompositionLocalOf<(CallKind) -> ((Conversation) -> Unit)?> { { null } }

/**
 * Where a photo message's picture is on this phone (its own file on the way,
 * the shown copy, else fetched now); null where nothing is fetched
 * (previews): the bubble then shows its blurhash only.
 */
val LocalChatPhotoFiles = staticCompositionLocalOf<(suspend (Id, MessageMedia) -> File?)?> { null }

/** What the thread screen can be asked to do. */
interface ChatActions {
    fun back()
    fun send(text: String): Boolean
    fun typed()
    fun retry(message: ChatMessage)
    fun delete(message: ChatMessage)
    fun sendAnyway(message: ChatMessage)
    fun react(message: ChatMessage, emoji: String, current: String?)
    fun unsend(message: ChatMessage)
    fun copied()
    fun nearTop(shownRows: Int)
    fun retryOlder()
    fun reload()
    fun openProfile()
    fun closeProfile()
    fun setMuted(muted: Boolean)
    fun unmatch()
    fun block()
    fun report(reason: ReportReason, details: String?, block: Boolean, message: ChatMessage?)

    /** Reports one of the person's photos ([photoId], from their profile), and blocks them when [block]. */
    fun reportPhoto(photoId: Id, reason: ReportReason, details: String?, block: Boolean)
    fun noticeShown(id: Long)

    /** Starts a recording (the microphone's permission granted); false when it could not. */
    fun startRecording(): Boolean = false
    fun finishRecording() {}
    fun cancelRecording() {}

    /** Plays a voice message, or pauses it when it plays. */
    fun togglePlay(message: ChatMessage) {}

    /** Takes the voice message that plays (or waits) to the place [to] of its length, 0 to 1. */
    fun seekVoice(message: ChatMessage, to: Float) {}

    /** Voice messages play [pace] times as fast from now on. */
    fun voicePace(pace: Float) {}

    /** The microphone's permission was refused. */
    fun microphoneRefused() {}

    /** Sends the picture the picker gave ([uri], a content uri as text); [viewOnce]: the recipient opens it once. */
    fun sendPhoto(uri: String, viewOnce: Boolean = false) {}

    /** The recipient's one look at a view-once photo. */
    suspend fun openViewOnce(message: ChatMessage): ViewOnceOpen = ViewOnceOpen.Gone

    /** Sends the GIF picked in the GIF sheet. */
    fun sendGif(item: GifItem) {}

    /** The server refused [kind] outside a send (the GIF search): the plan does not give it. */
    fun notInPlan(kind: ChatMediaKind) {}

    /** Date safety: hands [text] to the share sheet, and keeps a check-in at [checkInAt] on this phone (none when null). */
    fun shareDatePlan(text: String, checkInAt: Instant?) {}

    /** The safety page (emergency numbers). */
    fun openSafety() {}

    /** «نه، مشکلی نیست»: the word of care under [message] goes away for good. */
    fun hideCaution(message: ChatMessage) {}

    /** The thread is left with [text] in its composer: it waits there. */
    fun left(text: String) {}

    /** First messages: accepts theirs, declines them, or takes the account's own back ([ChatUiState.first]). */
    fun acceptFirst() {}
    fun declineFirst() {}
    fun withdrawFirst() {}
}

/** A thread, by its conversation (match) id. */
@Composable
fun ChatRoute(conversationId: Id, onBack: () -> Unit, onOpenSafety: () -> Unit = {}) {
    val graph = LocalAppGraph.current
    val vm: ChatViewModel = viewModel(key = "chat:$conversationId") {
        ChatViewModel(
            conversationId,
            graph.chat.sync,
            graph.entitlements,
            { graph.api.profile(it) },
            graph.clock,
            voice = ChatVoice(
                capture = graph.voiceRecorder,
                source = graph.chat.voiceSource::file,
                engine = { ThreadVoiceEngine() },
            ),
            diag = graph.diag,
            photos = ChatPhotos { uri -> graph.chatPhotoPrep.prepare(Uri.parse(uri)) },
            ownProfile = { graph.api.cachedMe()?.profile },
            presence = graph.api::conversationPresence,
            knownCards = KnownCards.shared,
            drafts = Drafts.shared,
            couplet = graph.config.config.map { it?.poems?.couplet != false }.distinctUntilChanged().map { on -> if (on) graph.poems.shared(conversationId) else null },
        )
    }
    val state by vm.state.collectAsStateWithLifecycle()
    val recording by vm.recording.collectAsStateWithLifecycle()
    val playback by vm.playback.collectAsStateWithLifecycle()
    val pace by vm.pace.collectAsStateWithLifecycle()
    val waves = remember(graph) { VoiceWaves(file = { media -> media.local?.let(graph.chat.voiceFiles::outboxFile) ?: media.id?.let(graph.chat.voiceFiles::played) }) }
    val config by graph.config.config.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        vm.visible(true)
        graph.push.notifications.clearConversation(conversationId)
    }
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { vm.visible(false) }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { vm.background() }
    val back by rememberUpdatedState(onBack)
    val safety by rememberUpdatedState(onOpenSafety)
    LaunchedEffect(state.left) { if (state.left) back() }
    val context = LocalContext.current
    val shareTitle = brandString(R.string.safety_plan_share)

    val actions = remember(vm) {
        object : ChatActions {
            override fun back() = back()
            override fun send(text: String) = vm.send(text)
            override fun typed() = vm.typed()
            override fun retry(message: ChatMessage) = vm.retry(message)
            override fun delete(message: ChatMessage) = vm.delete(message)
            override fun sendAnyway(message: ChatMessage) = vm.sendAnyway(message)
            override fun react(message: ChatMessage, emoji: String, current: String?) = vm.react(message, emoji, current)
            override fun unsend(message: ChatMessage) = vm.unsend(message)
            override fun copied() = vm.copied()
            override fun nearTop(shownRows: Int) = vm.nearTop(shownRows)
            override fun retryOlder() = vm.retryOlder()
            override fun reload() = vm.open()
            override fun openProfile() = vm.openProfile()
            override fun closeProfile() = vm.closeProfile()
            override fun setMuted(muted: Boolean) = vm.setMuted(muted)
            override fun unmatch() = vm.unmatch()
            override fun block() = vm.block()
            override fun report(reason: ReportReason, details: String?, block: Boolean, message: ChatMessage?) =
                vm.report(reason, details, block, message)
            override fun reportPhoto(photoId: Id, reason: ReportReason, details: String?, block: Boolean) =
                vm.reportPhoto(photoId, reason, details, block)
            override fun noticeShown(id: Long) = vm.noticeShown(id)
            override fun startRecording() = vm.startRecording()
            override fun finishRecording() = vm.finishRecording()
            override fun cancelRecording() = vm.cancelRecording()
            override fun togglePlay(message: ChatMessage) = vm.togglePlay(message)
            override fun seekVoice(message: ChatMessage, to: Float) = vm.seekVoice(message, to)
            override fun voicePace(pace: Float) = vm.voicePace(pace)
            override fun microphoneRefused() = vm.microphoneRefused()
            override fun sendPhoto(uri: String, viewOnce: Boolean) = vm.sendPhoto(uri, viewOnce)
            override suspend fun openViewOnce(message: ChatMessage) = vm.openViewOnce(message)
            override fun hideCaution(message: ChatMessage) = vm.hideCaution(message)
            override fun sendGif(item: GifItem) = vm.sendGif(item)
            override fun notInPlan(kind: ChatMediaKind) = vm.notInPlan(kind)
            override fun shareDatePlan(text: String, checkInAt: Instant?) {
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
                runCatching { context.startActivity(Intent.createChooser(send, shareTitle)) }
                val name = vm.state.value.conversation?.peer?.name.orEmpty()
                if (checkInAt != null) graph.appScope.launch { graph.safetyCheckIns.plan(conversationId, name, checkInAt) }
            }
            override fun openSafety() = safety()
            override fun left(text: String) = vm.left(text)
        }
    }
    ChatScreen(
        state = state,
        actions = actions,
        messageMax = config?.limits?.messageMax ?: DEFAULT_MESSAGE_MAX,
        catalog = config?.catalog ?: Catalog(),
        canRecord = vm.canRecord,
        recording = recording,
        playback = playback,
        canSendPhotos = vm.canSendPhotos,
        photoFiles = graph.chat.photoSource::file,
        gifs = config?.gif?.takeIf { it.enabled },
        pace = pace,
        waves = waves,
        half = remember(vm) { vm.draft },
    )
}

internal const val DEFAULT_MESSAGE_MAX = 2_000

/**
 * A thread, as a messenger has it: the lines on a quiet ground of their own,
 * running under a bar of glass (who it is, when they were last here, the
 * calls) and under the composer. A thread nobody wrote in yet starts itself
 * ([ThreadStart]); one that ended keeps its lines and says so in place of the
 * composer.
 */
@Composable
fun ChatScreen(
    state: ChatUiState,
    actions: ChatActions,
    messageMax: Int,
    catalog: Catalog,
    modifier: Modifier = Modifier,
    /** The microphone shows while the draft is empty. */
    canRecord: Boolean = false,
    recording: RecordingState? = null,
    playback: VoicePlayback? = null,
    /** «+» offers photos. */
    canSendPhotos: Boolean = false,
    /** Where photo messages' pictures come from ([LocalChatPhotoFiles]). */
    photoFiles: (suspend (Id, MessageMedia) -> File?)? = null,
    /** «+» offers GIFs while set (`gif.enabled`). */
    gifs: GifConfig? = null,
    /** How fast voice messages play; null where they have one pace and cannot be taken to a place. */
    pace: Float? = null,
    /** How loud the voice messages on this phone are along their length. */
    waves: VoiceWaves = remember { VoiceWaves(file = { null }) },
    /** What was typed here before and not sent. */
    half: String = "",
) {
    val snackbar = remember { SnackbarHostState() }
    var draft by rememberSaveable(stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue(half, TextRange(half.length))) }
    val focus = remember { FocusRequester() }
    var sheet by remember { mutableStateOf<ChatSheet?>(null) }
    var gifSheet by remember { mutableStateOf(false) }
    var attaching by remember { mutableStateOf(false) }
    var link by rememberSaveable { mutableStateOf<String?>(null) }
    val onSheet: (ChatSheet) -> Unit = remember { { sheet = it } }
    val onLink: (String) -> Unit = remember { { link = it } }
    val glass = rememberGlassBackdrop()
    val room = remember { ThreadRoom() }
    val menu = rememberMessageMenu()
    val paywall = LocalPaywall.current
    // A kind the plan does not give keeps its button, which opens the plans instead: no picker, no microphone.
    val media = state.media
    val voice = rememberVoiceTouch(actions, locked = !media.voice) { paywall.plans(PaywallEntry.CHAT_VOICE) }
    fun put(text: String) {
        draft = TextFieldValue(text, TextRange(text.length))
    }
    // The system's photo picker: no storage permission, only the picture chosen reaches the app.
    // The picked picture waits in its send sheet (view once or not) until Send.
    var pickedPhoto by rememberSaveable { mutableStateOf<String?>(null) }
    val pickPhoto = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) pickedPhoto = uri.toString()
    }

    // What the match's profile opened over itself (its report, the report of the photo with this id, the
    // block) survives the activity being made again.
    var reportingProfile by rememberSaveable { mutableStateOf(false) }
    var reportingPhoto by rememberSaveable { mutableStateOf<String?>(null) }
    var blockingProfile by rememberSaveable { mutableStateOf(false) }

    // A notice while the match's profile is up is drawn over it (its window covers this screen's).
    val notice = state.notice?.let { DetailsNotice(it.id, noticeText(it)) }
    if (notice != null && state.profile == null) {
        LaunchedEffect(notice.id) {
            snackbar.showSnackbar(notice.text)
            actions.noticeShown(notice.id)
        }
    }

    val live = !state.ended && !state.gone
    // Half a message waits for the next visit; in a thread that ended there is nothing to finish it for.
    val waits by rememberUpdatedState(if (live) draft.text else "")
    DisposableEffect(actions) { onDispose { actions.left(waits) } }
    val attachments = attachments(
        media,
        onPhoto = if (canSendPhotos) ({ pickPhoto.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }) else null,
        onGif = if (gifs != null) ({ gifSheet = true }) else null,
        onPlan = if (live && state.first == null && state.conversation != null) ({ onSheet(ChatSheet.DateSafety) }) else null,
    )
    // Nobody wrote yet: there is something to start with over the composer until there is a word in it.
    val starts = live && !state.loading && state.first == null && state.conversation != null && state.items.any { it is ChatItem.Intro } && state.items.none { it is ChatItem.Bubble || it is ChatItem.Call }

    Box(modifier.fillMaxSize()) {
        ThreadFrame(
            room,
            bar = { ThreadBar(state, actions, glass, onSheet) },
            foot = {
                ThreadFoot {
                    when {
                        state.gone -> Unit
                        state.ended -> FootNote(brandString(R.string.chat_ended_title), brandString(R.string.chat_ended_body), glass)
                        state.first?.full == true -> FootNote(null, brandString(R.string.request_full), glass)
                        else -> {
                            state.first?.let { FirstBar(it, state.busy, actions) }
                            AnimatedVisibility(starts && draft.text.isEmpty() && recording == null, enter = fadeIn(tween(Motion.MEDIUM_MS)), exit = fadeOut(tween(Motion.SHORT_MS)) + shrinkVertically(tween(Motion.MEDIUM_MS))) {
                                Openers(openers(state.peerCard, catalog), onPick = { text ->
                                    put(text)
                                    focus.requestFocus()
                                })
                            }
                            Composer(
                                draft = draft,
                                max = messageMax,
                                onDraft = { next ->
                                    val changed = next.text != draft.text
                                    draft = next
                                    if (changed && next.text.isNotBlank()) actions.typed()
                                },
                                onSend = { if (actions.send(draft.text)) draft = TextFieldValue() },
                                glass = glass,
                                recording = recording,
                                voice = voice.takeIf { canRecord },
                                onMore = if (canSendPhotos || gifs != null) ({ attaching = !attaching }) else null,
                                open = attaching,
                                focus = focus,
                            )
                        }
                    }
                }
            },
            modifier = Modifier.fillMaxSize(),
        ) {
            Box(Modifier.fillMaxSize().glassSource(glass).threadGround()) {
                CompositionLocalProvider(LocalChatPhotoFiles provides photoFiles) {
                    ThreadPage(state, actions, catalog, menu, room, waves, onSheet, onLink, playback, pace)
                }
            }
        }
        AttachCard(attaching && live && recording == null, attachments, room) { attaching = false }
        SnackbarHost(
            snackbar,
            Modifier.align(Alignment.BottomCenter).offset { IntOffset(0, -room.bottom.roundToPx()) }.padding(horizontal = Space.gutter, vertical = Space.sm),
        ) { data -> AppSnackbar(data.visuals.message) }
        MessageMenu(menu, state, actions, glass, onSheet, onEdit = ::put)
    }

    if (gifSheet && gifs != null && media.gifs && live) {
        GifSheet(
            attribution = gifs.attribution,
            onPick = actions::sendGif,
            onDismiss = { gifSheet = false },
            onNotInPlan = {
                gifSheet = false
                actions.notInPlan(ChatMediaKind.Gif)
            },
        )
    }
    pickedPhoto?.let { uri ->
        if (live) {
            PhotoSendSheet(
                uri = uri,
                onSend = { viewOnce -> actions.sendPhoto(uri, viewOnce) },
                onDismiss = { pickedPhoto = null },
            )
        }
    }
    link?.let { url -> LinkDialog(url) { link = null } }

    ChatSheets(sheet = sheet, state = state, catalog = catalog, actions = actions, onDismiss = { sheet = null })

    state.confirm?.let { message ->
        ConfirmSendDialog(
            message = message,
            onSend = { actions.sendAnyway(message) },
            onEdit = {
                put(message.body.orEmpty())
                actions.delete(message)
            },
        )
    }

    // Report and block are offered on the profile while the conversation is known, ended or not, as in the bar's menu.
    val safety = state.conversation != null && !state.gone
    state.profile?.let { card ->
        ProfileDetailsDialog(
            card = card,
            catalog = catalog,
            source = DetailsSource.Match,
            onDismiss = actions::closeProfile,
            onPass = actions::closeProfile,
            onLike = actions::closeProfile,
            onSuperlike = null,
            onLikeItem = { },
            onReport = if (safety) {
                {
                    reportingProfile = true
                    reportingPhoto = null
                }
            } else {
                null
            },
            onBlock = if (safety) ({ blockingProfile = true }) else null,
            notice = notice,
            onNoticeShown = actions::noticeShown,
            onReportPhoto = if (safety) {
                { photo ->
                    reportingProfile = true
                    reportingPhoto = photo.id
                }
            } else {
                null
            },
        )
    }

    // After the profile, so their windows are added after its own and stay above it, also when both
    // are shown again at once (the activity made again).
    ChatSheets(
        sheet = when {
            blockingProfile -> ChatSheet.Block
            reportingProfile -> reportingPhoto?.let { ChatSheet.ReportPhoto(it) } ?: ChatSheet.Report(null)
            else -> null
        },
        state = state,
        catalog = catalog,
        actions = actions,
        onDismiss = {
            reportingProfile = false
            reportingPhoto = null
            blockingProfile = false
        },
    )
}

/** What the thread's page shows: its lines, or why there are none. The lines fade in over the waiting ones. */
@Composable
private fun ThreadPage(
    state: ChatUiState,
    actions: ChatActions,
    catalog: Catalog,
    menu: MessageMenuState,
    room: ThreadRoom,
    waves: VoiceWaves,
    onSheet: (ChatSheet) -> Unit,
    onLink: (String) -> Unit,
    playback: VoicePlayback?,
    pace: Float?,
) {
    val part = when {
        state.gone -> ThreadPart.Gone
        state.loading -> ThreadPart.Waiting
        state.loadFailed && state.items.none { it is ChatItem.Bubble || it is ChatItem.Call } -> ThreadPart.Failed
        else -> ThreadPart.Lines
    }
    Crossfade(part, animationSpec = tween(Motion.MEDIUM_MS), label = "thread") { shown ->
        when (shown) {
            ThreadPart.Gone -> Nothing(brandString(R.string.chat_gone_title), brandString(R.string.action_back), actions::back, room)
            ThreadPart.Failed -> Nothing(
                brandString(if (state.offline) R.string.error_offline else R.string.chat_load_failed_title),
                brandString(R.string.action_try_again),
                actions::reload,
                room,
            )
            ThreadPart.Waiting -> TranscriptSkeleton(room)
            ThreadPart.Lines -> Transcript(state, actions, catalog, menu, room, waves, onSheet, onLink, playback, pace)
        }
    }
}

private enum class ThreadPart { Gone, Waiting, Failed, Lines }

/** A page with no lines: why, and what can be done, between the two bars. */
@Composable
private fun Nothing(title: String, action: String, onAction: () -> Unit, room: ThreadRoom) {
    Box(Modifier.fillMaxSize().padding(remember(room) { room.lines(Space.md) }), contentAlignment = Alignment.Center) {
        EmptyState(title = title, action = action, onAction = onAction)
    }
}

/** What stands over the lines' lower end, on a soft fade of the page that quiets what runs under it. */
@Composable
private fun ThreadFoot(content: @Composable ColumnScope.() -> Unit) {
    val ground = threadInk().ground
    val fade = remember(ground) { Brush.verticalGradient(0f to ground.copy(alpha = 0f), 0.4f to ground.copy(alpha = 0.7f), 0.8f to ground.copy(alpha = 0.97f), 1f to ground) }
    Column(
        Modifier.fillMaxWidth().drawBehind { drawRect(fade) }.windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars)),
        content = content,
    )
}

/** In the composer's place while nothing can be written: why, in a panel of its glass. */
@Composable
private fun FootNote(title: String?, body: String, glass: GlassBackdrop) {
    val t = AppTheme.template
    val style = remember(t) { footGlass(t) }
    Box(Modifier.fillMaxWidth().padding(start = FootLayout.side, end = FootLayout.side, top = FootLayout.top, bottom = footGap())) {
        Column(
            Modifier.fillMaxWidth().liquidGlass(RoundedCornerShape(t.radii.xl), style, glass).padding(horizontal = Space.lg, vertical = Space.md),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (title != null) Text(title, style = t.type.bodyStrong, color = t.colors.text, textAlign = TextAlign.Center)
            Text(body, style = t.type.bodySm, color = t.colors.text2, textAlign = TextAlign.Center)
        }
    }
}

/** What «+» offers here, in its order; each only where it can be sent. */
@Composable
private fun attachments(media: ChatMedia, onPhoto: (() -> Unit)?, onGif: (() -> Unit)?, onPlan: (() -> Unit)?): List<Attachment> {
    val t = AppTheme.template
    val paywall = LocalPaywall.current
    fun orPlans(allowed: Boolean, entry: PaywallEntry, act: () -> Unit): () -> Unit = if (allowed) act else ({ paywall.plans(entry) })
    return listOfNotNull(
        onPhoto?.let {
            Attachment(
                brandString(R.string.chat_photo), brandString(if (media.photos) R.string.chat_photo_send else R.string.chat_photo_send_locked),
                AppIcons.Image, t.tints.violet, PHOTO_TAG, locked = !media.photos, onClick = orPlans(media.photos, PaywallEntry.CHAT_PHOTOS, it),
            )
        },
        onGif?.let {
            Attachment(
                brandString(R.string.chat_gif), brandString(if (media.gifs) R.string.chat_gif_open else R.string.chat_gif_open_locked),
                ChatIcons.Gif, t.tints.rose, GIF_TAG, locked = !media.gifs, onClick = orPlans(media.gifs, PaywallEntry.CHAT_GIFS, it),
            )
        },
        onPlan?.let { Attachment(brandString(R.string.chat_date_safety), brandString(R.string.chat_date_safety), AppIcons.Shield, t.tints.mint, PLAN_TAG, onClick = it) },
    )
}

/** The microphone, with its permission: a first hold or tap asks for it, and the recording starts by itself once it is given. */
@Composable
private fun rememberVoiceTouch(actions: ChatActions, locked: Boolean, onPlans: () -> Unit): VoiceTouch {
    val context = LocalContext.current
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) actions.startRecording() else actions.microphoneRefused()
    }
    val plans by rememberUpdatedState(onPlans)
    return remember(actions, locked, context, ask) {
        VoiceTouch(
            locked = locked,
            ready = { !locked && ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED },
            ask = { if (locked) plans() else ask.launch(Manifest.permission.RECORD_AUDIO) },
            start = actions::startRecording,
            send = actions::finishRecording,
            cancel = actions::cancelRecording,
        )
    }
}

/** A link in a message opens in the phone's browser, after a word about links from people one has not met. */
@Composable
private fun LinkDialog(url: String, onDismiss: () -> Unit) {
    val context = LocalContext.current
    AppDialog(
        title = brandString(R.string.chat_link_title),
        body = isolate(url) + "\n\n" + brandString(R.string.chat_caution_link),
        confirm = brandString(R.string.chat_link_open),
        onConfirm = {
            onDismiss()
            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)) }
        },
        dismiss = brandString(R.string.action_cancel),
        onDismiss = onDismiss,
        destructive = false,
    )
}

/** What a notice says. */
@Composable
internal fun noticeText(notice: ChatNotice): String =
    when (notice) {
        is ChatNotice.ActionFailed -> brandString(if (notice.offline) R.string.chat_action_offline else R.string.chat_action_failed)
        is ChatNotice.Reported -> brandString(if (notice.blocked) R.string.report_sent_blocked else R.string.report_sent)
        is ChatNotice.UnsendFailed -> brandString(R.string.chat_unsend_failed)
        is ChatNotice.Copied -> brandString(R.string.chat_copied)
        is ChatNotice.VoiceFailed -> brandString(if (notice.offline) R.string.chat_action_offline else R.string.chat_voice_failed)
        is ChatNotice.RecordingTooShort -> brandString(R.string.chat_voice_too_short)
        is ChatNotice.MicrophoneBusy -> brandString(R.string.chat_voice_mic_busy)
        is ChatNotice.MicrophoneRefused -> brandString(R.string.chat_voice_mic_refused)
        is ChatNotice.PhotoUnreadable -> brandString(R.string.chat_photo_unreadable)
        is ChatNotice.NotInPlan -> brandString(
            when (notice.kind) {
                ChatMediaKind.Photo -> R.string.chat_photo_not_in_plan
                ChatMediaKind.Voice -> R.string.chat_voice_not_in_plan
                ChatMediaKind.Gif -> R.string.chat_gif_not_in_plan
            },
        )
    }

/** Copies a message's words, and says so. */
@Composable
fun rememberCopy(actions: ChatActions): (String) -> Unit {
    @Suppress("DEPRECATION")
    val clipboard = LocalClipboardManager.current
    return remember(clipboard, actions) {
        { text ->
            clipboard.setText(AnnotatedString(text))
            actions.copied()
        }
    }
}

/** The name of the person, isolated for a sentence in any script. */
@Composable
fun peerName(state: ChatUiState): String = isolate(state.conversation?.peer?.name.orEmpty())

