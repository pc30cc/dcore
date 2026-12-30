package app.core.feature.match

import androidx.compose.runtime.Composable
import app.core.R
import app.core.i18n.brandString
import app.core.model.Catalog
import app.core.model.ProfileCard

/**
 * First messages to offer on the match screen: [card]'s short written
 * answers as questions back («دماوند، تابستون پارسال؟»), in the answer's
 * own script (voice answers have no words), then one plain opener in the
 * reader's language («چای یا قهوه؟») while there are fewer than three. An
 * answer longer than a chip's [OPENER_MAX] characters is left out rather
 * than cut. At most three.
 */
@Composable
fun matchOpeners(card: ProfileCard, catalog: Catalog): List<String> {
    val questions = catalog.prompts.associateBy { it.id }
    val fromAnswers = card.prompts.mapNotNull { prompt ->
        val def = questions[prompt.promptId] ?: return@mapNotNull null
        val answer = prompt.answer?.trim().orEmpty()
        if (def.category == VOICE || prompt.audioUrl != null || answer.isEmpty() || '\n' in answer) null else asQuestion(answer)
    }.filter { it.length <= OPENER_MAX }.distinct().take(MAX_OPENERS)
    val plain = brandString(R.string.match_opener_plain)
    return if (fromAnswers.size < MAX_OPENERS && plain !in fromAnswers) fromAnswers + plain else fromAnswers
}

/** [answer] as a question: its closing stop or «…» dropped, «؟» after Persian or Arabic script, "?" after any other. */
internal fun asQuestion(answer: String): String {
    val body = answer.trimEnd('.', '!', '…', '،', ',', ';', '؛', ' ')
    if (body.isEmpty()) return answer
    if (body.endsWith('?') || body.endsWith('؟')) return body
    val arabicScript = body.any { it in '\u0600'..'\u06FF' || it in '\uFB50'..'\uFDFF' || it in '\uFE70'..'\uFEFF' }
    return body + if (arabicScript) '؟' else '?'
}

private const val VOICE = "voice"

/** The longest opener a chip shows whole beside another one (the design draws chips of 12 to 28). */
private const val OPENER_MAX = 26

/** How many first messages are offered at most, here and on the letter. */
internal const val MAX_OPENERS = 3
