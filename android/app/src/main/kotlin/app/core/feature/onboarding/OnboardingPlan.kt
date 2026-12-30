package app.core.feature.onboarding

import app.core.model.Config
import app.core.model.ConsentKind
import app.core.model.Gender
import app.core.model.Intention
import app.core.model.Me
import app.core.model.OnboardingCodes
import app.core.model.PhotoStatus

/** One stop on the way through sign-up: a step of its own ([OnboardingStep]), or one another part of the app puts into it ([GuestStop]). */
sealed interface SignUpStop {
    /** Where on the way it is, in halves: the steps on the odd places, the guests between them. */
    val place: Int
}

/**
 * The sign-up steps, in order, with the number each writes to the server
 * when it is passed ([OnboardingCodes]). Required steps must hold their
 * answer on the server to count as done, whatever the stored number says;
 * optional ones count as done once passed.
 */
enum class OnboardingStep(val code: Int, val required: Boolean) : SignUpStop {
    /** The privacy notice, when this install has not shown it (a sign-up carried on from another phone). */
    Privacy(OnboardingCodes.START, true),
    Name(OnboardingCodes.NAME, true),
    BirthDate(OnboardingCodes.BIRTH_DATE, true),
    Gender(OnboardingCodes.GENDER, true),
    InterestedIn(OnboardingCodes.INTERESTED_IN, true),
    Intention(OnboardingCodes.INTENTION, true),
    Photos(OnboardingCodes.PHOTOS, true),
    Prompts(OnboardingCodes.PROMPTS, false),
    Fields(OnboardingCodes.FIELDS, false),
    Location(OnboardingCodes.LOCATION, true),
    Notifications(OnboardingCodes.NOTIFICATIONS, false),
    Guidelines(OnboardingCodes.GUIDELINES, true),
    ;

    override val place: Int get() = 2 * ordinal + 1

    /** What the server stores once this step is passed: the next step's number, or [OnboardingCodes.DONE]. */
    val passedCode: Int get() = entries.getOrNull(ordinal + 1)?.code ?: OnboardingCodes.DONE
}

/**
 * A step from another part of the app ([SignUpGuest]), asked once: just ahead
 * of the step [before], or, without one, after the last step and before
 * sign-up is finished. The server knows nothing of it.
 */
data class GuestStop(val id: String, val before: OnboardingStep? = null) : SignUpStop {
    override val place: Int get() = 2 * (before?.ordinal ?: OnboardingStep.entries.size)
}

/** What the plan reads: the server's account, the catalogue, and two things only this phone knows. */
data class OnboardingFacts(
    val storedStep: Int,
    val name: String,
    val hasBirthDate: Boolean,
    val gender: Gender,
    val interestedIn: List<Gender>,
    val intention: Intention?,
    val usablePhotos: Int,
    val photosMin: Int,
    val hasCity: Boolean,
    val hasCountry: Boolean,
    val guidelinesDue: Boolean,
    /** The privacy notice was accepted: on this install before the basics, on the server's record after them. */
    val privacyAccepted: Boolean,
    /** The phone asks for the notification permission (Android 13+, not granted yet). */
    val notificationsAskable: Boolean,
    val hasPrompts: Boolean,
    val hasFields: Boolean,
    /** A required field sign-up offers has no answer on the server (one the panel made required after the step was passed). */
    val fieldsMissing: Boolean = false,
    /** The guests' steps that are on, in their order, and the ids of those already answered on this phone. */
    val guests: List<GuestStop> = emptyList(),
    val guestsPassed: Set<String> = emptySet(),
) {
    companion object {
        fun from(me: Me, config: Config?, privacyAccepted: Boolean, notificationsAskable: Boolean): OnboardingFacts {
            val profile = me.profile
            val limits = config?.limits
            return OnboardingFacts(
                storedStep = me.onboardingStep,
                name = profile?.name.orEmpty(),
                hasBirthDate = profile?.birthDate != null,
                gender = profile?.gender ?: Gender.Unknown,
                interestedIn = me.preferences?.interestedIn.orEmpty().filter { it != Gender.Unknown },
                intention = profile?.intention,
                usablePhotos = profile?.photos.orEmpty().count { it.status != PhotoStatus.Rejected && it.status != PhotoStatus.Unknown },
                photosMin = limits?.photosMin ?: 2,
                hasCity = me.location?.city != null,
                hasCountry = me.location?.country != null,
                guidelinesDue = ConsentKind.Guidelines in me.consentsDue,
                // Before the basics the notice is this install's to remember; after them, the server's
                // record decides (a raised terms or privacy version asks again).
                privacyAccepted = if (profile?.birthDate == null) privacyAccepted else LEGAL.none { it in me.consentsDue },
                notificationsAskable = notificationsAskable,
                hasPrompts = config?.catalog?.prompts.orEmpty().any { it.category != VOICE },
                hasFields = config?.catalog?.fields.orEmpty().any { it.offeredInOnboarding() },
                fieldsMissing = config?.catalog?.fields.orEmpty().any { field ->
                    field.required && field.offeredInOnboarding() && profile?.fields.orEmpty().none { it.fieldId == field.id }
                },
            )
        }

        private const val VOICE = "voice"
        private val LEGAL = setOf(ConsentKind.Terms, ConsentKind.Privacy)
    }
}

/**
 * Which steps a person sees, which are done, and where sign-up carries on:
 * the same answer on every phone, because it is read from the server's
 * account (plus what only this phone knows, in [OnboardingFacts]).
 */
object OnboardingPlan {

    /** The way: sign-up's own steps with the guests' at their places among them. */
    fun visible(facts: OnboardingFacts): List<SignUpStop> {
        val own = OnboardingStep.entries.filter { step ->
            when (step) {
                OnboardingStep.Privacy -> !facts.privacyAccepted
                OnboardingStep.Prompts -> facts.hasPrompts
                OnboardingStep.Fields -> facts.hasFields
                OnboardingStep.Notifications -> facts.notificationsAskable
                else -> true
            }
        }
        return (own + facts.guests).sortedBy { it.place }
    }

    fun isDone(stop: SignUpStop, facts: OnboardingFacts): Boolean = when (stop) {
        is OnboardingStep -> isDone(stop, facts)
        // Somebody already past the step it stands before is not led back to it.
        is GuestStop -> stop.id in facts.guestsPassed || (stop.before != null && facts.storedStep > stop.before.code)
    }

    private fun isDone(step: OnboardingStep, facts: OnboardingFacts): Boolean {
        val passed = facts.storedStep > step.code
        return when (step) {
            OnboardingStep.Privacy -> facts.privacyAccepted
            OnboardingStep.Name -> facts.name.isNotBlank()
            OnboardingStep.BirthDate -> facts.hasBirthDate
            OnboardingStep.Gender -> facts.gender != Gender.Unknown
            // The server may fill a default; only a pass by the person counts.
            OnboardingStep.InterestedIn -> facts.interestedIn.isNotEmpty() && passed
            OnboardingStep.Intention -> facts.intention != null && facts.intention != Intention.Unknown
            OnboardingStep.Photos -> facts.usablePhotos >= facts.photosMin && passed
            OnboardingStep.Prompts, OnboardingStep.Notifications -> passed
            OnboardingStep.Fields -> passed && !facts.fieldsMissing
            OnboardingStep.Location -> facts.hasCity || (facts.hasCountry && passed)
            OnboardingStep.Guidelines -> !facts.guidelinesDue && passed
        }
    }

    /** Where sign-up carries on; null when every step is done (only the finish is left). */
    fun resume(facts: OnboardingFacts): SignUpStop? = visible(facts).firstOrNull { !isDone(it, facts) }

    /**
     * Whether a person who left at [stop] can carry on right there: everything
     * before it is done (what is only [kept] on this phone until a later step
     * sends it counts), and it is not one of those answered for good.
     */
    fun canStandAt(stop: SignUpStop, facts: OnboardingFacts, kept: Set<OnboardingStep> = emptySet()): Boolean {
        val way = visible(facts)
        return stop in way &&
            way.takeWhile { it != stop }.all { it in kept || isDone(it, facts) } &&
            (!isDone(stop, facts) || canRevisit(stop, facts))
    }

    /** After [from] is passed: the next step not done yet, after it, else anywhere before; null to finish. */
    fun next(from: SignUpStop, facts: OnboardingFacts): SignUpStop? {
        val way = visible(facts)
        return after(from, way).firstOrNull { !isDone(it, facts) } ?: way.firstOrNull { !isDone(it, facts) && it != from }
    }

    /** Birth date and gender are set once, and a guest asks once; after that going back skips them. */
    fun canRevisit(stop: SignUpStop, facts: OnboardingFacts): Boolean = when (stop) {
        OnboardingStep.Privacy -> false
        OnboardingStep.BirthDate -> !facts.hasBirthDate
        OnboardingStep.Gender -> facts.gender == Gender.Unknown
        is GuestStop -> !isDone(stop, facts)
        else -> true
    }

    /** The step before [from] a person may go back to, or null. */
    fun previous(from: SignUpStop, facts: OnboardingFacts): SignUpStop? {
        val way = visible(facts)
        return way.take(way.size - after(from, way).size).lastOrNull { it != from && canRevisit(it, facts) }
    }

    /** 1-based position of [stop] among the visible steps, and their count, for the progress bar. */
    fun progress(stop: SignUpStop, facts: OnboardingFacts): Pair<Int, Int> {
        val way = visible(facts)
        val index = way.indexOf(stop).takeIf { it >= 0 } ?: way.count { it.place < stop.place }
        return (index + 1) to way.size
    }

    /** The rest of the way after [from]; by its place where it is not on the way any more (a question the phone need not ask now). */
    private fun after(from: SignUpStop, way: List<SignUpStop>): List<SignUpStop> {
        val index = way.indexOf(from)
        return if (index >= 0) way.drop(index + 1) else way.filter { it.place > from.place }
    }
}

/** The catalogue fields sign-up offers: the kinds it can draw, never a special category (asked later, with its consent). */
fun app.core.model.FieldDef.offeredInOnboarding(): Boolean = !sensitive && kind in FIELD_KINDS && label.isNotBlank()

internal val FIELD_KINDS = setOf("single", "multi", "number", "text")
