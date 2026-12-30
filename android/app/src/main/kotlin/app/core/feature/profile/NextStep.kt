package app.core.feature.profile

import androidx.compose.runtime.Composable
import app.core.R
import app.core.feature.card.currentLocale
import app.core.i18n.AppLanguage
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.FieldDef
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.model.TextState
import kotlin.math.roundToInt

/** What adds the most to the profile's completeness next, and by how many points. [Kind.Face] adds a badge instead, and no points. */
data class NextStep(val kind: Kind, val gain: Int) {
    enum class Kind { About, Fields, Intention, Photo, Face, Prompt, Job }
}

/**
 * «یه قدم تا …»: the one step that adds the most, by the server's weights
 * (`completenessOf`: a name 10, about 15, a job 5, what they look for 10,
 * each photo 5 up to 6, each prompt 5 up to 3, the catalogue's fields 15 in
 * all); ties go in [NextStep.Kind]'s order. Null when nothing is left.
 * Rejected photos and prompts do not count, as on the server.
 *
 * [face]: the face check may be offered (it has its main photo). It gives no
 * points; it comes after what makes a page say something at all, and before
 * one photo or one answer more.
 */
fun nextStep(profile: OwnProfile, fields: List<FieldDef>, face: Boolean = false): NextStep? {
    val photos = profile.photos.count { it.status != PhotoStatus.Rejected }
    val prompts = profile.prompts.count { it.status != TextState.Rejected }
    val answered = profile.fields.map { it.fieldId }.toSet()
    val open = fields.count { it.id !in answered }
    val steps = listOf(
        NextStep(NextStep.Kind.About, if (profile.about.isNullOrBlank()) ABOUT else 0),
        NextStep(NextStep.Kind.Fields, if (fields.isEmpty()) 0 else (FIELDS * open.toDouble() / fields.size).roundToInt()),
        NextStep(NextStep.Kind.Intention, if (profile.intention == null) INTENTION else 0),
        NextStep(NextStep.Kind.Photo, if (photos < PHOTOS_COUNTED) EACH else 0),
        NextStep(NextStep.Kind.Prompt, if (prompts < PROMPTS_COUNTED) EACH else 0),
        NextStep(NextStep.Kind.Job, if (profile.job.isNullOrBlank()) EACH else 0),
    )
    // The first of the largest: maxBy keeps the first on a tie.
    val most = steps.filter { it.gain > 0 }.maxByOrNull { it.gain }
    return if (face && (most == null || most.gain <= EACH)) NextStep(NextStep.Kind.Face, 0) else most
}

private const val ABOUT = 15
private const val FIELDS = 15
private const val INTENTION = 10
private const val EACH = 5
private const val PHOTOS_COUNTED = 6
private const val PROMPTS_COUNTED = 3

/** The completeness row's line: «یه قدم تا ۸۵٪: چند خط درباره‌ی خودت بنویس»; null at 100 or with nothing left. */
@Composable
fun nextStepText(completeness: Int, step: NextStep?): String? {
    if (step == null || completeness >= 100) return null
    return brandString(R.string.me_next_step, nextStepShare(completeness, step, screenLanguage()), nextStepAction(step.kind))
}

/** [nextStepAction] on a line of its own, where the languages that have capitals start with one. */
@Composable
internal fun nextStepTitle(kind: NextStep.Kind): String {
    val locale = currentLocale()
    return nextStepAction(kind).replaceFirstChar { it.titlecase(locale) }
}

/** What [kind] of step asks for: «چند خط درباره‌ی خودت بنویس». */
@Composable
private fun nextStepAction(kind: NextStep.Kind): String = brandString(
    when (kind) {
        NextStep.Kind.About -> R.string.me_step_about
        NextStep.Kind.Fields -> R.string.me_step_fields
        NextStep.Kind.Intention -> R.string.me_step_intention
        NextStep.Kind.Photo -> R.string.me_step_photo
        NextStep.Kind.Face -> R.string.verify_title
        NextStep.Kind.Prompt -> R.string.me_step_prompt
        NextStep.Kind.Job -> R.string.me_step_job
    },
)

/** How complete the page is with [step] done: «۸۵٪». */
internal fun nextStepShare(completeness: Int, step: NextStep, language: AppLanguage): String =
    Numerals.percent((completeness + step.gain).coerceAtMost(100), language)
