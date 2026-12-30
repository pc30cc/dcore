package app.core.feature.hide

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.R
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.onboarding.Gap
import app.core.feature.onboarding.OnboardingLayout
import app.core.feature.onboarding.OnboardingPage
import app.core.feature.onboarding.StepOpening
import app.core.feature.settings.PageIcons
import app.core.i18n.brandString
import app.core.ui.components.IconTile
import app.core.ui.components.PrimaryButton
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.Unfolding
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import java.time.Instant
import java.time.LocalDate

/**
 * «فامیل و همکارها تو رو نبینن؟», asked once in sign-up, before the first
 * photo: whoever fears being seen here by somebody they know can do
 * something about it while nobody can see them yet. [onDone] goes on, with
 * people on the list or without.
 */
@Composable
fun HideOfferStep(onDone: () -> Unit) {
    val model = rememberHideModel()
    val list by model.list.collectAsStateWithLifecycle()
    val form by model.form.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.open() }
    HideOfferPage(list, form, model, onContacts = rememberContactPick(onPicked = model::picked, onMissing = model::missing), onDone = onDone)
}

/**
 * The page in the look of the steps around it. With somebody on the list it
 * shows them, and its main button goes on instead of asking again. It goes on
 * once every number is answered: nobody leaves here believing something that
 * did not happen.
 */
@Composable
internal fun HideOfferPage(
    list: HiddenList,
    form: HideForm,
    steps: HideSteps,
    onContacts: () -> Unit,
    onDone: () -> Unit,
    now: Instant = rememberMinuteNow(),
    today: LocalDate = rememberToday(now),
) {
    val rows = list.rows
    val pause = list.pause?.takeIf { it.until.isAfter(now) }
    var choosing by rememberSaveable { mutableStateOf(false) }
    var good by remember { mutableStateOf<HideWord?>(null) }
    // From the first number on, written or chosen, the page is nobody else's to see; nor is whose number was not taken.
    if (rows.isNotEmpty() || form.open || list.words.isNotEmpty()) SecureWindow()
    OnboardingPage(
        title = brandString(R.string.hide_offer_title),
        modifier = Modifier.testTag(HIDE_OFFER_TAG),
        opening = StepOpening(brandString(R.string.hide_offer_kicker), R.drawable.empty_views),
        subtitle = brandString(R.string.hide_offer_line),
        actions = {
            if (rows.isEmpty()) {
                PrimaryButton(brandString(R.string.hide_offer_add), { choosing = true }, enabled = pause == null)
                Gap(OfferLayout.quietTop)
                TextAction(brandString(R.string.hide_offer_later), onDone, kind = TextActionKind.Neutral)
            } else {
                PrimaryButton(brandString(R.string.onboarding_continue), onDone, loading = list.coming.isNotEmpty())
                Gap(OfferLayout.quietTop)
                TextAction(brandString(R.string.hide_another), { choosing = true }, kind = TextActionKind.Neutral, enabled = pause == null)
            }
        },
    ) {
        Gap(OnboardingLayout.groupTop)
        val said = when {
            pause != null -> saidOf(pause, now).line
            // About the last number only: with the next on its way, or the row taken off again, it would not be true.
            good?.about != list.last -> null
            good is HideWord.There -> brandString(R.string.hide_there)
            else -> brandString(R.string.hide_done)
        }
        val last = remember { arrayOf(said) }
        if (said != null) last[0] = said
        // With large letters the page is full, and the row itself is what is to be seen.
        val room = list.coming.isNotEmpty() && LocalDensity.current.fontScale < LARGE_TEXT
        ListPlace(rows) { shown ->
            Column(Modifier.fillMaxWidth()) {
                // Over the list, where the last one came in: under a long one nobody would see it. Its line is kept free while a number is on its way, and nothing moves when the word comes.
                Unfolding(said != null || (shown.isNotEmpty() && room)) {
                    OfferNote(last[0] ?: brandString(R.string.hide_done), said = said != null, done = pause == null)
                }
                if (shown.isEmpty()) Promises() else HiddenRows(shown, steps, today)
            }
        }
    }

    if (choosing) WaysSheet(onContacts = onContacts, onWrite = steps::write, onDismiss = { choosing = false })
    if (form.open) WriteSheet(form, pause, now, steps)
    // Switched off before anybody was added: there is nothing to say about it, and sign-up goes on.
    val over = list.unread == HideRefusal.Off && rows.isEmpty() && list.words.isEmpty()
    LaunchedEffect(over) { if (over) onDone() }
    if (!over) HideWords(list, form, off = false, now = now, steps = steps, onOff = onDone, onGood = { good = it })
}

/** What somebody wants to be sure of before they add their family here: their contacts are not read, and nobody hears of it. */
@Composable
private fun Promises() {
    val tints = AppTheme.template.tints
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Space.md)) {
        Promise(HideIcons.Contacts, tints.violet, brandString(R.string.hide_offer_unread))
        Promise(PageIcons.BellOff, tints.mint, brandString(R.string.hide_offer_untold))
    }
}

@Composable
private fun Promise(icon: ImageVector, tint: Tint, text: String) {
    val t = AppTheme.template
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.md)) {
        IconTile(icon, tint)
        Text(text, style = t.type.body.evenLines(), color = t.colors.text, modifier = Modifier.weight(1f))
    }
}

/** What there is to say about the last number, over the people it joined; until it is [said], only the room for it. */
@Composable
private fun OfferNote(text: String, said: Boolean, done: Boolean) {
    val t = AppTheme.template
    val shown = animateFloatAsState(if (said) 1f else 0f, tween(Motion.SHORT_MS), label = "note")
    Row(
        Modifier
            .fillMaxWidth()
            .padding(start = Space.xs, end = Space.xs, bottom = OfferLayout.underNote)
            .graphicsLayer { alpha = shown.value }
            .then(if (said) Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite } else Modifier.clearAndSetSemantics {}),
        horizontalArrangement = Arrangement.spacedBy(Space.sm),
    ) {
        LineIcon(if (done) AppIcons.Check else AppIcons.Clock, t.type.bodySm, if (done) t.tints.mint.ink else t.colors.text3, OfferLayout.noteIcon)
        Text(text, style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.weight(1f))
    }
}

internal const val HIDE_OFFER_TAG = "hide.offer"

private object OfferLayout {
    val quietTop = 8.dp
    val underNote = 14.dp
    val noteIcon = 20.dp
}
