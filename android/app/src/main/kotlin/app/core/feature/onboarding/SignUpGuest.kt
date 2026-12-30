package app.core.feature.onboarding

import androidx.compose.runtime.Composable

/**
 * A question another part of the app asks during sign-up, once: a page of its
 * own just ahead of the step [before], or, without one, after the last step.
 * Whoever hands it to [OnboardingRoute] decides whether it is asked at all: it
 * is on the list only while its switch is on, and taking it off the list while
 * it is in front moves the person on.
 *
 * The [page] is best an [OnboardingPage]: it then has the photograph, the way
 * so far, back and the motion of the steps around it without asking for them.
 * It calls `onDone` when its question is answered or passed over; what the
 * answer does is its own affair, and so is saying what went wrong. It may be
 * shown again after the app was closed on it, never after `onDone`.
 */
class SignUpGuest(id: String, before: OnboardingStep?, val page: @Composable (onDone: () -> Unit) -> Unit) {
    val stop = GuestStop(id, before)
}
