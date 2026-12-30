@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.profile

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.goalTint
import app.core.feature.card.intentionIcon
import app.core.feature.card.intentionLabel
import app.core.feature.card.of
import app.core.feature.onboarding.AnswerCard
import app.core.feature.onboarding.AnswerFaces
import app.core.i18n.brandString
import app.core.model.Catalog
import app.core.model.Gender
import app.core.model.Intention
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.SheetBody
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme

/** Whom one can want to meet: sign-up's three answers, with its faces. */
internal enum class Meets(
    val genders: Set<Gender>,
    @param:StringRes val label: Int,
    @param:StringRes val about: Int,
    @param:DrawableRes val face: Int,
    @param:DrawableRes val second: Int? = null,
) {
    Women(setOf(Gender.Woman), R.string.interest_women, R.string.interest_women_about, R.drawable.signup_face_woman),
    Men(setOf(Gender.Man), R.string.interest_men, R.string.interest_men_about, R.drawable.signup_face_man),
    Everyone(setOf(Gender.Woman, Gender.Man), R.string.interest_everyone, R.string.interest_everyone_about, R.drawable.signup_face_man, R.drawable.signup_face_woman),
    ;

    companion object {
        /** The answer [genders] stand for; null while there is none. */
        fun of(genders: Set<Gender>): Meets? = entries.firstOrNull { it.genders == genders }
    }
}

/** What one can look for, in sign-up's order, each with the line that says what it means. */
internal val GOALS: List<Pair<Intention, Int>> = listOf(
    Intention.Serious to R.string.intention_serious_about,
    Intention.Marriage to R.string.intention_marriage_about,
    Intention.Friendship to R.string.intention_friendship_about,
    Intention.NotSure to R.string.intention_not_sure_about,
)

/** An answer to what one looks for, as a sign: its icon in its own colour, on the card of that colour ([onTint]) or by itself. */
@Composable
internal fun GoalSign(goal: Intention?, onTint: Boolean) {
    val tint = AppTheme.template.tints.of(goalTint(goal ?: Intention.Unknown))
    Box(Modifier.size(ChoiceLayout.sign).background(if (onTint) tint.ink.copy(alpha = ChoiceLayout.ON_TINT) else tint.fill, CircleShape), contentAlignment = Alignment.Center) {
        Icon(goal?.let(::intentionIcon) ?: AppIcons.HeartLine, contentDescription = null, tint = tint.ink, modifier = Modifier.size(ChoiceLayout.icon))
    }
}

/** What they look for: sign-up's four answers and «ذخیره». */
@Composable
internal fun GoalSheet(current: Intention?, catalog: Catalog, saving: Boolean, error: String?, onDismiss: () -> Unit, onSave: (Intention) -> Unit) {
    var chosen by rememberSaveable { mutableStateOf(current?.takeIf { it != Intention.Unknown }) }
    ChoiceSheet(brandString(R.string.onboarding_goal_title), brandString(R.string.onboarding_goal_body), chosen, saving, error, onDismiss, onSave) {
        GOALS.forEach { (goal, about) ->
            AnswerCard(intentionLabel(goal, catalog).orEmpty(), brandString(about), selected = chosen == goal, onClick = { chosen = goal }) { GoalSign(goal, onTint = false) }
        }
    }
}

/** Whom they want to meet: sign-up's three answers and «ذخیره». */
@Composable
internal fun MeetsSheet(current: Set<Gender>, saving: Boolean, error: String?, onDismiss: () -> Unit, onSave: (Set<Gender>) -> Unit) {
    var chosen by rememberSaveable { mutableStateOf(Meets.of(current)) }
    ChoiceSheet(brandString(R.string.onboarding_interest_title), null, chosen, saving, error, onDismiss, onSave = { onSave(it.genders) }) {
        Meets.entries.forEach { who ->
            AnswerCard(brandString(who.label), brandString(who.about), selected = chosen == who, onClick = { chosen = who }) { AnswerFaces(who.face, who.second) }
        }
    }
}

/** One question with a few answers to choose one of ([chosen], null for none yet), saved with the one button. */
@Composable
private fun <T : Any> ChoiceSheet(
    title: String,
    body: String?,
    chosen: T?,
    saving: Boolean,
    error: String?,
    onDismiss: () -> Unit,
    onSave: (T) -> Unit,
    answers: @Composable () -> Unit,
) {
    AppBottomSheet(onDismissRequest = onDismiss, dismissible = !saving) {
        SheetBody(
            title = title,
            body = body,
            action = brandString(R.string.edit_save),
            onAction = { chosen?.let(onSave) },
            actionEnabled = chosen != null,
            actionLoading = saving,
        ) {
            Column(Modifier.fillMaxWidth().selectableGroup(), verticalArrangement = Arrangement.spacedBy(ChoiceLayout.gap)) { answers() }
            SaveError(error)
        }
    }
}

private object ChoiceLayout {
    val gap = 10.dp

    /** As large as sign-up's faces, which stand in the same place. */
    val sign = 50.dp
    val icon = 26.dp
    const val ON_TINT = 0.12f
}
