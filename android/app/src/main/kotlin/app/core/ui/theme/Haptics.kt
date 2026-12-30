package app.core.ui.theme

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.remember
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback

/** What a touch is felt as. One word per event, so the same thing feels the same everywhere. */
enum class Touch(internal val type: HapticFeedbackType) {
    /** A button that acts at once (send, open). */
    Tap(HapticFeedbackType.VirtualKey),

    /** Something else is chosen: a tab, a chip, the next photo, a step of a slider. */
    Select(HapticFeedbackType.SegmentTick),

    /** A drag has gone far enough to act when let go. */
    Threshold(HapticFeedbackType.GestureThresholdActivate),

    /** A like, a message sent, a match, a purchase: it happened. */
    Success(HapticFeedbackType.Confirm),

    /** Refused: a wrong code, the end of the photos. */
    Refuse(HapticFeedbackType.Reject),

    /** Something was lifted to be moved, or its menu opened. */
    Lift(HapticFeedbackType.LongPress),
}

/** The app's one way to the phone's vibration; silent where the reader turned touch feedback off. */
@Stable
class Haptics internal constructor(private val feedback: HapticFeedback) {
    operator fun invoke(touch: Touch) = feedback.performHapticFeedback(touch.type)
}

@Composable
fun rememberHaptics(): Haptics {
    val feedback = LocalHapticFeedback.current
    return remember(feedback) { Haptics(feedback) }
}
