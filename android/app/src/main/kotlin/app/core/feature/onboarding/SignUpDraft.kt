package app.core.feature.onboarding

import app.core.model.Gender
import app.core.model.Id
import app.core.model.Intention
import app.core.model.Wire
import app.core.storage.SecretStore
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable

/**
 * What somebody has typed or chosen in sign-up and the server has not heard
 * yet, with the step they were at. An answer the server holds is not in here:
 * there the server has the last word, also about a change from another phone.
 */
@Serializable
data class SignUpDraft(
    val account: Id,
    /** The step in front, by its name; a guest's by its id in [guest]. */
    val step: String? = null,
    val guest: String? = null,
    /** How far the person has come ([OnboardingStep.passedCode]): the last step tells the server only with the finish. */
    val passed: Int = 0,
    val guestsPassed: Set<String> = emptySet(),
    val name: String? = null,
    val birthDate: String? = null,
    val gender: Gender? = null,
    val interestedIn: Set<Gender>? = null,
    val intention: Intention? = null,
    val prompts: List<PromptAnswer>? = null,
    val fields: Map<Int, FieldAnswer>? = null,
    /** The pictures that were still being sent. */
    val photos: List<WaitingPhoto> = emptyList(),
)

/**
 * Keeps the [SignUpDraft] on this phone, so that leaving in the middle (the
 * system took the app away, or the person put it off until tomorrow) loses
 * nothing. It holds a name, a birth date and answers: it is sealed like a
 * credential, belongs to one account, and is gone once sign-up is finished or
 * left, or the session has ended any other way.
 */
class SignUpDrafts(private val store: SecretStore) {
    /** One at a time: a write that is under way ends before its draft is forgotten. */
    private val turn = Mutex()

    /** Who is signing up; nobody once it was forgotten, so that a page on its way out does not write it again. */
    private var whose: Id? = null

    /** What [account] left here, or null; a draft of somebody else is thrown away. */
    suspend fun of(account: Id): SignUpDraft? = turn.withLock {
        whose = account
        val raw = store.readSecret(KEY) ?: return null
        val draft = runCatching { Wire.json.decodeFromString(SignUpDraft.serializer(), raw) }.getOrNull()
        if (draft?.account == account) return draft
        store.writeSecret(KEY, null)
        return null
    }

    suspend fun keep(draft: SignUpDraft) = turn.withLock {
        if (draft.account == whose) store.writeSecret(KEY, Wire.json.encodeToString(SignUpDraft.serializer(), draft))
    }

    suspend fun forget() = turn.withLock {
        whose = null
        store.writeSecret(KEY, null)
    }

    private companion object {
        const val KEY = "signup.draft"
    }
}
