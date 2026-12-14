@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.profile

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import app.core.R
import app.core.feature.call.callDuration
import app.core.feature.call.rememberLanguage
import app.core.i18n.brandString
import app.core.media.ProfileVoice
import app.core.media.VoicePlayback
import app.core.media.VoicePromptUploads
import app.core.model.OwnPrompt
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.HelperLine
import app.core.ui.components.SheetBody
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import kotlinx.coroutines.flow.MutableStateFlow
import java.io.File

/**
 * A voice answer: the question as the title and what it asks for (up to 30
 * seconds, shown once checked); the round button records and stops (it stops
 * on its own at 30 seconds), the time so far against the limit; then the
 * take to listen to, «دوباره ضبط کن» and «ذخیره». An answer already there can
 * be listened to and removed. The microphone is asked for on the first
 * recording.
 */
@Composable
internal fun VoiceAnswerSheet(
    question: String,
    retired: Boolean,
    existing: OwnPrompt?,
    draft: VoiceDraft,
    saving: Boolean,
    error: String?,
    player: ProfileVoice?,
    takeFile: suspend () -> File?,
    onRecord: () -> Unit,
    onStop: () -> Unit,
    onAgain: () -> Unit,
    onSave: () -> Unit,
    onRemove: () -> Unit,
    onDismiss: () -> Unit,
) {
    val t = AppTheme.template
    val language = rememberLanguage()
    val context = LocalContext.current
    var refused by remember { mutableStateOf(false) }
    val playback by (player?.state ?: remember { MutableStateFlow<VoicePlayback?>(null) }).collectAsState()
    val askMicrophone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        refused = !granted
        if (granted) {
            player?.stop()
            onRecord()
        }
    }
    val record: () -> Unit = {
        refused = false
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            player?.stop()
            onRecord()
        } else {
            askMicrophone.launch(Manifest.permission.RECORD_AUDIO)
        }
    }
    val limit = callDuration(VoicePromptUploads.MAX_MS / 1_000, language)

    AppBottomSheet(onDismissRequest = onDismiss, dismissible = !saving) {
        SheetBody(
            title = question,
            body = brandString(R.string.edit_voice_hint),
            action = brandString(R.string.edit_save),
            onAction = onSave,
            actionEnabled = !retired && draft.take != null && !draft.recording,
            actionLoading = saving,
        ) {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                RecordButton(recording = draft.recording, level = draft.level, enabled = !retired && !saving, onRecord = record, onStop = onStop)
                val shown = when {
                    draft.recording -> brandString(R.string.edit_voice_elapsed, callDuration(draft.elapsedMs / 1_000, language), limit)
                    draft.take != null -> callDuration((draft.take.durationMs + 999) / 1_000, language)
                    else -> brandString(R.string.edit_voice_elapsed, callDuration(0, language), limit)
                }
                Text(shown, style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.padding(top = VoiceSheetLayout.timeTop))
            }
            val take = draft.take
            when {
                take != null -> ListenRow(
                    playing = playback?.key == takeKey(take.local) && playback?.playing == true,
                    loading = playback?.key == takeKey(take.local) && playback?.loading == true,
                    enabled = player != null && !saving,
                    onToggle = { player?.toggleFile(takeKey(take.local), take.durationMs, takeFile) },
                )
                !draft.recording && existing?.audioUrl != null -> {
                    val url = existing.audioUrl
                    val key = ProfileVoice.keyOf(url)
                    ListenRow(
                        playing = playback?.key == key && playback?.playing == true,
                        loading = playback?.key == key && playback?.loading == true,
                        enabled = player != null && !saving,
                        onToggle = { player?.toggle(url, existing.audioMs?.toLong()) },
                    )
                }
            }
            val problem = when {
                refused -> brandString(R.string.edit_voice_mic_refused)
                draft.micBusy -> brandString(R.string.chat_voice_mic_busy)
                draft.tooShort -> brandString(R.string.edit_voice_too_short)
                else -> error
            }
            if (problem != null) HelperLine(problem, Modifier.padding(top = VoiceSheetLayout.errorTop), error = true)
            if (take != null || existing != null) {
                Row(Modifier.fillMaxWidth().padding(top = VoiceSheetLayout.actionsTop), horizontalArrangement = Arrangement.spacedBy(VoiceSheetLayout.actionsGap)) {
                    if (take != null) TextAction(brandString(R.string.edit_voice_again), onAgain, enabled = !saving)
                    if (existing != null) TextAction(brandString(R.string.edit_remove), onRemove, kind = TextActionKind.Destructive, enabled = !saving && !draft.recording)
                }
            }
        }
    }
}

/** The round record button: the microphone to start, a square to stop; while recording a ring follows the voice. */
@Composable
private fun RecordButton(recording: Boolean, level: Float, enabled: Boolean, onRecord: () -> Unit, onStop: () -> Unit) {
    val t = AppTheme.template
    val label = brandString(if (recording) R.string.edit_voice_stop else R.string.edit_voice_record)
    val ring = VoiceSheetLayout.button + VoiceSheetLayout.ringMax * (if (recording) level.coerceIn(0f, 1f) else 0f)
    Box(Modifier.padding(top = VoiceSheetLayout.buttonTop).size(VoiceSheetLayout.button + VoiceSheetLayout.ringMax), contentAlignment = Alignment.Center) {
        if (recording) Box(Modifier.size(ring).background(t.colors.error.copy(alpha = 0.18f), CircleShape))
        Box(
            Modifier
                .size(VoiceSheetLayout.button)
                .clip(CircleShape)
                .background(if (recording) t.colors.error else t.colors.primary, CircleShape)
                .clickable(enabled = enabled, role = Role.Button, onClick = if (recording) onStop else onRecord)
                .semantics { contentDescription = label }
                .testTag(if (recording) VOICE_STOP_TAG else VOICE_RECORD_TAG),
            contentAlignment = Alignment.Center,
        ) {
            if (recording) {
                Box(Modifier.size(VoiceSheetLayout.stop).background(t.colors.onPrimary, RoundedCornerShape(4.dp)))
            } else {
                Icon(AppIcons.Mic, contentDescription = null, tint = t.colors.onPrimary, modifier = Modifier.size(VoiceSheetLayout.icon))
            }
        }
    }
}

/** «گوش بده»: plays or pauses a recording (the take, or the answer already there). */
@Composable
private fun ListenRow(playing: Boolean, loading: Boolean, enabled: Boolean, onToggle: () -> Unit) {
    val t = AppTheme.template
    val label = brandString(if (playing) R.string.chat_voice_pause else R.string.edit_voice_listen)
    Row(
        Modifier
            .fillMaxWidth()
            .padding(top = VoiceSheetLayout.listenTop)
            .clip(RoundedCornerShape(t.radii.card))
            .background(t.colors.surface2)
            .clickable(enabled = enabled, role = Role.Button, onClick = onToggle)
            .padding(horizontal = VoiceSheetLayout.listenPadH, vertical = VoiceSheetLayout.listenPadV)
            .testTag(VOICE_LISTEN_TAG),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VoiceSheetLayout.listenGap),
    ) {
        Box(Modifier.size(VoiceSheetLayout.listenIcon), contentAlignment = Alignment.Center) {
            if (loading) {
                CircularProgressIndicator(color = t.colors.primary, strokeWidth = 2.dp, modifier = Modifier.size(VoiceSheetLayout.listenIcon))
            } else {
                Icon(if (playing) AppIcons.Pause else AppIcons.Play, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(VoiceSheetLayout.listenIcon))
            }
        }
        Text(label, style = t.type.bodyStrong, color = t.colors.text)
    }
}

/** The player's key of a take not saved yet (never the same as a link's). */
internal fun takeKey(local: String): String = "take:$local"

internal const val VOICE_RECORD_TAG = "voice-answer-record"
internal const val VOICE_STOP_TAG = "voice-answer-stop"
internal const val VOICE_LISTEN_TAG = "voice-answer-listen"

private object VoiceSheetLayout {
    val button = 72.dp
    val ringMax = 28.dp
    val icon = 30.dp
    val stop = 22.dp
    val buttonTop = 4.dp
    val timeTop = 8.dp
    val listenTop = 16.dp
    val listenPadH = 16.dp
    val listenPadV = 12.dp
    val listenGap = 12.dp
    val listenIcon = 22.dp
    val errorTop = 8.dp
    val actionsTop = 8.dp
    val actionsGap = 4.dp
}
