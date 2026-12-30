package app.core.feature.call

import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.layout.Row
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.ui.components.AppIconButton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.card.LocalOwnProfile
import app.core.feature.card.isolate
import app.core.feature.match.MatchPhoto
import app.core.feature.match.ownMatchPhoto
import app.core.i18n.brandString
import app.core.model.CallKind
import app.core.model.CallSwitches
import app.core.model.Conversation
import app.core.model.ConversationPatch
import app.core.model.ConversationState
import app.core.model.Id
import app.core.model.Photo
import app.core.net.ServerApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * The match's call switch: "Allow calls with {name}", one per conversation
 * (`PATCH /v1/conversations/:id {allowCalls}`). A call is possible only when
 * both turned it on; the server folds each person's general "accept calls"
 * setting into the same pair, so this phone only reads `callsAllowed`.
 *
 * The switch moves at once and says "Saving…"; a refusal puts it back and
 * says so. The server's answer (and the realtime `conversation` event both
 * phones get) is the truth; [updated] carries the answer for the conversation
 * list to keep.
 */
class CallConsent(
    private val apiOf: () -> ServerApi,
    private val scope: CoroutineScope,
    private val onChanged: (Conversation) -> Unit = {},
) {
    sealed interface Save {
        data class Saving(val allow: Boolean) : Save
        data class Failed(val allow: Boolean) : Save
    }

    private val _saves = MutableStateFlow<Map<Id, Save>>(emptyMap())
    val saves: StateFlow<Map<Id, Save>> = _saves.asStateFlow()

    private val _updated = MutableSharedFlow<Conversation>(extraBufferCapacity = 8)
    val updated: SharedFlow<Conversation> = _updated.asSharedFlow()

    /** What this phone shows for its own side of the switch: the save in flight, else the conversation's. */
    fun shownAllow(conversation: Conversation, saves: Map<Id, Save>): Boolean = when (val save = saves[conversation.id]) {
        is Save.Saving -> save.allow
        else -> conversation.callsAllowed.me
    }

    fun set(conversation: Conversation, allow: Boolean) {
        if (_saves.value[conversation.id] is Save.Saving) return
        _saves.update { it + (conversation.id to Save.Saving(allow)) }
        scope.launch {
            runCatchingUnlessCancelled { apiOf().updateConversation(conversation.id, ConversationPatch(allowCalls = allow)) }
                .onSuccess { changed ->
                    _saves.update { it - conversation.id }
                    onChanged(changed)
                    _updated.tryEmit(changed)
                }
                .onFailure { _saves.update { it + (conversation.id to Save.Failed(allow)) } }
        }
    }

    fun clearFailure(conversationId: Id) {
        _saves.update { if (it[conversationId] is Save.Failed) it - conversationId else it }
    }
}

/** What the chat header's call buttons show. */
data class CallHeaderState(
    val peerName: String,
    val both: Boolean,
    val switches: CallSwitches,
    val active: Boolean,
) {
    val canAudio: Boolean get() = active && both && switches.audio
    val canVideo: Boolean get() = active && both && switches.video

    /** Something to agree on: the two are still matched, and the panel has calls on at all. */
    val canAgree: Boolean get() = active && switches.any
}

/** Whether calls of either kind are on. */
internal val CallSwitches.any: Boolean get() = audio || video

/**
 * What "call back" on a line of [kind] places: the same, or a voice call where
 * the panel has turned video off since. Null while neither can be placed: a
 * voice call never becomes one with a camera.
 */
internal fun CallSwitches.callBack(kind: CallKind): CallKind? = when {
    kind == CallKind.Video && video -> CallKind.Video
    audio -> CallKind.Audio
    else -> null
}

/**
 * The call buttons of a conversation's header, with the match's call
 * settings: voice and video when both allow calls (and calls are on), else one
 * dimmed phone that opens the settings, where the switch is. [settingsOpen] can
 * be shared with the chat's own menu, which may open the same settings.
 */
@Composable
fun MatchCallActions(conversation: Conversation, settingsOpen: MutableState<Boolean> = remember { mutableStateOf(false) }) {
    val graph = LocalAppGraph.current
    val calls = graph.calls
    val config by graph.config.config.collectAsStateWithLifecycle()
    val saves by calls.consent.saves.collectAsStateWithLifecycle()
    LaunchedEffect(conversation) { calls.remember(conversation) }
    val switches = config?.calls ?: CallSwitches()
    val shownMe = calls.consent.shownAllow(conversation, saves)
    val header = CallHeaderState(
        peerName = conversation.peer.name,
        both = shownMe && conversation.callsAllowed.peer && saves[conversation.id] == null,
        switches = switches,
        active = conversation.state == ConversationState.Active,
    )
    val peer = remember(conversation) { conversation.callPeer() }
    CallHeaderButtons(header, onCall = { kind -> calls.controller.requestCall(peer, kind) }, onOpenSettings = { settingsOpen.value = true })
    if (settingsOpen.value) {
        val context = LocalContext.current
        var ready by remember { mutableStateOf(CallReadiness.of(context)) }
        LifecycleResumeEffect(Unit) {
            ready = CallReadiness.of(context)
            onPauseOrDispose { }
        }
        CallSettingsSheet(
            state = CallSettingsState(
                peerName = conversation.peer.name,
                allowMe = shownMe,
                allowPeer = conversation.callsAllowed.peer,
                saving = saves[conversation.id] is CallConsent.Save.Saving,
                failed = saves[conversation.id] is CallConsent.Save.Failed,
                switches = switches,
                active = conversation.state == ConversationState.Active,
                readiness = ready,
                photo = conversation.peer.photo,
                ownPhoto = rememberOwnPhoto(),
            ),
            onToggle = { allow -> calls.consent.set(conversation, allow) },
            onCall = { kind -> calls.controller.requestCall(peer, kind) },
            onEnableNotifications = { openNotificationSettings(context) },
            onAllowFullScreen = { openFullScreenSettings(context) },
            onDismiss = {
                calls.consent.clearFailure(conversation.id)
                settingsOpen.value = false
            },
        )
    }
}

/** The reader's own first photo, from the copy of their profile stored on the phone. */
@Composable
private fun rememberOwnPhoto(): Photo? {
    val read = LocalOwnProfile.current
    val photo = produceState<Photo?>(null, read) {
        val photos = runCatchingUnlessCancelled { read?.invoke() }.getOrNull()?.photos.orEmpty()
        value = (ownMatchPhoto(photos) { null } as? MatchPhoto.Remote)?.photo
    }
    return photo.value
}

/**
 * The header's buttons, from a state alone: video, then voice (`.appbar`), or
 * one quiet phone that opens the settings. Nothing while the panel has calls off.
 */
@Composable
fun CallHeaderButtons(state: CallHeaderState, onCall: (CallKind) -> Unit, onOpenSettings: () -> Unit) {
    val t = AppTheme.template
    val name = isolate(state.peerName)
    if (state.canAudio || state.canVideo) {
        Row {
            if (state.canVideo) {
                AppIconButton(AppIcons.Video, brandString(R.string.call_header_video, name), { onCall(CallKind.Video) }, Modifier.testTag(CallTags.HEADER_VIDEO))
            }
            if (state.canAudio) {
                AppIconButton(AppIcons.Phone, brandString(R.string.call_header_audio, name), { onCall(CallKind.Audio) }, Modifier.testTag(CallTags.HEADER_AUDIO))
            }
        }
    } else if (state.canAgree) {
        AppIconButton(AppIcons.Phone, brandString(R.string.call_header_off, name), onOpenSettings, Modifier.testTag(CallTags.HEADER_SETTINGS), tint = t.colors.text3)
    }
}

/** The app's notification settings, where notifications (and so rings) are turned on. */
internal fun openNotificationSettings(context: android.content.Context) {
    val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    } else {
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.fromParts("package", context.packageName, null))
    }
    runCatching { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}

/**
 * Gives the conversation screens their call parts: the header's call buttons
 * (with the match's call settings) and "call back" on a call line, which is
 * not offered while the panel has calls of its kind off. Wrapped around the app's
 * navigation, so every conversation on screen has them.
 */
@Composable
fun ProvideCallsToChat(content: @Composable () -> Unit) {
    val graph = LocalAppGraph.current
    val calls = graph.calls
    val config by graph.config.config.collectAsStateWithLifecycle()
    val switches = config?.calls ?: CallSwitches()
    val callBack = remember(calls, switches) {
        fun(line: CallKind): ((Conversation) -> Unit)? {
            val kind = switches.callBack(line) ?: return null
            return { conversation ->
                calls.remember(conversation)
                calls.controller.requestCall(conversation.callPeer(), kind)
            }
        }
    }
    androidx.compose.runtime.CompositionLocalProvider(
        app.core.feature.chat.LocalChatHeaderActions provides { conversation -> MatchCallActions(conversation) },
        app.core.feature.chat.LocalChatCallBack provides callBack,
        content = content,
    )
}
