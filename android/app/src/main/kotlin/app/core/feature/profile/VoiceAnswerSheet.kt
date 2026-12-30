@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.profile

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import app.core.R
import app.core.feature.call.callDuration
import app.core.feature.call.rememberLanguage
import app.core.feature.card.RecordingCard
import app.core.feature.card.VoiceFrame
import app.core.feature.card.WAVE_BARS
import app.core.feature.card.rememberNumbers
import app.core.feature.card.rememberVoiceFill
import app.core.feature.card.rememberWave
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
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import kotlinx.coroutines.flow.MutableStateFlow
import java.io.File
import kotlin.math.sqrt

/**
 * A voice answer: the question as the title and what it asks for (up to 30
 * seconds, shown once checked), then the card others will hear it on. While
 * it is recorded the card draws the voice as it comes in, with the time so
 * far against the limit (it stops on its own there); after that it is the
 * page's own player, to listen to before «ذخیره». The round button under it
 * records, stops and records anew; an answer already there can be removed.
 * The microphone is asked for on the first recording.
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
    onSave: () -> Unit,
    onRemove: () -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    var refused by remember { mutableStateOf(false) }
    val start = {
        player?.stop()
        onRecord()
    }
    val askMicrophone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        refused = !granted
        if (granted) start()
    }
    val record: () -> Unit = {
        refused = false
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) start() else askMicrophone.launch(Manifest.permission.RECORD_AUDIO)
    }

    AppBottomSheet(onDismissRequest = onDismiss, dismissible = !saving) {
        SheetBody(
            title = question,
            body = brandString(R.string.edit_voice_hint),
            action = brandString(R.string.edit_save),
            onAction = onSave,
            actionEnabled = !retired && draft.take != null && !draft.recording,
            actionLoading = saving,
        ) {
            AnswerInVoice(existing, draft, player, takeFile, enabled = !saving)
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                RecordButton(draft, again = draft.take != null || existing != null, enabled = !retired && !saving, onRecord = record, onStop = onStop)
            }
            val problem = when {
                refused -> brandString(R.string.edit_voice_mic_refused)
                draft.micBusy -> brandString(R.string.chat_voice_mic_busy)
                draft.tooShort -> brandString(R.string.edit_voice_too_short)
                else -> error
            }
            if (problem != null) HelperLine(problem, Modifier.padding(top = VoiceSheetLayout.errorTop), error = true)
            if (existing != null) {
                TextAction(brandString(R.string.edit_remove), onRemove, Modifier.align(Alignment.CenterHorizontally), kind = TextActionKind.Destructive, enabled = !saving && !draft.recording)
            }
        }
    }
}

/** The card with the voice on it: the one being recorded, the take just made, or the answer there is. */
@Composable
private fun AnswerInVoice(existing: OwnPrompt?, draft: VoiceDraft, player: ProfileVoice?, takeFile: suspend () -> File?, enabled: Boolean) {
    val number = rememberNumbers()
    val playback by (player?.state ?: remember { MutableStateFlow<VoicePlayback?>(null) }).collectAsState()
    val stored = existing?.audioUrl
    val take = draft.take
    val heard = brandString(R.string.edit_voice_heard)
    when {
        take != null -> {
            val key = takeKey(take.local)
            val wave = remember(take) { waveOf(draft.heard.map(::loudness), WAVE_BARS) }
            RecordingCard(heard, wave, take.durationMs.toInt(), number, playback?.takeIf { it.key == key }, enabled && player != null) { player?.toggleFile(key, take.durationMs, takeFile) }
        }
        !draft.recording && stored != null ->
            RecordingCard(heard, rememberWave(existing.promptId), existing.audioMs, number, playback?.takeIf { it.key == ProfileVoice.keyOf(stored) }, enabled && player != null) {
                player?.toggle(stored, existing.audioMs?.toLong())
            }
        else -> {
            val language = rememberLanguage()
            val soFar = if (draft.recording) draft.elapsedMs / 1_000 else 0
            VoiceFrame(
                question = brandString(if (draft.recording) R.string.edit_voice_recording else R.string.edit_voice_ready),
                levels = { lastOf(draft.heard, WAVE_BARS).map(::loudness) },
                played = { 1f },
                end = brandString(R.string.edit_voice_elapsed, callDuration(soFar, language), callDuration(VoicePromptUploads.MAX_MS / 1_000, language)),
                player = {},
                corner = {},
            )
        }
    }
}

/** How loud a level sounds: a voice seldom comes near the microphone's full reach. */
private fun loudness(level: Float): Float = sqrt(level.coerceIn(0f, 1f))

/** The last [bars] of what was [heard], silence before it. */
internal fun lastOf(heard: List<Float>, bars: Int): List<Float> = List(bars) { heard.getOrElse(heard.size - bars + it) { 0f } }

/** All that was [heard] in [bars] bars, the loudest of them full: a quiet voice has a wave too. */
internal fun waveOf(heard: List<Float>, bars: Int): List<Float> {
    if (heard.isEmpty()) return List(bars) { 0f }
    val loudest = maxOf(heard.max(), QUIET)
    return List(bars) { bar ->
        val from = bar * heard.size / bars
        val to = maxOf(from + 1, (bar + 1) * heard.size / bars)
        heard.subList(from, to).max() / loudest
    }
}

/** Under this it is the room that is heard, not a voice. */
private const val QUIET = 0.25f

/** The round button and its word: the microphone to start, a square to stop, a quieter microphone to start [again]. A ring follows the voice. */
@Composable
private fun RecordButton(draft: VoiceDraft, again: Boolean, enabled: Boolean, onRecord: () -> Unit, onStop: () -> Unit) {
    val t = AppTheme.template
    val recording = draft.recording
    val quiet = again && !recording
    val label = brandString(if (recording) R.string.edit_voice_stop else if (again) R.string.edit_voice_again else R.string.edit_voice_record)
    val violet = rememberVoiceFill()
    // The violet of the card it fills; over it, coming and going, the red of a stop or the quiet tint of doing it once more.
    val cover = animateColorAsState(if (recording) t.colors.error else if (quiet) t.tints.violet.fill else t.colors.error.copy(alpha = 0f), tween(Motion.SHORT_MS), label = "cover")
    val ink = if (quiet) t.tints.violet.ink else Color.White
    val loud = animateFloatAsState(if (recording && !LocalReducedMotion.current) loudness(draft.level) else 0f, tween(VoiceSheetLayout.TICK_MS, easing = LinearEasing), label = "loud")
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed, 0.92f)
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(VoiceSheetLayout.wordTop), modifier = Modifier.padding(top = VoiceSheetLayout.buttonTop)) {
        Box(
            Modifier
                .size(VoiceSheetLayout.button)
                .graphicsLayer {
                    scaleX = scale.value
                    scaleY = scale.value
                    alpha = if (enabled) 1f else VoiceSheetLayout.OFF
                }
                .drawBehind {
                    val ring = VoiceSheetLayout.ring.toPx() * loud.value
                    if (ring > 0f) drawCircle(cover.value, size.minDimension / 2f + ring, alpha = VoiceSheetLayout.RING)
                    drawCircle(violet)
                    drawCircle(cover.value)
                }
                .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button, onClick = if (recording) onStop else onRecord)
                .semantics { contentDescription = label },
            contentAlignment = Alignment.Center,
        ) {
            AnimatedContent(
                recording,
                transitionSpec = { (scaleIn(tween(Motion.SHORT_MS), 0.6f) + fadeIn(tween(Motion.SHORT_MS))) togetherWith (scaleOut(tween(Motion.INSTANT_MS), 0.6f) + fadeOut(tween(Motion.INSTANT_MS))) },
                contentAlignment = Alignment.Center,
                label = "sign",
            ) { on ->
                Box(Modifier.size(VoiceSheetLayout.icon), contentAlignment = Alignment.Center) {
                    if (on) {
                        Box(Modifier.size(VoiceSheetLayout.stop).background(ink, RoundedCornerShape(VoiceSheetLayout.stopCorner)))
                    } else {
                        Icon(AppIcons.Mic, contentDescription = null, tint = ink, modifier = Modifier.size(VoiceSheetLayout.icon))
                    }
                }
            }
        }
        // The button says it itself.
        Text(label, style = t.type.chipStrong, color = t.colors.text2, modifier = Modifier.clearAndSetSemantics { })
    }
}

/** The player's key of a take not saved yet (never the same as a link's). */
internal fun takeKey(local: String): String = "take:$local"

private object VoiceSheetLayout {
    val button = 72.dp
    val buttonTop = 24.dp
    val ring = 14.dp
    val icon = 30.dp
    val stop = 22.dp
    val stopCorner = 5.dp
    val wordTop = 10.dp
    val errorTop = 8.dp

    /** How often the microphone is asked how loud it is. */
    const val TICK_MS = 100
    const val RING = 0.2f
    const val OFF = 0.4f
}
