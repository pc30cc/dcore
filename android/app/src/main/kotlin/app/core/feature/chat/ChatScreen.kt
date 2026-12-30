package app.core.feature.chat

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import android.content.Intent
import kotlinx.coroutines.launch
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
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
import app.core.feature.card.rememberNumbers
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.i18n.brandString
import app.core.media.MediaVoiceEngine
import app.core.media.PhotoImage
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
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppMenu
import app.core.ui.components.AppMenuItem
import app.core.ui.components.AppSnackbar
import app.core.ui.components.Avatar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.EmptyState
import app.core.ui.components.PushedAppBar
import app.core.ui.components.VerifiedBadge
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.insetShadow
import java.io.File

/**
 * What another feature adds to a thread's top bar, for the conversation on
 * screen: the call buttons. Provided around [ChatRoute]; nothing by default.
 */
val LocalChatHeaderActions = staticCompositionLocalOf<@Composable RowScope.(Conversation) -> Unit> { {} }

/** A tap on a call line ("call back"); the call layer provides it. Null: the line is not tappable. */
val LocalChatCallBack = staticCompositionLocalOf<((Conversation, CallKind) -> Unit)?> { null }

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
    fun shareDatePlan(text: String, checkInAt: java.time.Instant?) {}

    /** The safety page (emergency numbers). */
    fun openSafety() {}

    /** «نه، مشکلی نیست»: the word of care under [message] goes away for good. */
    fun hideCaution(message: ChatMessage) {}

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
                engine = { MediaVoiceEngine() },
            ),
            diag = graph.diag,
            photos = ChatPhotos { uri -> graph.chatPhotoPrep.prepare(Uri.parse(uri)) },
            ownProfile = { graph.api.cachedMe()?.profile },
            presence = graph.api::conversationPresence,
        )
    }
    val state by vm.state.collectAsStateWithLifecycle()
    val recording by vm.recording.collectAsStateWithLifecycle()
    val playback by vm.playback.collectAsStateWithLifecycle()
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
            override fun microphoneRefused() = vm.microphoneRefused()
            override fun sendPhoto(uri: String, viewOnce: Boolean) = vm.sendPhoto(uri, viewOnce)
            override suspend fun openViewOnce(message: ChatMessage) = vm.openViewOnce(message)
            override fun hideCaution(message: ChatMessage) = vm.hideCaution(message)
            override fun sendGif(item: GifItem) = vm.sendGif(item)
            override fun notInPlan(kind: ChatMediaKind) = vm.notInPlan(kind)
            override fun shareDatePlan(text: String, checkInAt: java.time.Instant?) {
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
                runCatching { context.startActivity(Intent.createChooser(send, shareTitle)) }
                val name = vm.state.value.conversation?.peer?.name.orEmpty()
                if (checkInAt != null) graph.appScope.launch { graph.safetyCheckIns.plan(conversationId, name, checkInAt) }
            }
            override fun openSafety() = safety()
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
    )
}

internal const val DEFAULT_MESSAGE_MAX = 2_000

/**
 * The thread (m10): the bar with back, who it is (face, name, badge and
 * «آنلاین» while they are), the call buttons and the overflow; the
 * transcript; the composer. A thread that ended keeps its lines and says so
 * in place of the composer.
 */
@Composable
fun ChatScreen(
    state: ChatUiState,
    actions: ChatActions,
    messageMax: Int,
    catalog: Catalog,
    modifier: Modifier = Modifier,
    /** The microphone button shows while the draft is empty. */
    canRecord: Boolean = false,
    recording: RecordingState? = null,
    playback: VoicePlayback? = null,
    /** The photo button shows beside the field. */
    canSendPhotos: Boolean = false,
    /** Where photo messages' pictures come from ([LocalChatPhotoFiles]). */
    photoFiles: (suspend (Id, MessageMedia) -> File?)? = null,
    /** The GIF button shows beside the field while set (`gif.enabled`). */
    gifs: GifConfig? = null,
) {
    val t = AppTheme.template
    val snackbar = remember { SnackbarHostState() }
    var draft by rememberSaveable { mutableStateOf("") }
    var sheet by remember { mutableStateOf<ChatSheet?>(null) }
    var gifSheet by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val paywall = LocalPaywall.current
    // A kind the plan does not give keeps its button, which opens the plans instead: no picker, no microphone.
    val media = state.media
    val askMicrophone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) actions.startRecording() else actions.microphoneRefused()
    }
    val record: () -> Unit = {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            actions.startRecording()
        } else {
            askMicrophone.launch(Manifest.permission.RECORD_AUDIO)
        }
    }
    // The system's photo picker: no storage permission, only the picture chosen reaches the app.
    // The picked picture waits in its send sheet (view once or not) until Send.
    var pickedPhoto by rememberSaveable { mutableStateOf<String?>(null) }
    val pickPhoto = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) pickedPhoto = uri.toString()
    }
    val photo: () -> Unit = { pickPhoto.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }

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

    Box(modifier.fillMaxSize().background(t.colors.bg)) {
        Column(Modifier.fillMaxSize()) {
            ChatTopBar(state, actions, onSheet = { sheet = it })
            connectionWords(state.connection, state.offline && !state.loadFailed)?.let { words ->
                Text(words, style = t.type.caption, color = t.colors.text2, modifier = Modifier.padding(horizontal = Space.gutter, vertical = Space.sm))
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    state.gone -> EmptyState(
                        title = brandString(R.string.chat_gone_title),
                        action = brandString(R.string.action_back),
                        onAction = actions::back,
                        modifier = Modifier.align(Alignment.Center),
                    )
                    state.loading -> TranscriptSkeleton()
                    state.loadFailed && state.items.none { it is ChatItem.Bubble || it is ChatItem.Call } -> EmptyState(
                        title = brandString(if (state.offline) R.string.error_offline else R.string.chat_load_failed_title),
                        action = brandString(R.string.action_try_again),
                        onAction = actions::reload,
                        modifier = Modifier.align(Alignment.Center),
                    )
                    else -> CompositionLocalProvider(LocalChatPhotoFiles provides photoFiles) {
                        Transcript(state, actions, onSheet = { sheet = it }, playback = playback)
                    }
                }
                SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(horizontal = Space.gutter, vertical = ChatLayout.snackbarGap)) { data ->
                    AppSnackbar(data.visuals.message)
                }
            }
            Box(Modifier.windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))) {
                when {
                    state.gone -> Unit
                    state.ended -> EndedBar()
                    state.first?.full == true -> FirstFullBar()
                    recording != null -> RecordingBar(recording, onCancel = actions::cancelRecording, onSend = actions::finishRecording)
                    else -> Column {
                        state.first?.let { FirstBar(it, state.busy, actions) }
                        Composer(
                            text = draft,
                            max = messageMax,
                            onText = { value ->
                                draft = value
                                if (value.isNotBlank()) actions.typed()
                            },
                            onSend = { if (actions.send(draft)) draft = "" },
                            onRecord = when {
                                !canRecord -> null
                                media.voice -> record
                                else -> ({ paywall.plans(PaywallEntry.CHAT_VOICE) })
                            },
                            onPhoto = when {
                                !canSendPhotos -> null
                                media.photos -> photo
                                else -> ({ paywall.plans(PaywallEntry.CHAT_PHOTOS) })
                            },
                            onGif = when {
                                gifs == null -> null
                                media.gifs -> ({ gifSheet = true })
                                else -> ({ paywall.plans(PaywallEntry.CHAT_GIFS) })
                            },
                            allowed = media,
                        )
                    }
                }
            }
        }
    }

    if (gifSheet && gifs != null && media.gifs && !state.ended && !state.gone) {
        GifSheet(
            attribution = gifs.attribution,
            onPick = { item -> gifSheet = false; actions.sendGif(item) },
            onDismiss = { gifSheet = false },
            onNotInPlan = {
                gifSheet = false
                actions.notInPlan(ChatMediaKind.Gif)
            },
        )
    }
    pickedPhoto?.let { uri ->
        if (!state.ended && !state.gone) {
            PhotoSendSheet(
                uri = uri,
                onSend = { viewOnce ->
                    pickedPhoto = null
                    actions.sendPhoto(uri, viewOnce)
                },
                onDismiss = { pickedPhoto = null },
            )
        }
    }

    ChatSheets(
        sheet = sheet,
        state = state,
        catalog = catalog,
        actions = actions,
        onEdit = { text -> draft = text },
        onDismiss = { sheet = null },
        onSheet = { sheet = it },
    )

    state.confirm?.let { message ->
        ConfirmSendDialog(
            message = message,
            onSend = { actions.sendAnyway(message) },
            onEdit = {
                draft = message.body.orEmpty()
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
        onEdit = { },
        onDismiss = {
            reportingProfile = false
            reportingPhoto = null
            blockingProfile = false
        },
        onSheet = { },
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

/** The line under the name; [live]: they are here now. */
private class PeerStatus(val text: String, val live: Boolean)

/** «داره می‌نویسه…», «آنلاین» or «آخرین بازدید …»; null while they hide it or it is not known. */
@Composable
private fun peerStatus(state: ChatUiState): PeerStatus? {
    val clock = rememberChatClock()
    val now = rememberMinuteNow()
    val presence = state.presence
    val seen = presence?.lastSeenAt
    return when {
        state.typing -> PeerStatus(brandString(R.string.chat_typing), live = true)
        presence?.online ?: (state.conversation?.peer?.online == true) -> PeerStatus(brandString(R.string.chat_online), live = true)
        seen != null -> PeerStatus(lastSeenText(clock, seen, rememberToday(now)), live = false)
        else -> null
    }
}

/**
 * The thread's bar (`.appbar`): back; the face (40 dp), the name
 * (`--type-h3`) with the badge and under it «آنلاین» in `--online-text`, or
 * when they were last here, as far as they show it ([peerStatus]); then the call buttons
 * and the overflow. The face and the name open the profile.
 */
@Composable
private fun ChatTopBar(state: ChatUiState, actions: ChatActions, onSheet: (ChatSheet) -> Unit) {
    val t = AppTheme.template
    val conversation = state.conversation
    PushedAppBar(
        onBack = actions::back,
        actions = {
            // An ended conversation keeps report and block only: its messages are still the report's evidence.
            if (conversation != null && !state.gone) {
                val live = !state.ended
                val first = state.first
                if (live && first == null) LocalChatHeaderActions.current.invoke(this, conversation)
                var menu by remember { mutableStateOf(false) }
                Box {
                    AppIconButton(AppIcons.More, brandString(R.string.action_more), { menu = true })
                    AppMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        if (live) AppMenuItem(brandString(R.string.chat_view_profile)) { menu = false; actions.openProfile() }
                        if (live && first == null) {
                            AppMenuItem(brandString(if (conversation.muted) R.string.chat_unmute else R.string.chat_mute)) { menu = false; actions.setMuted(!conversation.muted) }
                            AppMenuItem(brandString(R.string.chat_date_safety)) { menu = false; onSheet(ChatSheet.DateSafety) }
                        }
                        if (first != null && !first.theirs) AppMenuItem(brandString(R.string.first_withdraw)) { menu = false; actions.withdrawFirst() }
                        AppMenuItem(brandString(R.string.chat_report)) { menu = false; onSheet(ChatSheet.Report(null)) }
                        AppMenuItem(brandString(R.string.chat_block), danger = true) { menu = false; onSheet(ChatSheet.Block) }
                        if (live && first == null) AppMenuItem(brandString(R.string.chat_unmatch), danger = true) { menu = false; onSheet(ChatSheet.Unmatch) }
                    }
                }
            }
        },
    ) {
        if (conversation != null) {
            val status = if (state.ended) null else peerStatus(state)
            val openProfile = brandString(R.string.chat_view_profile)
            Row(
                Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(t.radii.sm))
                    .clickable(onClickLabel = openProfile, onClick = actions::openProfile)
                    .padding(vertical = ChatLayout.whoPad),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(ChatLayout.whoGap),
            ) {
                Avatar(ChatLayout.avatar, photo = conversation.peer.photo?.let { photo -> { PhotoImage(photo, null, Modifier.fillMaxSize(), alignment = AvatarFocus) } })
                Column(Modifier.weight(1f, fill = false)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(ChatLayout.nameGap)) {
                        Text(
                            conversation.peer.name,
                            style = t.type.h3,
                            color = t.colors.text,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false).semantics { heading() },
                        )
                        if (conversation.peer.verified) VerifiedBadge(ChatLayout.badge)
                    }
                    AnimatedVisibility(status != null) {
                        Text(
                            status?.text.orEmpty(),
                            style = t.type.caption,
                            color = if (status?.live == true) t.colors.onlineText else t.colors.text2,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        } else {
            Box(Modifier.weight(1f))
        }
    }
}

/**
 * The composer (`.cbar`): the field (52 dp, `--surface-field` with
 * `--field-line`, `--r-button` but never rounder than its one-line height,
 * «یه پیام بفرست…»), growing to five lines, and the 52 dp send button at the
 * end: `--surface-2` while there is nothing to send, `--primary-fill` with
 * `--on-primary` once there is. While the field is empty and [onRecord] is
 * given, the button records a voice message instead (the microphone). The
 * count shows near the limit. A photo, GIF or microphone button whose kind
 * [allowed] says the plan does not give carries a small lock ([MediaButton]).
 */
@Composable
private fun Composer(
    text: String,
    max: Int,
    onText: (String) -> Unit,
    onSend: () -> Unit,
    onRecord: (() -> Unit)? = null,
    onPhoto: (() -> Unit)? = null,
    onGif: (() -> Unit)? = null,
    allowed: ChatMedia = ChatMedia(),
) {
    val t = AppTheme.template
    val number = rememberNumbers()
    val shape = RoundedCornerShape(min(t.radii.button, ChatLayout.composer / 2))
    val canSend = text.isNotBlank()
    // The design's 24 dp under the field holds its gesture bar: the navigation bar's own
    // height (already under the composer) comes off it, and over the keyboard a small gap.
    val density = LocalDensity.current
    val navigation = with(density) { WindowInsets.navigationBars.getBottom(density).toDp() }
    val keyboard = WindowInsets.ime.getBottom(density) > 0
    val bottom = if (keyboard) ChatLayout.composerMinBottom else maxOf(ChatLayout.composerMinBottom, ChatLayout.composerBottom - navigation)
    Column(Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, top = ChatLayout.composerTop, bottom = bottom)) {
        if (text.length >= max - COUNTER_AT) {
            Text(
                brandString(R.string.chat_counter, number(text.length), number(max)),
                style = t.type.caption,
                color = if (text.length >= max) t.colors.error else t.colors.text3,
                modifier = Modifier.align(Alignment.End).padding(bottom = ChatLayout.counterGap),
            )
        }
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(ChatLayout.composerGap)) {
            if (onPhoto != null) {
                val locked = !allowed.photos
                MediaButton(brandString(if (locked) R.string.chat_photo_send_locked else R.string.chat_photo_send), locked, PHOTO_TAG, onPhoto) {
                    Icon(AppIcons.Image, contentDescription = null, tint = t.colors.text2, modifier = Modifier.size(ChatLayout.sendIcon))
                }
            }
            if (onGif != null) {
                val locked = !allowed.gifs
                MediaButton(brandString(if (locked) R.string.chat_gif_open_locked else R.string.chat_gif_open), locked, GIF_TAG, onGif) {
                    // The word is the same in every language; drawn as a small framed label.
                    Text(
                        "GIF",
                        style = t.type.caption,
                        color = t.colors.text2,
                        modifier = Modifier
                            .border(ChatLayout.gifStroke, t.colors.text2, RoundedCornerShape(ChatLayout.gifCorner))
                            .padding(horizontal = ChatLayout.gifPadH, vertical = ChatLayout.gifPadV),
                    )
                }
            }
            val hint = brandString(R.string.chat_composer_hint)
            BasicTextField(
                value = text,
                onValueChange = { onText(it.take(max)) },
                // The draft follows the direction of what is typed, not the app's.
                textStyle = t.type.field.copy(color = t.colors.text, textDirection = TextDirection.Content),
                cursorBrush = SolidColor(t.colors.caret),
                maxLines = COMPOSER_LINES,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = ChatLayout.composer)
                    .background(t.colors.surfaceField, shape)
                    .insetShadow(shape, t.shadows.fieldLine)
                    .semantics { contentDescription = hint },
                decorationBox = { field ->
                    Box(Modifier.padding(horizontal = ChatLayout.fieldPadH, vertical = ChatLayout.fieldPadV), contentAlignment = Alignment.CenterStart) {
                        if (text.isEmpty()) Text(hint, style = t.type.fieldPlaceholder, color = t.colors.text3, maxLines = 1)
                        field()
                    }
                },
            )
            if (!canSend && onRecord != null) {
                val locked = !allowed.voice
                MediaButton(
                    brandString(if (locked) R.string.chat_voice_record_locked else R.string.chat_voice_record),
                    locked,
                    RECORD_TAG,
                    onRecord,
                    fill = t.colors.surface2,
                ) {
                    Icon(AppIcons.Mic, contentDescription = null, tint = t.colors.text, modifier = Modifier.size(ChatLayout.sendIcon))
                }
            } else {
                val send = brandString(R.string.chat_send)
                Box(
                    Modifier
                        .size(ChatLayout.composer)
                        .clip(CircleShape)
                        .then(if (canSend) Modifier.background(t.paints.primaryFill, CircleShape) else Modifier.background(t.colors.surface2, CircleShape))
                        .clickable(enabled = canSend, role = androidx.compose.ui.semantics.Role.Button, onClick = onSend)
                        .semantics { contentDescription = send },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(AppIcons.Forward, contentDescription = null, tint = if (canSend) t.colors.onPrimary else t.colors.text3, modifier = Modifier.size(ChatLayout.sendIcon))
                }
            }
        }
    }
}

/**
 * A round button beside the field (photo, GIF, the microphone) labelled
 * [label] for TalkBack. [locked]: the plan does not give it; a small lock
 * sits at its corner and a tap opens the plans ([onClick] does).
 */
@Composable
private fun MediaButton(
    label: String,
    locked: Boolean,
    tag: String,
    onClick: () -> Unit,
    fill: Color? = null,
    content: @Composable () -> Unit,
) {
    val seePlans = brandString(R.string.upsell_see_plans)
    Box(Modifier.size(ChatLayout.composer)) {
        Box(
            Modifier
                .fillMaxSize()
                .clip(CircleShape)
                .then(if (fill != null) Modifier.background(fill, CircleShape) else Modifier)
                .clickable(onClickLabel = if (locked) seePlans else null, role = Role.Button, onClick = onClick)
                .semantics { contentDescription = label }
                .testTag(tag),
            contentAlignment = Alignment.Center,
        ) {
            content()
        }
        if (locked) LockBadge(Modifier.align(Alignment.BottomEnd).testTag(tag + LOCK_TAG_SUFFIX))
    }
}

/** The plan's lock on a media button: a padlock on `--surface-2`, ringed in the page's colour so it stands off the button. */
@Composable
private fun LockBadge(modifier: Modifier) {
    val t = AppTheme.template
    Box(
        modifier
            .size(ChatLayout.lockBadge)
            .background(t.colors.bg, CircleShape)
            .padding(ChatLayout.lockRing)
            .background(t.colors.surface2, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(AppIcons.Lock, contentDescription = null, tint = t.colors.text2, modifier = Modifier.size(ChatLayout.lockIcon))
    }
}

private const val COUNTER_AT = 100
private const val COMPOSER_LINES = 5

/** Test tags of the voice controls. */
internal const val RECORD_TAG = "chat.record"
internal const val PHOTO_TAG = "chat.photo"

/** Added to a media button's tag: its lock, while the plan does not give it. */
internal const val LOCK_TAG_SUFFIX = ".lock"
internal const val RECORDING_SEND_TAG = "chat.recording.send"
internal const val RECORDING_CANCEL_TAG = "chat.recording.cancel"

/**
 * In place of the composer while a recording runs: throw it away, how long
 * it has run (a dot that follows the voice), send it. Two minutes at most:
 * the recording then stops and is sent on its own.
 */
@Composable
private fun RecordingBar(recording: RecordingState, onCancel: () -> Unit, onSend: () -> Unit) {
    val t = AppTheme.template
    val language = app.core.feature.call.rememberLanguage()
    val density = LocalDensity.current
    val navigation = with(density) { WindowInsets.navigationBars.getBottom(density).toDp() }
    val bottom = maxOf(ChatLayout.composerMinBottom, ChatLayout.composerBottom - navigation)
    val shape = RoundedCornerShape(min(t.radii.button, ChatLayout.composer / 2))
    Row(
        Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, top = ChatLayout.composerTop, bottom = bottom),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(ChatLayout.composerGap),
    ) {
        val cancel = brandString(R.string.chat_voice_cancel)
        Box(
            Modifier
                .size(ChatLayout.composer)
                .clip(CircleShape)
                .background(t.colors.surface2, CircleShape)
                .clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onCancel)
                .semantics { contentDescription = cancel }
                .testTag(RECORDING_CANCEL_TAG),
            contentAlignment = Alignment.Center,
        ) {
            Icon(AppIcons.Trash, contentDescription = null, tint = t.colors.error, modifier = Modifier.size(ChatLayout.sendIcon))
        }
        val elapsed = app.core.feature.call.callDuration(recording.elapsedMs / 1000, language)
        val label = brandString(R.string.chat_voice_recording, elapsed)
        Row(
            Modifier
                .weight(1f)
                .heightIn(min = ChatLayout.composer)
                .background(t.colors.surfaceField, shape)
                .insetShadow(shape, t.shadows.fieldLine)
                .padding(horizontal = ChatLayout.fieldPadH)
                .semantics(mergeDescendants = true) { contentDescription = label },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(ChatLayout.recordingGap),
        ) {
            // The dot grows with the voice: the person sees the microphone hears them.
            val dot = ChatLayout.recordingDot * (0.6f + 0.4f * recording.level)
            Box(Modifier.size(ChatLayout.recordingDot), contentAlignment = Alignment.Center) {
                Box(Modifier.size(dot).background(t.colors.error, CircleShape))
            }
            Text(elapsed, style = t.type.bodyStrong, color = t.colors.text)
            Text(
                brandString(R.string.chat_voice_recording_hint),
                style = t.type.bodySm,
                color = t.colors.text3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        val send = brandString(R.string.chat_voice_send)
        Box(
            Modifier
                .size(ChatLayout.composer)
                .clip(CircleShape)
                .background(t.paints.primaryFill, CircleShape)
                .clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onSend)
                .semantics { contentDescription = send }
                .testTag(RECORDING_SEND_TAG),
            contentAlignment = Alignment.Center,
        ) {
            Icon(AppIcons.Forward, contentDescription = null, tint = t.colors.onPrimary, modifier = Modifier.size(ChatLayout.sendIcon))
        }
    }
}

@Composable
private fun EndedBar() {
    val t = AppTheme.template
    Column(
        Modifier.fillMaxWidth().background(t.colors.surface2).padding(horizontal = Space.gutter, vertical = ChatLayout.endedPad),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(brandString(R.string.chat_ended_title), style = t.type.bodyStrong, color = t.colors.text, textAlign = TextAlign.Center)
        Text(brandString(R.string.chat_ended_body), style = t.type.bodySm, color = t.colors.text2, textAlign = TextAlign.Center)
    }
}

/** The thread's layout, from the design's board (`.appbar .who`, `.cbar`). */
private object ChatLayout {
    val avatar = 40.dp
    val whoGap = 10.dp
    val whoPad = 4.dp
    val nameGap = 6.dp
    val badge = 16.dp
    val composer = 52.dp
    val composerGap = 8.dp
    val composerTop = 8.dp

    /** The composer's bottom 24 dp over the screen's edge on the design's phone (its gesture bar inside). */
    val composerBottom = 24.dp
    val composerMinBottom = 8.dp
    val counterGap = 4.dp
    val sendIcon = 22.dp
    val fieldPadH = 18.dp
    val fieldPadV = 12.dp
    val endedPad = 16.dp
    val snackbarGap = 12.dp
    val recordingDot = 12.dp
    val recordingGap = 10.dp
    val gifStroke = 1.5.dp
    val gifCorner = 4.dp
    val gifPadH = 4.dp
    val gifPadV = 1.dp
    val lockBadge = 20.dp
    val lockRing = 2.dp
    val lockIcon = 12.dp
}

/** The copy action, shared by the message sheet. */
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

