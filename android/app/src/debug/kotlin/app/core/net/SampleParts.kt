package app.core.net

import app.core.common.Clock
import app.core.model.CrashReport
import app.core.model.HiddenContact
import app.core.model.HiddenContactsConfig
import app.core.model.Id
import app.core.model.NewsConfig
import app.core.model.NewsItem
import app.core.model.NewsPage
import app.core.model.NewsToken
import app.core.model.Opener
import app.core.model.OpenerConfig
import app.core.model.OwnOpener
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.PublicUid
import app.core.model.TextState
import app.core.model.UploadTarget
import app.core.model.Verification
import app.core.model.VerificationPrompt
import app.core.model.VerificationRefusal
import app.core.model.VerificationStatus
import app.core.model.VerificationTicket
import app.core.model.VerificationUpload
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

// The newer features of [SampleApi], each with its own small memory. They
// answer as the contracts say, so a test or a picture can reach every state.
// Nothing here is synchronised: the sample's one lock is held around them.

/** A refusal as the funnel reports it. */
internal fun refuse(status: Int, code: String, vararg members: Pair<String, Any?>): Nothing =
    throw ApiError.Http(status, Problem.of(status, code, *members))

/**
 * The face check: three starts in 24 hours, an hour to send the clip, and the
 * team's answer a few seconds after it came.
 */
internal class SampleFaceCheck(private val clock: Clock, private val nextId: () -> Id) {

    /** What the team says of the next clip: a reason for a no, or null for a yes. */
    var refusal: VerificationRefusal? = null

    /** How long the team takes. A picture of the waiting page sets it high. */
    var decideAfter: Duration = Duration.ofSeconds(10)

    private class Check(val id: Id, val startedAt: Instant) {
        var bytes: Long? = null
        var arrived: Boolean = false
        var sentAt: Instant? = null
        val expiresAt: Instant get() = startedAt.plus(CLIP_TTL)
    }

    private val starts = mutableListOf<Instant>()
    private var check: Check? = null

    /** What stands when no check is under way. */
    private var settled = Verification(VerificationStatus.None)
    private var gifted = false

    /** Puts the person into [state], for a picture. */
    fun put(state: Verification) {
        check = null
        settled = state
    }

    fun state(): Verification {
        val now = clock.now()
        val open = check?.takeIf { it.sentAt != null || now < it.expiresAt }
        if (open == null) check = null
        val sent = open?.sentAt
        val state = when {
            open == null -> settled
            sent != null -> Verification(VerificationStatus.Pending, checkId = open.id, sentAt = sent)
            else -> Verification(VerificationStatus.Started, checkId = open.id, expiresAt = open.expiresAt)
        }
        val next = nextStartAt(now).takeUnless { state.state == VerificationStatus.Pending || state.state == VerificationStatus.Verified }
        return state.copy(superLike = !gifted, nextStartAt = state.nextStartAt ?: next)
    }

    fun start(mainPhotoApproved: Boolean): VerificationTicket {
        val now = clock.now()
        when (state().state) {
            VerificationStatus.Pending -> refuse(409, ProblemCodes.FACE_CHECK_OPEN)
            VerificationStatus.Verified -> refuse(409, ProblemCodes.ALREADY_VERIFIED)
            else -> Unit
        }
        if (!mainPhotoApproved) refuse(422, ProblemCodes.MAIN_PHOTO_REQUIRED)
        nextStartAt(now)?.let { refuse(429, ProblemCodes.QUOTA_EXCEEDED, "feature" to "face_check", "resetsAt" to it, "canBuy" to false) }
        val prompts = PROMPTS[starts.size % PROMPTS.size]
        starts += now
        val made = Check(nextId(), now)
        check = made
        return VerificationTicket(made.id, prompts, made.expiresAt)
    }

    fun link(checkId: Id, bytes: Long): UploadTarget {
        val open = awaited(checkId)
        if (bytes <= 0) refuse(400, ProblemCodes.VALIDATION_FAILED)
        if (bytes > VerificationUpload.MAX_BYTES) refuse(413, ProblemCodes.PAYLOAD_TOO_LARGE)
        open.bytes = bytes
        return UploadTarget(
            url = "https://uploads.example.com$PATH$checkId?X-Amz-Signature=sample",
            method = "PUT",
            headers = mapOf("Content-Type" to VerificationUpload.MIME, "Content-Length" to bytes.toString()),
            expiresAt = clock.now().plusSeconds(900),
        )
    }

    /** The presigned PUT: exactly the size the link was made for. */
    fun put(checkId: Id, size: Int, contentType: String) {
        val open = check?.takeIf { it.id == checkId && it.sentAt == null } ?: refuseUpload()
        if (open.bytes != size.toLong() || contentType != VerificationUpload.MIME) refuseUpload()
        open.arrived = true
    }

    fun submit(checkId: Id): Verification {
        if (check?.id == checkId && check?.sentAt != null) return state()
        val open = awaited(checkId)
        if (!open.arrived) refuse(422, ProblemCodes.UPLOAD_MISSING)
        open.sentAt = clock.now()
        return state()
    }

    /** The team's part: true when it said yes just now. [superLike] hears of the gift that goes with the first one. */
    fun decide(text: (VerificationRefusal) -> String, superLike: () -> Unit): Boolean {
        val open = check ?: return false
        val sent = open.sentAt ?: return false
        val now = clock.now()
        if (now < sent.plus(decideAfter)) return false
        check = null
        val no = refusal
        if (no != null) {
            settled = Verification(VerificationStatus.Refused, sentAt = sent, decidedAt = now, reason = no, reasonText = text(no))
            return false
        }
        settled = Verification(VerificationStatus.Verified, decidedAt = now)
        if (!gifted) superLike()
        gifted = true
        return true
    }

    /** The main photo changed: a yes, and a clip that waits, are over. */
    fun mainPhotoChanged() {
        val waited = check?.sentAt != null
        if (settled.state != VerificationStatus.Verified && !waited) return
        check = null
        settled = Verification(VerificationStatus.Lapsed, decidedAt = clock.now())
    }

    private fun awaited(checkId: Id): Check =
        check?.takeIf { it.id == checkId && it.sentAt == null && clock.now() < it.expiresAt } ?: refuse(404, ProblemCodes.NOT_FOUND)

    private fun nextStartAt(now: Instant): Instant? {
        starts.removeAll { it.plus(DAY) <= now }
        return if (starts.size < STARTS_PER_DAY) null else starts.first().plus(DAY)
    }

    companion object {
        /** Where a clip's upload goes in the sample's storage. */
        const val PATH = "/fcu/"
        private const val STARTS_PER_DAY = 3
        private val CLIP_TTL: Duration = Duration.ofHours(1)
        private val DAY: Duration = Duration.ofHours(24)
        private val PROMPTS = listOf(
            listOf(VerificationPrompt.TurnLeft, VerificationPrompt.Smile),
            listOf(VerificationPrompt.Blink, VerificationPrompt.TurnRight),
            listOf(VerificationPrompt.Smile, VerificationPrompt.TurnRight),
        )
    }
}

/** Storage's own refusal: it has no code. */
internal fun refuseUpload(): Nothing = throw ApiError.Http(403, Problem(status = 403, code = null))

/** The numbers this person is hidden from. Whose they are is never said, here neither. */
internal class SampleHiddenContacts(private val clock: Clock, private val nextId: () -> Id) {
    private val rows = linkedMapOf<String, HiddenContact>()
    private var day: LocalDate? = null
    private var added = 0

    fun list(): List<HiddenContact> = rows.values.reversed()

    fun add(phone: String, own: String?, config: HiddenContactsConfig): HiddenContact {
        if (phone.isBlank() || phone.length > 40) refuse(400, ProblemCodes.VALIDATION_FAILED)
        val number = normal(phone) ?: refuse(400, ProblemCodes.PHONE_INVALID)
        if (number == own) refuse(422, ProblemCodes.PHONE_OWN)
        rows[number]?.let { return it }
        if (rows.size >= config.max) refuse(422, ProblemCodes.LIMIT_REACHED, "limit" to config.max)
        val today = clock.now().atOffset(ZoneOffset.UTC).toLocalDate()
        if (day != today) {
            day = today
            added = 0
        }
        if (added >= config.perDay) {
            val midnight = today.plusDays(1).atStartOfDay().toInstant(ZoneOffset.UTC)
            refuse(429, ProblemCodes.QUOTA_EXCEEDED, "feature" to "hidden_contacts", "resetsAt" to midnight, "canBuy" to false)
        }
        added++
        return HiddenContact(nextId(), clock.now()).also { rows[number] = it }
    }

    fun remove(id: Id) {
        rows.entries.removeAll { it.value.id == id }
    }

    fun clear() = rows.clear()

    /** `+` and the digits, or null: an Iranian number has to be a mobile one, and no country is guessed. */
    private fun normal(phone: String): String? {
        val said = phone.filterNot { it.isWhitespace() || it in "-.()" || it in IGNORED }
            .map { it.digitToIntOrNull()?.digitToChar() ?: it }.joinToString("")
        val number = if (said.startsWith("00")) "+" + said.drop(2) else said
        if (!NUMBER.matches(number)) return null
        return number.takeUnless { it.startsWith("+98") && !IRANIAN.matches(it) }
    }

    private companion object {
        /** Half spaces and direction marks. */
        const val IGNORED = "\u200c\u200d\u200e\u200f\u202a\u202b\u202c\u2066\u2067\u2068\u2069"
        val NUMBER = Regex("^\\+[1-9][0-9]{7,14}$")
        val IRANIAN = Regex("^\\+989[0-9]{9}$")
    }
}

/** The opening questions: the person's own, and those some of the sample's people have. */
internal class SampleOpeners(private val clock: Clock) {
    private var own: OwnOpener? = null
    private var since: Instant? = null

    /** What the next question becomes: read by a person first ([TextState.Checking]) or refused after it was read. */
    var next: TextState = TextState.Approved

    fun own(): OwnOpener? {
        val current = own ?: return null
        val asked = since
        if (current.status == TextState.Checking && asked != null && next == TextState.Approved && clock.now() >= asked.plus(READ)) {
            own = current.copy(status = TextState.Approved)
        }
        return own
    }

    fun put(text: String, refused: List<String>, reason: String): OwnOpener {
        val line = text.trim().replace(Regex("\\s+"), " ")
        if (line.none { it.isLetter() } || line.codePointCount(0, line.length) > OpenerConfig.MAX_LENGTH) refuse(400, ProblemCodes.VALIDATION_FAILED)
        if (CONTACT.containsMatchIn(line)) refuse(422, ProblemCodes.TEXT_REFUSED, "reason" to "contact")
        if (refused.any { line.contains(it, ignoreCase = true) }) refuse(422, ProblemCodes.TEXT_REFUSED)
        own?.takeIf { it.text == line }?.let { return it }
        since = clock.now()
        return OwnOpener(line, next, reason.takeIf { next == TextState.Rejected }).also { own = it }
    }

    fun delete() {
        own = null
    }

    fun of(id: PublicUid): Opener? = PEOPLE[id]?.let(::Opener)

    private companion object {
        val READ: Duration = Duration.ofSeconds(10)
        val CONTACT = Regex("@|https?:|www\\.|[0-9۰-۹]{7,}")
        val PEOPLE = mapOf(
            "bnegar2kq7xm4" to "بهترین چای زندگیت کجا بود؟",
            "celif5ztr3wa2" to "Hafta sonu sabahı ilk ne yaparsın?",
            "dolivia6nb4ks" to "Which song have you had on repeat lately?",
        )
    }
}

/** What waits for this phone when Google could not bring it. */
internal class SampleNews(private val clock: Clock, private val nextId: () -> Id) {
    private val waiting = mutableListOf<NewsItem>()

    /** Leaves a push in the list, as the server does beside Google's. */
    fun leave(data: Map<String, String>, livesFor: Duration = Duration.ofDays(1)): NewsItem {
        val id = nextId()
        val now = clock.now()
        return NewsItem(id, sentAt = now, expiresAt = now.plus(livesFor), data = data + ("id" to id)).also { waiting += it }
    }

    fun page(after: Id?, config: NewsConfig): NewsPage {
        if (!config.enabled) refuse(403, ProblemCodes.NEWS_OFF)
        val handled = waiting.indexOfFirst { it.id == after }
        if (handled >= 0) repeat(handled + 1) { waiting.removeAt(0) }
        val now = clock.now()
        waiting.removeAll { it.expiresAt <= now }
        return NewsPage(now, nextCheckSeconds = config.checkMinutes * 60L, items = waiting.take(PAGE))
    }

    fun token(user: PublicUid, config: NewsConfig): NewsToken {
        if (!config.enabled) refuse(403, ProblemCodes.NEWS_OFF)
        if (!config.live) refuse(403, ProblemCodes.NEWS_LIVE_OFF)
        return NewsToken("wss://rt.example.com/connection/websocket", "sample-news", clock.now().plusSeconds(3_600), "news:#$user")
    }

    private companion object {
        const val PAGE = 30
    }
}

/** The crash reports that came, for tests. */
internal class SampleCrashes {
    val received = mutableListOf<CrashReport>()
}
