@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.profile

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.R
import app.core.feature.auth.defaultCountry
import app.core.feature.card.CardTint
import app.core.feature.card.Distances
import app.core.feature.card.LocalDistanceUnit
import app.core.feature.card.answerTints
import app.core.feature.card.goalTint
import app.core.feature.card.heightFact
import app.core.feature.card.of
import app.core.feature.onboarding.FieldAnswer
import app.core.feature.onboarding.OnboardingViewModel
import app.core.feature.onboarding.PromptPickSheet
import app.core.feature.onboarding.atChoiceLimit
import app.core.feature.onboarding.choicesHint
import app.core.feature.onboarding.numberText
import app.core.feature.onboarding.withinLimit
import app.core.feature.places.PlaceSheet
import app.core.i18n.AppLanguage
import app.core.i18n.Countries
import app.core.i18n.JobTitles
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.i18n.searchFold
import app.core.media.LocalProfileVoice
import app.core.model.Catalog
import app.core.model.FieldDef
import app.core.model.FieldOption
import app.core.model.Intention
import app.core.model.OwnProfile
import app.core.model.ProfileFieldValue
import app.core.places.Province
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppTextArea
import app.core.ui.components.AppTextField
import app.core.ui.components.ChipRow
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.HelperLine
import app.core.ui.components.SheetBody
import app.core.ui.components.SoftSearch
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.keepTyped
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Tint
import kotlinx.coroutines.launch

/** A field's answer as the editor lists it: «۱۷۸ سانت», an option's label, several joined, a text; null when not answered. */
@Composable
internal fun fieldValueText(field: FieldDef, value: ProfileFieldValue?, language: AppLanguage, separator: String): String? = when (field.kind) {
    "number" -> value?.number?.let { n ->
        if (field.isCentimetres()) heightFact(n, LocalDistanceUnit.current) { Numerals.format(it, language) } else numberText(field, n, language)
    }
    "single" -> field.options.firstOrNull { it.id == value?.option }?.label
    "multi" -> value?.options.orEmpty().mapNotNull { id -> field.options.firstOrNull { it.id == id }?.label }.takeIf { it.isNotEmpty() }?.joinToString(separator)
    "country" -> value?.text?.takeIf { it.isNotBlank() }?.let { Countries.name(it, language) }
    // «استان اصفهان» and «اصفهان» are two answers.
    "place" -> value?.place?.let { if (value.text?.startsWith(Province.CODE) == true) brandString(R.string.places_province, it) else it }
    else -> value?.text?.takeIf { it.isNotBlank() }
}

/**
 * The sheet [sheet] names, over the editor; [onSheet] opens another or
 * closes (null). A sheet that saves waits for the server with its button at
 * work, closes once saved, and otherwise says why under what was written,
 * which stays. [opening] is the sheet of their question to others.
 */
@Composable
internal fun EditSheets(
    sheet: EditSheet?,
    model: EditProfileModel,
    profile: OwnProfile,
    catalog: Catalog,
    saving: Boolean,
    opening: @Composable (close: () -> Unit) -> Unit = {},
    onSheet: (EditSheet?) -> Unit,
) {
    val close = { onSheet(null) }
    // A sheet whose save is on its way stays until the server answers: closed then, what was written would be lost unsaid.
    val dismiss = { if (!saving) close() }
    val questions = catalog.prompts.filter { it.category != VOICE_CATEGORY }
    val voiceQuestions = catalog.prompts.filter { it.category == VOICE_CATEGORY }
    val prompts = model.prompts()
    val answered = model.answered()
    val draft by model.draft.collectAsStateWithLifecycle()
    val player = LocalProfileVoice.current
    val scope = rememberCoroutineScope()
    val open by rememberUpdatedState(sheet)
    // Why the last save of the open sheet did not go through; cleared when another sheet opens.
    var failed by remember(sheet) { mutableStateOf<Int?>(null) }
    val error = failed?.let { brandString(it) }
    fun saveThen(save: suspend () -> SaveOutcome) {
        val started = sheet
        scope.launch {
            val outcome = save()
            // Only the sheet that saved is closed or told: never one opened since.
            if (open != started) return@launch
            when (outcome) {
                SaveOutcome.Saved -> close()
                is SaveOutcome.Failed -> failed = outcome.text
                SaveOutcome.NotSent -> Unit
            }
        }
    }
    when (sheet) {
        null -> Unit
        EditSheet.Pick -> PromptPickSheet(
            catalog = questions,
            answered = answered.map { it.promptId }.toSet(),
            current = null,
            onPick = { id -> onSheet(EditSheet.Answer(id, null)) },
            onDismiss = close,
        )
        is EditSheet.Change -> {
            val current = prompts.firstOrNull { it.position == sheet.position }?.promptId
            PromptPickSheet(
                catalog = questions,
                answered = answered.map { it.promptId }.toSet() - setOfNotNull(current),
                current = current,
                onPick = { id -> onSheet(EditSheet.Answer(id, sheet.position)) },
                onDismiss = close,
            )
        }
        is EditSheet.Answer -> {
            val replacing = sheet.position?.let { p -> prompts.firstOrNull { it.position == p } }
            // A question the catalogue no longer offers: its answer can be read, changed to another question or removed.
            val question = questions.firstOrNull { it.id == sheet.promptId }?.text
            // The card it has on the page, or the next one's.
            val place = replacing?.let(prompts::indexOf) ?: prompts.size
            val tint = ownTints(profile.intention, voice = model.voicePrompts().isNotEmpty(), written = prompts.size + 1)[place]
            AnswerSheet(
                question = question ?: brandString(R.string.edit_prompt_retired),
                retired = question == null,
                tint = AppTheme.template.tints.of(tint),
                initial = replacing?.takeIf { it.promptId == sheet.promptId }?.answer.orEmpty(),
                existing = replacing != null,
                saving = saving,
                error = error,
                onSave = { text -> saveThen { model.savePrompt(sheet.promptId, text, replacing) } },
                onChange = { sheet.position?.let { onSheet(EditSheet.Change(it)) } },
                onRemove = { replacing?.let { prompt -> saveThen { model.removePrompt(prompt) } } },
                onDismiss = dismiss,
            )
        }
        EditSheet.PickVoice -> PromptPickSheet(
            catalog = voiceQuestions,
            answered = answered.map { it.promptId }.toSet(),
            current = null,
            onPick = { id -> onSheet(EditSheet.Voice(id, null)) },
            onDismiss = close,
        )
        is EditSheet.Voice -> {
            val replacing = sheet.position?.let { p -> model.voicePrompts().firstOrNull { it.position == p } }
            val question = voiceQuestions.firstOrNull { it.id == sheet.promptId }?.text
            // Closing throws away what was recorded and not saved, and stops what plays.
            val leave = {
                if (!saving) {
                    model.discardVoice()
                    player?.stop()
                    close()
                }
            }
            VoiceAnswerSheet(
                question = question ?: brandString(R.string.edit_prompt_retired),
                retired = question == null,
                existing = replacing,
                draft = draft,
                saving = saving,
                error = error,
                player = player,
                takeFile = model::takeFile,
                onRecord = { model.startVoice() },
                onStop = model::stopVoice,
                onSave = {
                    player?.stop()
                    saveThen { model.saveVoicePrompt(sheet.promptId, replacing) }
                },
                onRemove = {
                    player?.stop()
                    replacing?.let { prompt -> saveThen { model.removePrompt(prompt) } }
                },
                onDismiss = leave,
            )
        }
        is EditSheet.Field -> {
            val field = model.field(sheet.fieldId)
            if (field == null) {
                close()
            } else {
                FieldSheet(field, profile.fields.firstOrNull { it.fieldId == field.id }, saving = saving, error = error, onDismiss = dismiss) { answer ->
                    saveThen { model.saveField(field, answer) }
                }
            }
        }
        is EditSheet.SensitiveAsk -> ConsentSheet(
            title = brandString(R.string.edit_sensitive_ask_title),
            body = brandString(R.string.edit_sensitive_ask_body),
            action = brandString(R.string.edit_sensitive_allow),
            saving = saving,
            error = error,
            onDismiss = dismiss,
        ) {
            val started = sheet
            scope.launch {
                val outcome = model.allowSensitive()
                if (open != started) return@launch
                when (outcome) {
                    // Allowed: on to the field it was asked for.
                    SaveOutcome.Saved -> onSheet(EditSheet.Field(sheet.fieldId))
                    is SaveOutcome.Failed -> failed = outcome.text
                    SaveOutcome.NotSent -> Unit
                }
            }
        }
        EditSheet.SensitiveWithdraw -> ConsentSheet(
            title = brandString(R.string.edit_sensitive_withdraw_title),
            body = brandString(R.string.edit_sensitive_withdraw_body),
            action = brandString(R.string.edit_sensitive_withdraw_confirm),
            saving = saving,
            error = error,
            onDismiss = dismiss,
        ) { saveThen { model.withdrawSensitive() } }
        EditSheet.Name -> TextSheet(brandString(R.string.edit_name), profile.name, OnboardingViewModel.NAME_MAX, area = false, saving = saving, error = error, onDismiss = dismiss) {
            saveThen { model.saveName(it) }
        }
        EditSheet.Job -> {
            val language = screenLanguage()
            TextSheet(
                brandString(R.string.edit_work),
                profile.job.orEmpty(),
                EditProfileModel.JOB_MAX,
                area = false,
                saving = saving,
                error = error,
                onDismiss = dismiss,
                suggest = { JobTitles.suggest(it, language) },
            ) { saveThen { model.saveJob(it) } }
        }
        EditSheet.Opening -> opening(close)
        EditSheet.Goal -> GoalSheet(profile.intention, catalog, saving, error, dismiss) { goal -> saveThen { model.saveIntention(goal) } }
        EditSheet.Meets -> {
            val state by model.state.collectAsStateWithLifecycle()
            MeetsSheet(state.meets, saving, error, dismiss) { genders -> saveThen { model.saveMeets(genders) } }
        }
        EditSheet.About -> TextSheet(
            brandString(R.string.edit_about),
            profile.about.orEmpty(),
            model.aboutMax(),
            area = true,
            saving = saving,
            error = error,
            onDismiss = dismiss,
            placeholder = nextStepTitle(NextStep.Kind.About),
        ) { saveThen { model.saveAbout(it) } }
        EditSheet.Instagram -> LinkSheet(
            title = brandString(R.string.edit_link_instagram),
            initial = profile.links?.instagram?.let { "@$it" }.orEmpty(),
            hint = brandString(R.string.edit_link_instagram_hint),
            saving = saving,
            error = error,
            onDismiss = dismiss,
            onRemove = profile.links?.instagram?.let { { saveThen { model.saveInstagram("") } } },
        ) { saveThen { model.saveInstagram(it) } }
        EditSheet.Spotify -> LinkSheet(
            title = brandString(R.string.edit_link_spotify),
            initial = profile.links?.spotifyUrl.orEmpty(),
            hint = brandString(R.string.edit_link_spotify_hint),
            saving = saving,
            error = error,
            onDismiss = dismiss,
            onRemove = profile.links?.spotify?.let { { saveThen { model.saveSpotify("") } } },
        ) { saveThen { model.saveSpotify(it) } }
    }
}

/** The tints of [written] answers on their page, after the voice's violet or the card of what they look for. */
internal fun ownTints(intention: Intention?, voice: Boolean, written: Int): List<CardTint> =
    answerTints(if (voice) CardTint.Violet else intention?.let(::goalTint), written)

/** Why a save did not go through, under what was written (`--error`). */
@Composable
internal fun SaveError(error: String?) {
    if (error != null) HelperLine(error, Modifier.padding(top = EditSheetLayout.errorTop), error = true)
}

/** A question's answer: the question as the title, the answer on its card, «عوض کن» and «حذف» for one already there, «ذخیره». */
@Composable
private fun AnswerSheet(
    question: String,
    retired: Boolean,
    tint: Tint,
    initial: String,
    existing: Boolean,
    saving: Boolean,
    error: String?,
    onSave: (String) -> Unit,
    onChange: () -> Unit,
    onRemove: () -> Unit,
    onDismiss: () -> Unit,
) {
    var text by rememberSaveable(question) { mutableStateOf(initial) }
    AppBottomSheet(onDismissRequest = onDismiss, dismissible = !saving) {
        SheetBody(
            title = question,
            action = brandString(R.string.edit_save),
            onAction = { onSave(text) },
            actionEnabled = !retired && text.isNotBlank(),
            actionLoading = saving,
        ) {
            AnswerField(question, text, { text = it }, EditProfileModel.PROMPT_MAX, tint, Modifier.typedFirst(nothing = initial.isEmpty() && !retired), enabled = !retired)
            SaveError(error)
            if (existing) {
                Row(Modifier.fillMaxWidth().padding(top = EditSheetLayout.actionsTop), horizontalArrangement = Arrangement.spacedBy(EditSheetLayout.actionsGap)) {
                    TextAction(brandString(R.string.onboarding_prompts_change), onChange, enabled = !saving)
                    TextAction(brandString(R.string.edit_remove), onRemove, kind = TextActionKind.Destructive, enabled = !saving)
                }
            }
        }
    }
}

/** A consent asked or withdrawn: what it means, and the one action. */
@Composable
private fun ConsentSheet(title: String, body: String, action: String, saving: Boolean, error: String?, onDismiss: () -> Unit, onAction: () -> Unit) {
    AppBottomSheet(onDismissRequest = onDismiss, dismissible = !saving) {
        SheetBody(title = title, body = body, action = action, onAction = onAction, actionLoading = saving) {
            error?.let { HelperLine(it, error = true) }
        }
    }
}

/** Where somebody is from: a province or a city from the app's one list ([PlaceSheet]). A tap saves it. */
@Composable
private fun PlaceFieldSheet(field: FieldDef, value: ProfileFieldValue?, saving: Boolean, error: String?, onDismiss: () -> Unit, onSave: (FieldAnswer) -> Unit) {
    var picked by rememberSaveable(field.id) { mutableStateOf<String?>(null) }
    val save = { code: String ->
        picked = code
        onSave(FieldAnswer(text = code))
    }
    PlaceSheet(
        title = field.label,
        onDismiss = onDismiss,
        onTown = { save(it.code) },
        chosen = value?.text,
        saving = picked.takeIf { saving },
        error = error,
        onProvince = { save(it.code) },
        onClear = { save("") },
    )
}

/** One catalogue field: a ruler for a number, chips for choices (several for a multiple one), a searched list for one choice of many, a field for a text; «ذخیره». */
@Composable
private fun FieldSheet(field: FieldDef, value: ProfileFieldValue?, saving: Boolean, error: String?, onDismiss: () -> Unit, onSave: (FieldAnswer) -> Unit) {
    if (field.kind == "place") {
        PlaceFieldSheet(field, value, saving, error, onDismiss, onSave)
        return
    }
    val language = screenLanguage()
    val separator = brandString(R.string.profile_list_separator)
    // The ruler always stands at a number, and what it shows is what is saved.
    var number by rememberSaveable(field.id) { mutableStateOf(value?.number ?: field.usual().takeIf { field.kind == "number" }) }
    var option by rememberSaveable(field.id) { mutableStateOf(value?.option) }
    var options by rememberSaveable(field.id) { mutableStateOf(value?.options.orEmpty()) }
    var text by rememberSaveable(field.id) { mutableStateOf(value?.text.orEmpty()) }
    AppBottomSheet(onDismissRequest = onDismiss, dismissible = !saving) {
        SheetBody(
            title = field.label,
            action = brandString(R.string.edit_save),
            onAction = { onSave(FieldAnswer(option = option, options = options.toSet(), number = number, text = text)) },
            // A lower limit set since the answer was given: fewer choices first.
            actionEnabled = field.withinLimit(FieldAnswer(options = options.toSet())),
            actionLoading = saving,
        ) {
            when (field.kind) {
                "number" -> NumberChoice(field, number ?: field.usual(), language, separator) { number = it }
                "single", "multi" -> if (field.isSearched()) {
                    OneOfMany(field, option, language) { option = it }
                } else {
                    val multi = field.kind == "multi"
                    choicesHint(field, language)?.let { HelperLine(it, Modifier.padding(bottom = EditSheetLayout.hintBottom)) }
                    // At the field's limit, only a chosen option can be tapped (to take it away).
                    val full = multi && field.atChoiceLimit(options.toSet())
                    ChipRow(Modifier.fillMaxWidth(), group = !multi) {
                        field.options.forEach { o ->
                            val on = if (multi) o.id in options else option == o.id
                            ChoiceChip(o.label, on, kind = if (multi) ChoiceKind.Multi else ChoiceKind.Single, enabled = on || !full, onClick = {
                                if (multi) options = if (on) options - o.id else options + o.id else option = if (on) null else o.id
                            })
                        }
                    }
                }
                "country" -> CountryChoice(text, language) { text = it }
                else -> LineField(text, { text = it }, FIELD_TEXT_MAX, placeholder = field.label)
            }
            SaveError(error)
            // Everything else is emptied where it is answered; a ruler always stands at some number.
            if (field.kind == "number" && value?.number != null && !field.required) {
                TextAction(
                    brandString(R.string.edit_remove),
                    { onSave(FieldAnswer()) },
                    modifier = Modifier.align(Alignment.CenterHorizontally).padding(top = EditSheetLayout.actionsTop),
                    kind = TextActionKind.Destructive,
                    enabled = !saving,
                )
            }
        }
    }
}

/** Whether its choices stand in a list with a search over it, as the countries do: one of so many is not looked for among chips. */
internal fun FieldDef.isSearched(): Boolean = kind == "single" && options.size >= SEARCHED_FROM

/** Where the ruler of a number field starts and ends. */
private fun FieldDef.numbers(): IntRange {
    val first = min ?: 0
    return first..(max ?: (first + 100)).coerceAtLeast(first + 1)
}

/** The number the ruler stands at before there is an answer: the middle of what can be. */
private fun FieldDef.usual(): Int = numbers().let { (it.first + it.last) / 2 }

/** A number field: the answer in large figures, and the ruler it is chosen on. */
@Composable
private fun NumberChoice(field: FieldDef, value: Int, language: AppLanguage, separator: String, onValue: (Int) -> Unit) {
    val t = AppTheme.template
    val shown = fieldValueText(field, ProfileFieldValue(field.id, number = value), language, separator).orEmpty()
    // A height told in feet has no use for the ruler's centimetres.
    val plain = !field.isCentimetres() || !Distances.miles(LocalDistanceUnit.current)
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        // The ruler says it to TalkBack, as a slider does.
        Text(shown, style = t.type.display, color = t.colors.text, textAlign = TextAlign.Center, modifier = Modifier.padding(vertical = EditSheetLayout.numberPad).clearAndSetSemantics { })
        NumberRuler(value, field.numbers(), onValue, name = field.label, said = shown, mark = if (plain) ({ Numerals.format(it, language) }) else null)
    }
}

/**
 * A link: a handle or an address, typed left to right whatever the page's
 * language, saved as typed (the server reduces it); Remove when one is set.
 */
@Composable
private fun LinkSheet(
    title: String,
    initial: String,
    hint: String,
    saving: Boolean,
    error: String?,
    onDismiss: () -> Unit,
    onRemove: (() -> Unit)?,
    onSave: (String) -> Unit,
) {
    // Keyed on the stored value too: the server reduces what was typed, and the sheet opened again shows what it kept.
    var text by rememberSaveable(title, initial) { mutableStateOf(initial) }
    AppBottomSheet(onDismissRequest = onDismiss, dismissible = !saving) {
        SheetBody(title = title, action = brandString(R.string.edit_save), onAction = { onSave(text) }, actionLoading = saving) {
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                LineField(
                    text,
                    { text = it },
                    LINK_MAX,
                    placeholder = hint,
                    modifier = Modifier.testTag(EditTags.LINK_FIELD),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
                )
            }
            SaveError(error)
            if (onRemove != null) {
                TextAction(brandString(R.string.edit_remove), onRemove, kind = TextActionKind.Destructive, enabled = !saving)
            }
        }
    }
}

/** A pasted address with its query: longer than any link the server keeps, short enough to type. */
private const val LINK_MAX = 200

/** One line to write; how long it may be is said only once that is near. */
@Composable
private fun LineField(value: String, onValueChange: (String) -> Unit, limit: Int, placeholder: String, modifier: Modifier = Modifier, keyboardOptions: KeyboardOptions = KeyboardOptions.Default) {
    AppTextField(
        value = value,
        onValueChange = { next -> onValueChange(keepTyped(next, value, limit)) },
        maxLength = limit.takeIf { littleRoom(value.length, limit) },
        placeholder = placeholder,
        keyboardOptions = keyboardOptions,
        modifier = modifier,
    )
}

/** The job or the about text: the field, «ذخیره» (an empty one clears it). */
@Composable
private fun TextSheet(
    title: String,
    initial: String,
    maxLength: Int,
    area: Boolean,
    saving: Boolean,
    error: String?,
    onDismiss: () -> Unit,
    placeholder: String = title,
    suggest: ((String) -> List<String>)? = null,
    onSave: (String) -> Unit,
) {
    var text by rememberSaveable(title) { mutableStateOf(initial) }
    AppBottomSheet(onDismissRequest = onDismiss, dismissible = !saving) {
        SheetBody(title = title, action = brandString(R.string.edit_save), onAction = { onSave(text) }, actionLoading = saving) {
            val first = Modifier.typedFirst(nothing = initial.isBlank())
            if (area) {
                AppTextArea(text, { text = it }, maxLength = maxLength, placeholder = placeholder, modifier = first)
            } else {
                LineField(text, { text = it }, maxLength, placeholder = placeholder, modifier = first)
            }
            if (suggest != null) {
                val options = remember(text) { suggest(text).filter { it.length <= maxLength } }
                Suggestions(options) { text = it }
            }
            SaveError(error)
        }
    }
}

/**
 * Titles that fit what is typed so far, under a small "Suggestions" label;
 * a tap puts one in the field (the person still saves). Nothing while there
 * is no match.
 */
@Composable
private fun Suggestions(options: List<String>, onPick: (String) -> Unit) {
    if (options.isEmpty()) return
    val t = AppTheme.template
    Column(Modifier.fillMaxWidth().padding(top = EditSheetLayout.hintBottom).testTag("suggestions")) {
        Text(brandString(R.string.edit_suggestions), style = t.type.bodySm, color = t.colors.text3)
        options.forEach { option ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = EditSheetLayout.countryRow)
                    .clickable(role = Role.Button) { onPick(option) },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(option, style = t.type.body, color = t.colors.text, modifier = Modifier.weight(1f))
            }
        }
    }
}

/**
 * A country field's answer: a search over the countries' names (in the
 * screen's language and in English) and their codes, then the list, the
 * answer there was first and then the country the phone is at home in. The
 * chosen one has a check; a tap chooses, a second tap on it clears.
 */
@Composable
private fun CountryChoice(selected: String, language: AppLanguage, onChange: (String) -> Unit) {
    val context = LocalContext.current
    var query by rememberSaveable { mutableStateOf("") }
    val all = remember(language) { Countries.sorted(language).map { (code, name) -> CountryRow(code, name) } }
    val home = remember(context, language) { defaultCountry(context, language).iso }
    // The answer there was leads the list; a tap on another leaves every row where it is.
    val before = rememberSaveable { selected }
    val shown = remember(query, all, before, home) { countriesFor(query, all, listOf(before, home)) }
    SearchedList(
        query = query,
        onQuery = { query = it },
        placeholder = brandString(R.string.edit_country_search),
        none = brandString(R.string.auth_country_none),
        rows = shown.map { it.code to it.name },
        selected = selected.takeIf { it.isNotEmpty() },
        onChange = { onChange(it.orEmpty()) },
    )
}

/** One choice of a field that has many (the province somebody is from): the same search and list as the countries', the answer there was first. */
@Composable
private fun OneOfMany(field: FieldDef, selected: Int?, language: AppLanguage, onChange: (Int?) -> Unit) {
    var query by rememberSaveable(field.id) { mutableStateOf("") }
    val before by rememberSaveable(field.id) { mutableStateOf(selected) }
    val shown = remember(query, field, before, language) { optionsFor(query, field.options, before) }
    SearchedList(
        query = query,
        onQuery = { query = it },
        placeholder = brandString(R.string.edit_choice_search),
        none = brandString(R.string.edit_choice_none),
        rows = shown.map { it.id.toString() to it.label },
        selected = selected?.toString(),
        onChange = { onChange(it?.toInt()) },
    )
}

/**
 * A search and, under it, the [rows] (what each is, and its name) to choose
 * one of: the chosen one has a check, a second tap on it clears. The list is
 * as high with one row found as with all of them, so the sheet stands still
 * while a name is typed.
 */
@Composable
private fun SearchedList(query: String, onQuery: (String) -> Unit, placeholder: String, none: String, rows: List<Pair<String, String>>, selected: String?, onChange: (String?) -> Unit) {
    val t = AppTheme.template
    SoftSearch(query, onQuery, placeholder, Modifier.fillMaxWidth().padding(bottom = EditSheetLayout.hintBottom), clearable = true)
    LazyColumn(Modifier.fillMaxWidth().height(EditSheetLayout.countryList).softFoot(), contentPadding = PaddingValues(bottom = EditSheetLayout.listFoot)) {
        items(rows, key = { it.first }) { (id, name) ->
            val on = id == selected
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = EditSheetLayout.countryRow)
                    .selectable(selected = on, role = Role.RadioButton) { onChange(if (on) null else id) },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(name, style = if (on) t.type.bodyStrong else t.type.body, color = t.colors.text, modifier = Modifier.weight(1f))
                if (on) Icon(AppIcons.Check, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(EditSheetLayout.check))
            }
        }
        if (rows.isEmpty()) {
            item { Text(none, style = t.type.bodySm, color = t.colors.text3) }
        }
    }
}

/** A list longer than its place goes out softly at its foot, into the sheet it is on. */
@Composable
@ReadOnlyComposable
private fun Modifier.softFoot(): Modifier {
    val sheet = AppTheme.template.colors.surfaceSheet
    return drawWithCache {
        val high = EditSheetLayout.listFoot.toPx()
        val from = size.height - high
        val foot = Brush.verticalGradient(listOf(sheet.copy(alpha = 0f), sheet), startY = from, endY = size.height)
        onDrawWithContent {
            drawContent()
            drawRect(foot, Offset(0f, from), Size(size.width, high))
        }
    }
}

/** What most people call a country whose name on the list is another one. */
private val CALLED_TOO = mapOf("US" to "آمریکا America", "GB" to "انگلیس انگلستان England İngiltere")

/** A country in the list: its [name] here, and what a search finds it by. */
internal class CountryRow(val code: String, val name: String) {
    private val words by lazy(LazyThreadSafetyMode.NONE) { searchFold("$name ${Countries.name(code, AppLanguage.EN)} ${CALLED_TOO[code].orEmpty()}") }

    fun named(query: String): Boolean = words.contains(query) || code.equals(query, ignoreCase = true)
}

/** The countries that [query] names, in their order after the codes that come [first]. */
internal fun countriesFor(query: String, all: List<CountryRow>, first: List<String>): List<CountryRow> {
    val words = searchFold(query).trim()
    val found = if (words.isEmpty()) all else all.filter { it.named(words) }
    return found.sortedBy { country -> first.indexOf(country.code).takeIf { it >= 0 } ?: first.size }
}

/** The choices of a field that [query] names, in the field's own order after the one that was chosen [before]. */
internal fun optionsFor(query: String, all: List<FieldOption>, before: Int?): List<FieldOption> {
    val words = searchFold(query).trim()
    val found = if (words.isEmpty()) all else all.filter { searchFold(it.label).contains(words) }
    return found.sortedBy { if (it.id == before) 0 else 1 }
}

/** The sheets on the design's phone (dp). */
private object EditSheetLayout {
    val numberPad = 12.dp
    val hintBottom = 8.dp
    val actionsTop = 8.dp
    val actionsGap = 4.dp
    val errorTop = 8.dp
    val countryList = 320.dp
    val countryRow = 48.dp
    val listFoot = 24.dp
    val check = 20.dp
}

private const val VOICE_CATEGORY = "voice"
/** So many choices of a field that takes one, and they are a list with a search. */
private const val SEARCHED_FROM = 13
private const val FIELD_TEXT_MAX = 60
