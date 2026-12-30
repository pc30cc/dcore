package app.core.feature.onboarding

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.selectableGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.profile.littleRoom
import app.core.i18n.AppLanguage
import app.core.i18n.Digits
import app.core.i18n.JalaliDates
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.Gender
import app.core.model.Intention
import app.core.ui.components.AppDialog
import app.core.ui.components.PrimaryButton
import app.core.ui.components.RollingNumber
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import java.time.LocalDate
import java.util.Locale

// MARK: - Name

/**
 * The first name, typed large in a card edged in the accent; the keyboard
 * comes up at once and «ادامه» rides above it. How much room is left
 * («۱۷ / ۲۰») is said only once there is little of it.
 */
@Composable
fun NameStep(state: OnboardingUiState, model: OnboardingViewModel, chrome: StepChrome) {
    val t = AppTheme.template
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    val valid = model.nameValid(state.name)
    val showInvalid = state.name.isNotBlank() && !valid
    val title = brandString(R.string.onboarding_name_title)
    OnboardingPage(
        chrome = chrome,
        title = title,
        opening = StepOpening(brandString(R.string.onboarding_name_kicker), R.drawable.signup_name),
        subtitle = brandString(R.string.onboarding_name_body),
        error = if (showInvalid) brandString(R.string.onboarding_name_invalid) else stepErrorText(state.error),
        actions = { PrimaryButton(brandString(R.string.onboarding_continue), model::submitName, enabled = valid, loading = state.busy) },
    ) {
        Gap(OnboardingLayout.nameTop)
        val shape = RoundedCornerShape(SignUpLook.radius)
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = NameLayout.height)
                .background(t.colors.bg.copy(alpha = 0.6f), shape)
                .border(NameLayout.rule, if (showInvalid || state.error != null) SolidColor(t.colors.error) else t.paints.primaryRing, shape)
                .padding(horizontal = NameLayout.padX),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BasicTextField(
                value = state.name,
                onValueChange = model::nameChanged,
                singleLine = true,
                textStyle = t.type.h1.copy(color = t.colors.text),
                cursorBrush = SolidColor(t.colors.caret),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { if (valid) model.submitName() }),
                modifier = Modifier
                    .weight(1f)
                    .focusRequester(focus)
                    .semantics {
                        contentDescription = title
                        contentType = ContentType.PersonFirstName
                    },
            )
            NameRoom(state.name.trim().length)
        }
    }
}

/** «۱۷ / ۲۰» at the end of the field, near the limit only; red past it (a name from under an older, longer one). */
@Composable
private fun NameRoom(length: Int) {
    val t = AppTheme.template
    val max = OnboardingViewModel.NAME_MAX
    val language = screenLanguage()
    AnimatedVisibility(littleRoom(length, max), enter = fadeIn(tween(Motion.SHORT_MS)), exit = fadeOut(tween(Motion.SHORT_MS)), label = "nameRoom") {
        Text(
            brandString(R.string.onboarding_name_count, Numerals.format(length, language), Numerals.format(max, language)),
            style = t.type.bodySm,
            color = if (length > max) t.colors.error else t.colors.text2,
            modifier = Modifier.padding(start = NameLayout.countGap),
        )
    }
}

private object NameLayout {
    val height = 72.dp
    val padX = 20.dp
    val rule = 1.5.dp
    val countGap = 12.dp
}

// MARK: - Birth date

/**
 * The birth date on three wheels; once one has moved, the age it makes and
 * that it is kept for good ([AgeLine]).
 * «ادامه» asks once more (the age and the date) before the date is kept: it
 * cannot be changed later, and an age under the minimum closes the account.
 */
@Composable
fun BirthDateStep(state: OnboardingUiState, model: OnboardingViewModel, chrome: StepChrome) {
    val language = screenLanguage()
    val today = model.today()
    val age = state.age(today)
    var confirming by rememberSaveable { mutableStateOf(false) }
    OnboardingPage(
        chrome = chrome,
        title = brandString(R.string.onboarding_birthday_title),
        opening = StepOpening(brandString(R.string.onboarding_birthday_kicker, state.name.trim()), R.drawable.signup_birthday),
        error = stepErrorText(state.error),
        actions = {
            PrimaryButton(
                brandString(R.string.onboarding_continue),
                onClick = { confirming = true },
                enabled = state.birthDate != null,
                loading = state.busy,
            )
        },
    ) {
        Gap(OnboardingLayout.wheelsTop)
        BirthdayWheels(date = state.birthDate, today = today, language = language, onChange = model::birthDateChanged)
        Gap(BirthdayLayout.ageTop)
        // Its room is there from the start: nothing moves when the first wheel does.
        AgeLine(age, Modifier.fillMaxWidth().heightIn(min = BirthdayLayout.age))
    }
    val birth = state.birthDate
    if (confirming && birth != null && age != null) {
        AppDialog(
            title = brandString(R.string.onboarding_birthday_confirm_title, Numerals.format(age, language)),
            body = brandString(R.string.onboarding_birthday_confirm_body, formatDate(birth, language)),
            confirm = brandString(R.string.onboarding_birthday_confirm_yes),
            onConfirm = {
                confirming = false
                model.submitBirthDate()
            },
            dismiss = brandString(R.string.onboarding_birthday_confirm_edit),
            onDismiss = { confirming = false },
            destructive = false,
        )
    }
}

/**
 * The age the wheels make, large, its number rolling with them, and under it
 * that it is kept for good. One sentence to TalkBack («۲۵ سالته. بعداً عوض
 * نمی‌شه.»). Nothing until there is an [age].
 */
@Composable
private fun AgeLine(age: Int?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    // The last one's words while they fade.
    val last = remember { intArrayOf(0) }
    if (age != null) last[0] = age
    Box(modifier) {
        AnimatedVisibility(age != null, Modifier.fillMaxWidth(), enter = fadeIn(tween(Motion.MEDIUM_MS)), exit = fadeOut(tween(Motion.SHORT_MS)), label = "age") {
            val number = Numerals.format(last[0], screenLanguage())
            val sentence = brandString(R.string.onboarding_birthday_age, number)
            val locked = brandString(R.string.onboarding_locked)
            Column(
                Modifier.fillMaxWidth().clearAndSetSemantics { text = AnnotatedString("$sentence $locked") },
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(with(LocalDensity.current) { (t.type.h2.fontSize * BirthdayLayout.WORD_GAP).toDp() })) {
                    // The number has its own place in the sentence of each language.
                    val before = sentence.substringBefore(number).trim()
                    val after = sentence.substringAfter(number, "").trim()
                    if (before.isNotEmpty()) Text(before, style = t.type.h2, color = t.colors.text)
                    RollingNumber(last[0], number, t.type.h2, t.colors.primary)
                    if (after.isNotEmpty()) Text(after, style = t.type.h2, color = t.colors.text)
                }
                Text(locked, style = t.type.bodySm, color = t.colors.text2, textAlign = TextAlign.Center)
            }
        }
    }
}

private object BirthdayLayout {
    val ageTop = 18.dp
    /** The room the age takes, large words and the small line under them. */
    val age = 58.dp

    /** A space between two words, in the size of the words themselves. */
    const val WORD_GAP = 0.26f
}

/** A date for reading back: Jalali in Persian, the language's long form otherwise. */
fun formatDate(date: LocalDate, language: AppLanguage): String = if (language == AppLanguage.FA) {
    val j = JalaliDates.toJalali(date)
    Digits.localize("${j.day} ${JALALI_MONTHS[j.month - 1]} ${j.year}", language)
} else {
    java.time.format.DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.LONG).withLocale(Locale.forLanguageTag(language.tag)).format(date)
}

// MARK: - Gender

/** Two answers, each with a face; the one line says the answer is kept for good. */
@Composable
fun GenderStep(state: OnboardingUiState, model: OnboardingViewModel, chrome: StepChrome) {
    OnboardingPage(
        chrome = chrome,
        title = brandString(R.string.onboarding_gender_title),
        opening = StepOpening(brandString(R.string.onboarding_gender_kicker), R.drawable.signup_gender),
        subtitle = brandString(R.string.onboarding_locked),
        error = stepErrorText(state.error),
        actions = { PrimaryButton(brandString(R.string.onboarding_continue), model::submitBasics, enabled = state.gender != null, loading = state.busy) },
    ) {
        Options {
            GENDERS.forEach { (gender, label, face) ->
                AnswerCard(brandString(label), about = null, selected = state.gender == gender, onClick = { model.genderChanged(gender) }) { AnswerFaces(face) }
            }
        }
    }
}

private val GENDERS = listOf(
    Triple(Gender.Woman, R.string.gender_woman, R.drawable.signup_face_woman),
    Triple(Gender.Man, R.string.gender_man, R.drawable.signup_face_man),
)

// MARK: - Interested in

/** Who to meet: women, men or everyone, one of the three. */
@Composable
fun InterestedInStep(state: OnboardingUiState, model: OnboardingViewModel, chrome: StepChrome) {
    OnboardingPage(
        chrome = chrome,
        title = brandString(R.string.onboarding_interest_title),
        opening = StepOpening(brandString(R.string.onboarding_interest_kicker), R.drawable.signup_interest),
        error = stepErrorText(state.error),
        actions = {
            PrimaryButton(brandString(R.string.onboarding_continue), model::submitInterests, enabled = INTERESTS.any { it.genders == state.interestedIn }, loading = state.busy)
        },
    ) {
        Options {
            INTERESTS.forEach { who ->
                AnswerCard(brandString(who.label), brandString(who.about), selected = state.interestedIn == who.genders, onClick = { model.interestChosen(who.genders) }) {
                    AnswerFaces(who.face, who.second)
                }
            }
        }
    }
}

private class Who(val genders: Set<Gender>, val label: Int, val about: Int, val face: Int, val second: Int? = null)

private val INTERESTS = listOf(
    Who(setOf(Gender.Woman), R.string.interest_women, R.string.interest_women_about, R.drawable.signup_face_woman),
    Who(setOf(Gender.Man), R.string.interest_men, R.string.interest_men_about, R.drawable.signup_face_man),
    Who(setOf(Gender.Woman, Gender.Man), R.string.interest_everyone, R.string.interest_everyone_about, R.drawable.signup_face_man, R.drawable.signup_face_woman),
)

// MARK: - Intention

/** Four answers, each with an icon and what it means. The catalogue's labels when the server has them, the app's own otherwise. */
@Composable
fun IntentionStep(state: OnboardingUiState, model: OnboardingViewModel, chrome: StepChrome) {
    val catalog = state.config?.catalog?.intentions.orEmpty().associate { it.key to it.label }
    OnboardingPage(
        chrome = chrome,
        title = brandString(R.string.onboarding_goal_title),
        opening = StepOpening(brandString(R.string.onboarding_goal_kicker), R.drawable.signup_goal),
        subtitle = brandString(R.string.onboarding_goal_body),
        error = stepErrorText(state.error),
        actions = { PrimaryButton(brandString(R.string.onboarding_continue), model::submitIntention, enabled = state.intention != null, loading = state.busy) },
    ) {
        Options {
            INTENTIONS.forEach { goal ->
                val text = catalog[goal.intention.wire]?.takeIf { it.isNotBlank() } ?: brandString(goal.label)
                AnswerCard(text, brandString(goal.about), selected = state.intention == goal.intention, onClick = { model.intentionChanged(goal.intention) }) {
                    AnswerIcon(goal.icon)
                }
            }
        }
    }
}

private class Goal(val intention: Intention, val label: Int, val about: Int, val icon: ImageVector)

private val INTENTIONS = listOf(
    Goal(Intention.Serious, R.string.intention_serious, R.string.intention_serious_about, AppIcons.HeartLine),
    Goal(Intention.Marriage, R.string.intention_marriage, R.string.intention_marriage_about, AppIcons.Rings),
    Goal(Intention.Friendship, R.string.intention_friendship, R.string.intention_friendship_about, AppIcons.People),
    Goal(Intention.NotSure, R.string.intention_not_sure, R.string.intention_not_sure_about, AppIcons.Compass),
)

// MARK: - The choice rows every choice step uses

/** The rows of a choice step: 28 dp under the title, 10 dp apart. */
@Composable
private fun Options(content: @Composable () -> Unit) {
    Gap(OnboardingLayout.optionsTop)
    Column(Modifier.fillMaxWidth().semantics { selectableGroup() }, verticalArrangement = Arrangement.spacedBy(OnboardingLayout.optionGap)) { content() }
}

