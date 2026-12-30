package app.core.net

import app.core.common.FakeClock
import app.core.model.HiddenContactsConfig
import app.core.model.NewsConfig
import app.core.model.ProblemCodes
import app.core.model.TextState
import app.core.model.VerificationRefusal
import app.core.model.VerificationStatus
import app.core.model.VerificationUpload
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.time.Duration

/** The sample backend's newer parts answer by the server's rules, so a screen built on them meets the real answers. */
class SamplePartsTest {

    private val clock = FakeClock()
    private var ids = 0L
    private val nextId = { (++ids).toString() }

    private fun refused(status: Int, code: String?, block: () -> Unit) {
        try {
            block()
        } catch (e: ApiError.Http) {
            assertEquals(code, e.problem.code)
            assertEquals(status, e.status)
            return
        }
        fail("expected $status $code")
    }

    private fun SampleFaceCheck.film(): String {
        val ticket = start(mainPhotoApproved = true)
        assertTrue(ticket.isKnown)
        val link = link(ticket.checkId, 4_000)
        assertTrue(link.url.contains(SampleFaceCheck.PATH))
        put(ticket.checkId, 4_000, VerificationUpload.MIME)
        submit(ticket.checkId)
        return ticket.checkId
    }

    @Test
    fun aClipIsStartedSentAndAnswered() {
        val check = SampleFaceCheck(clock, nextId)
        assertEquals(VerificationStatus.None, check.state().state)
        assertTrue(check.state().superLike)
        val ticket = check.start(mainPhotoApproved = true)
        assertEquals(VerificationStatus.Started, check.state().state)
        refused(422, ProblemCodes.UPLOAD_MISSING) { check.submit(ticket.checkId) }
        check.link(ticket.checkId, 9_000)
        refused(403, null) { check.put(ticket.checkId, 8_999, VerificationUpload.MIME) }
        check.put(ticket.checkId, 9_000, VerificationUpload.MIME)
        assertEquals(VerificationStatus.Pending, check.submit(ticket.checkId).state)
        // Sent twice says where it stands.
        assertEquals(VerificationStatus.Pending, check.submit(ticket.checkId).state)
        refused(409, ProblemCodes.FACE_CHECK_OPEN) { check.start(mainPhotoApproved = true) }
        assertFalse(check.decide({ "" }) {})
        clock.advance(10_000)
        var gifts = 0
        assertTrue(check.decide({ "" }) { gifts++ })
        assertEquals(1, gifts)
        assertEquals(VerificationStatus.Verified, check.state().state)
        assertFalse("the gift goes once", check.state().superLike)
        refused(409, ProblemCodes.ALREADY_VERIFIED) { check.start(mainPhotoApproved = true) }
        check.mainPhotoChanged()
        assertEquals(VerificationStatus.Lapsed, check.state().state)
    }

    @Test
    fun threeStartsADayAndAnApprovedPhoto() {
        val check = SampleFaceCheck(clock, nextId)
        refused(422, ProblemCodes.MAIN_PHOTO_REQUIRED) { check.start(mainPhotoApproved = false) }
        check.refusal = VerificationRefusal.Unclear
        repeat(3) {
            check.film()
            clock.advance(10_000)
            assertFalse(check.decide({ "تاریک بود" }) { fail("no gift for a no") })
        }
        val state = check.state()
        assertEquals(VerificationStatus.Refused, state.state)
        assertEquals("تاریک بود", state.reasonText)
        assertNotNull("the day's three are used", state.nextStartAt)
        refused(429, ProblemCodes.QUOTA_EXCEEDED) { check.start(mainPhotoApproved = true) }
        clock.advance(Duration.ofHours(24).toMillis())
        assertNull(check.state().nextStartAt)
        assertTrue(check.start(mainPhotoApproved = true).prompts.isNotEmpty())
    }

    @Test
    fun aCheckNobodySentRunsOut() {
        val check = SampleFaceCheck(clock, nextId)
        val ticket = check.start(mainPhotoApproved = true)
        clock.advance(Duration.ofHours(1).toMillis())
        assertEquals(VerificationStatus.None, check.state().state)
        refused(404, ProblemCodes.NOT_FOUND) { check.link(ticket.checkId, 10) }
    }

    @Test
    fun aNumberIsHiddenOnceAndSaysNothingOfWhoseItIs() {
        val hidden = SampleHiddenContacts(clock, nextId)
        val config = HiddenContactsConfig(enabled = true, perDay = 2, max = 3)
        val own = "+989120000001"
        val first = hidden.add("+98 912 000 0002", own, config)
        assertEquals(first, hidden.add("+989120000002", own, config))
        assertEquals(first, hidden.add("+۹۸۹۱۲۰۰۰۰۰۰۲", own, config))
        refused(422, ProblemCodes.PHONE_OWN) { hidden.add(own, own, config) }
        refused(400, ProblemCodes.PHONE_INVALID) { hidden.add("09120000003", own, config) }
        refused(400, ProblemCodes.PHONE_INVALID) { hidden.add("+982188888888", own, config) }
        val second = hidden.add("+989120000003", own, config)
        assertEquals(listOf(second, first), hidden.list())
        refused(429, ProblemCodes.QUOTA_EXCEEDED) { hidden.add("+989120000004", own, config) }
        clock.advance(Duration.ofDays(1).toMillis())
        hidden.add("+989120000004", own, config)
        refused(422, ProblemCodes.LIMIT_REACHED) { hidden.add("+989120000005", own, config) }
        hidden.remove(first.id)
        hidden.remove(first.id)
        assertEquals(2, hidden.list().size)
        hidden.clear()
        assertTrue(hidden.list().isEmpty())
    }

    @Test
    fun aQuestionIsOneLineAndRead() {
        val openers = SampleOpeners(clock)
        assertNull(openers.own())
        openers.next = TextState.Checking
        assertEquals("بهترین چای زندگیت کجا بود؟", openers.put("  بهترین چای\n زندگیت   کجا بود؟ ", listOf("spam"), "").text)
        assertEquals(TextState.Checking, openers.own()?.status)
        refused(422, ProblemCodes.TEXT_REFUSED) { openers.put("شماره‌ت چنده؟ 09121234567", emptyList(), "") }
        refused(422, ProblemCodes.TEXT_REFUSED) { openers.put("spam or ham?", listOf("spam"), "") }
        refused(400, ProblemCodes.VALIDATION_FAILED) { openers.put("؟؟؟", emptyList(), "") }
        refused(400, ProblemCodes.VALIDATION_FAILED) { openers.put("آ".repeat(121), emptyList(), "") }
        openers.next = TextState.Rejected
        assertEquals("نه", openers.put("یه سؤال دیگه؟", emptyList(), "نه").rejectReason)
        openers.delete()
        assertNull(openers.own())
    }

    @Test
    fun theNewsListIsHandledUpToTheLastOne() {
        val news = SampleNews(clock, nextId)
        val config = NewsConfig(enabled = true, checkMinutes = 30, live = true)
        val a = news.leave(mapOf("type" to "account"))
        val b = news.leave(mapOf("type" to "verification"), livesFor = Duration.ofMinutes(5))
        assertEquals(listOf(a, b), news.page(null, config).items)
        assertEquals(1_800L, news.page(null, config).nextCheckSeconds)
        assertEquals(listOf(b), news.page(a.id, config).items)
        clock.advance(Duration.ofMinutes(6).toMillis())
        assertTrue("one that ran out is not shown", news.page(a.id, config).items.isEmpty())
        refused(403, ProblemCodes.NEWS_OFF) { news.page(null, NewsConfig()) }
        refused(403, ProblemCodes.NEWS_LIVE_OFF) { news.token("bq3vx7k2mze4a", config.copy(live = false)) }
        assertEquals("news:#bq3vx7k2mze4a", news.token("bq3vx7k2mze4a", config).channel)
    }
}
