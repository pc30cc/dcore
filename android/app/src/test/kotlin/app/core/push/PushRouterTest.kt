package app.core.push

import app.core.common.Diag
import app.core.common.FakeClock
import app.core.model.Id
import app.core.model.NewsPage
import app.core.model.PublicUid
import app.core.model.PushData
import app.core.push.news.NewsMemory
import app.core.push.news.NewsReader
import app.core.push.news.Uptime
import app.core.testing.Fixtures
import app.core.testing.MemoryPreferences
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** One push, whatever it is: where it goes, and what is shown. */
class PushRouterTest {

    private class Shade : NotificationSink {
        val shown = mutableListOf<Triple<PushData, String?, String?>>()
        val asWritten = mutableListOf<PushDrawn>()
        override fun show(push: PushData, title: String?, body: String?) { shown += Triple(push, title, body) }
        override fun showAsWritten(push: PushDrawn) { asWritten += push }
        override fun clearConversation(conversationId: String) = Unit
        override fun clearLikes() = Unit
    }

    private class Chat(var account: PublicUid? = "aaaaaaaaaaaaa", var viewing: Id? = null) : PushChatHooks {
        val arrived = mutableListOf<Id>()
        var listReads = 0
        var inboxReads = 0
        override suspend fun signedInAccount(): PublicUid? = account
        override fun isViewing(conversationId: Id): Boolean = viewing == conversationId
        override fun isViewingFirst(requestId: Id): Boolean = viewing == requestId
        override suspend fun messageArrived(conversationId: Id) { arrived += conversationId }
        override suspend fun listChanged() { listReads++ }
        override suspend fun requestArrived() { inboxReads++ }
    }

    private val shade = Shade()
    private val chat = Chat()
    private val router = PushRouter(shade, chat, Diag.Silent)

    private val message = mapOf("type" to "message", "conversationId" to "1287390234923400001", "messageId" to "1287390234923417600")

    @Test
    fun aMessageIsShownWithTheServersTextAndItsThreadMarkedToRead() = runTest {
        assertEquals(PushHandled.Shown, router.onMessage(message, "Negar", "Hello!", 0))
        assertEquals(PushData.NewMessage("1287390234923400001", "1287390234923417600"), shade.shown.single().first)
        assertEquals("Negar", shade.shown.single().second)
        assertEquals(listOf("1287390234923400001"), chat.arrived)
    }

    @Test
    fun aMessageForTheConversationOnScreenIsNotShown() = runTest {
        chat.viewing = "1287390234923400001"
        assertEquals(PushHandled.OnScreen, router.onMessage(message, "Negar", "Hello!", 0))
        assertTrue(shade.shown.isEmpty())
        assertEquals("still read on the screen's next step", 1, chat.arrived.size)
    }

    @Test
    fun aFirstMessageForTheThreadOnScreenIsNotShown() = runTest {
        val first = mapOf("type" to "request", "requestId" to "1287390234923440001")
        assertEquals(PushHandled.Shown, router.onMessage(first, "Negar", "Hello!", 0))
        chat.viewing = "1287390234923440001"
        assertEquals(PushHandled.OnScreen, router.onMessage(first, "Negar", "Hello!", 0))
        assertEquals(1, shade.shown.size)
        assertEquals(2, chat.inboxReads)
    }

    @Test
    fun ringsGoToTheCallsAndNeverToTheShade() = runTest {
        val ring = mapOf(
            "type" to "call_incoming", "callId" to "1287390234923430001", "conversationId" to "1287390234923400001",
            "kind" to "video", "peerName" to "Negar", "expiresAt" to "2026-11-06T09:15:45.000Z",
        )
        assertEquals("no call layer: dropped", PushHandled.Ignored, router.onMessage(ring, null, null, 0))
        val taken = mutableListOf<PushData>()
        router.calls = CallPushHandler { push, _, _ -> taken += push; true }
        assertEquals(PushHandled.ToCalls, router.onMessage(ring, null, null, 0))
        assertEquals(PushHandled.ToCalls, router.onMessage(mapOf("type" to "call_cancel", "callId" to "1287390234923430001", "reason" to "cancelled"), null, null, 0))
        assertEquals(2, taken.size)
        assertTrue(shade.shown.isEmpty())
    }

    @Test
    fun aMissedCallIsTheCallLayersFirstAndOursOtherwise() = runTest {
        val missed = mapOf("type" to "call_missed", "callId" to "1287390234923430001", "conversationId" to "1287390234923400001")
        router.calls = CallPushHandler { _, _, _ -> false }
        assertEquals(PushHandled.Shown, router.onMessage(missed, "Missed call", "Negar", 0))
        assertTrue(shade.shown.single().first is PushData.CallMissed)
    }

    @Test
    fun aPushForNobodySignedInIsDropped() = runTest {
        chat.account = null
        assertEquals(PushHandled.Ignored, router.onMessage(message, "Negar", "Hello!", 0))
        assertTrue(shade.shown.isEmpty())
        assertTrue(chat.arrived.isEmpty())
    }

    @Test
    fun aMatchReadsTheListAndARequestTheInboxAndBothShow() = runTest {
        router.onMessage(mapOf("type" to "match", "conversationId" to "1287390234923400001"), null, null, 0)
        assertEquals(1, chat.listReads)
        assertEquals(0, chat.inboxReads)
        router.onMessage(mapOf("type" to "request", "requestId" to "1287390234923440001"), null, null, 0)
        assertEquals("a request is not a conversation: the list stays", 1, chat.listReads)
        assertEquals(1, chat.inboxReads)
        assertEquals(listOf("m:1287390234923400001", "r:1287390234923440001"), shade.shown.map { NotificationTags.of(it.first) })
    }

    @Test
    fun unknownAndMalformedPushesAreIgnored() = runTest {
        assertEquals(PushHandled.Ignored, router.onMessage(mapOf("type" to "sparkle"), "x", "y", 0))
        assertEquals(PushHandled.Ignored, router.onMessage(mapOf("type" to "message", "conversationId" to "x"), "x", "y", 0))
        assertEquals(PushHandled.Ignored, router.onMessage(emptyMap(), null, null, 0))
        assertTrue(shade.shown.isEmpty())
    }

    @Test
    fun eachPushOpensItsPlaceAndTagsItsNotificationAsTheServerDoes() {
        assertEquals(OpenTarget.Thread("12"), OpenTargets.of(PushData.NewMessage("12", "13")))
        assertEquals(OpenTarget.Thread("12"), OpenTargets.of(PushData.NewMatch("12")))
        assertEquals(OpenTarget.Thread("12"), OpenTargets.of(PushData.CallMissed("9", "12")))
        assertEquals(OpenTarget.FirstMessage("5"), OpenTargets.of(PushData.NewRequest("5")))
        assertEquals(OpenTarget.Likes, OpenTargets.of(PushData.NewLike(3)))
        assertEquals(null, OpenTargets.of(PushData.CallCancel("9", "ended")))
        // A campaign push carries the id its open is reported under, its in-app path and its open proof (a test push has none).
        assertEquals(OpenTarget.Offer("42", "/store?plan=plus", SIG), OpenTargets.of(PushData.Offer("42", "/store?plan=plus", SIG)))
        assertEquals(
            mapOf("type" to "offer", "campaignId" to "42", "deeplink" to "/likes", "openSig" to SIG),
            OpenTargets.extras(PushData.Offer("42", "/likes", SIG)),
        )
        assertEquals(mapOf("type" to "offer", "campaignId" to "0", "deeplink" to "/likes"), OpenTargets.extras(PushData.Offer("0", "/likes")))
        assertEquals("c:12", NotificationTags.of(PushData.NewMessage("12", "13")))
        assertEquals("m:12", NotificationTags.of(PushData.NewMatch("12")))
        assertEquals("likes", NotificationTags.of(PushData.NewLike(3)))
        assertEquals("r:5", NotificationTags.of(PushData.NewRequest("5")))
        assertEquals("call:9", NotificationTags.of(PushData.CallMissed("9", "12")))
        assertEquals(PushChannels.MESSAGES, NotificationTags.channel(PushData.CallMissed("9", "12")))
        assertEquals(PushChannels.MATCHES, NotificationTags.channel(PushData.NewMatch("12")))
        // The app's own notification carries the same keys a system-drawn one does.
        assertEquals(mapOf("type" to "message", "conversationId" to "12", "messageId" to "13"), OpenTargets.extras(PushData.NewMessage("12", "13")))
    }
    /**
     * A support answer: the inbox hears it (the dot); its notification is
     * drawn unless that request's thread is on screen, and it carries only
     * the server's generic words.
     */
    @Test
    fun aSupportAnswerRaisesTheDotAndIsNotDrawnOverItsOwnThread() = runTest {
        val heard = mutableListOf<Id>()
        var onScreen: Id? = null
        router.support = SupportPushHandler { id -> heard += id; id == onScreen }
        val push = mapOf("type" to "support", "ticketId" to "1287390234923488001")

        assertEquals(PushHandled.Shown, router.onMessage(push, "Support replied", "Tap to read the answer.", 0))
        assertEquals(PushData.SupportReply("1287390234923488001"), shade.shown.single().first)
        assertEquals(listOf("1287390234923488001"), heard)

        onScreen = "1287390234923488001"
        assertEquals(PushHandled.OnScreen, router.onMessage(push, "Support replied", "Tap to read the answer.", 0))
        assertEquals("not drawn over its own thread", 1, shade.shown.size)
        assertEquals(2, heard.size)

        // Nobody signed in: dropped before the inbox hears it.
        chat.account = null
        assertEquals(PushHandled.Ignored, router.onMessage(push, null, null, 0))
        assertEquals(2, heard.size)
    }

    /** A campaign push in front is drawn with its open proof, so the tap carries it; a malformed proof is no proof. */
    @Test
    fun aCampaignPushInFrontIsDrawnWithItsOpenProof() = runTest {
        val offer = mapOf("type" to "offer", "campaignId" to "42", "deeplink" to "/likes", "openSig" to SIG)
        assertEquals(PushHandled.Shown, router.onMessage(offer, "A new plan", "Open it.", 0))
        assertEquals(PushData.Offer("42", "/likes", SIG), shade.shown.last().first)
        for (bad in listOf("", "short", SIG + "x", SIG.dropLast(1) + "+", SIG.dropLast(1) + "=", " $SIG")) {
            router.onMessage(offer + ("openSig" to bad), null, null, 0)
            assertEquals(bad, PushData.Offer("42", "/likes"), shade.shown.last().first)
        }
        router.onMessage(offer - "openSig", null, null, 0)
        assertEquals(PushData.Offer("42", "/likes"), shade.shown.last().first)
        // The proof is per person: a push's text form never carries it.
        assertTrue(shade.shown.none { SIG in it.first.toString() })
    }

    /** A like push in front is drawn and tells the app, so the Likes list and count follow it. */
    @Test
    fun aLikePushInFrontTellsTheLikesList() = runTest {
        val likes = mutableListOf<Int?>()
        router.likes = { likes += it }
        assertEquals(PushHandled.Shown, router.onMessage(mapOf("type" to "like", "total" to "4"), "New like", null, 0))
        assertEquals(PushData.NewLike(4), shade.shown.last().first)
        router.onMessage(mapOf("type" to "like"), null, null, 0)
        assertEquals(listOf<Int?>(4, null), likes)
    }

    @Test
    fun aDecidedReportInFrontIsDrawnAndTellsTheReportsPage() = runTest {
        var told = 0
        router.reports = { told++ }
        val data = mapOf("type" to "report_outcome", "reportId" to "122804992858927105", "outcome" to "reviewed")
        assertEquals(PushHandled.Shown, router.onMessage(data, "Your report was reviewed", "Thanks for reporting.", 0))
        assertEquals(PushData.ReportOutcome("122804992858927105", app.core.model.ReportState.Reviewed), shade.shown.single().first)
        assertEquals("Your report was reviewed", shade.shown.single().second)
        assertEquals(1, told)
    }

    @Test
    fun aReminderIsShownUnlessItsConversationIsOnScreen() = runTest {
        val data = mapOf("type" to "nudge", "conversationId" to "1287390234923400001", "kind" to "turn")
        chat.viewing = "1287390234923400001"
        assertEquals(PushHandled.OnScreen, router.onMessage(data, "Negar is waiting for your reply", null, 0))
        assertTrue(shade.shown.isEmpty())
        chat.viewing = null
        assertEquals(PushHandled.Shown, router.onMessage(data, "Negar is waiting for your reply", null, 0))
        assertEquals(PushData.Nudge("1287390234923400001", "turn"), shade.shown.single().first)
        assertTrue("a reminder is no new message", chat.arrived.isEmpty())
    }

    /** Where the server keeps a list of news for this phone, Google's pushes are data only: their text is in the data. */
    @Test
    fun aPushOfDataOnlyIsDrawnWithTheTextItCarries() = runTest {
        assertEquals(PushHandled.Shown, router.onMessage(message + mapOf("id" to "1290", "title" to "پیام تازه", "body" to "یه پیام تازه داری."), null, null, 0))
        assertEquals("پیام تازه", shade.shown.single().second)
        assertEquals("یه پیام تازه داری.", shade.shown.single().third)
    }

    /** One push by both ways, whichever is first, and in another start of the app too: shown once. */
    @Test
    fun aPushThatCameByBothWaysIsShownOnce() = runTest {
        val kept = MemoryPreferences()
        val page = Fixtures.decode("news", NewsPage.serializer())
        val match = page.items.first { it.data["type"] == "match" }
        val text = page.items.first { it.data["type"] == "message" }
        fun phone(): Pair<PushRouter, NewsReader> {
            val memory = NewsMemory(kept)
            val router = PushRouter(shade, chat, Diag.Silent, firstTime = memory::firstTime, inFront = { false })
            router.calls = CallPushHandler { _, _, _ -> true }
            val clock = FakeClock(page.now.toEpochMilli())
            return router to NewsReader({ page }, memory, { data, at -> router.onMessage(data, null, null, at) }, { false }, { Uptime(1, 1) }, clock, Diag.Silent)
        }

        // Google brought the match; then the phone asked for its list, which has it and a message.
        val (router, reader) = phone()
        assertEquals(PushHandled.Shown, router.onMessage(match.data, null, null, 0))
        reader.read()
        assertEquals(listOf("match", "message"), shade.shown.map { it.first.type })

        // The app is started anew, and Google brings the message late.
        val (later, _) = phone()
        assertEquals(PushHandled.Repeated, later.onMessage(text.data, null, null, 0))
        assertEquals(PushHandled.Repeated, later.onMessage(match.data, "A new match", "Say hello.", 0))
        assertEquals(2, shade.shown.size)
    }

    /** A ring that came by one way does not start again by the other; its stop has an id of its own. */
    @Test
    fun aRingByBothWaysRingsOnceAndItsStopIsHeard() = runTest {
        val memory = NewsMemory(MemoryPreferences())
        val router = PushRouter(shade, chat, Diag.Silent, firstTime = memory::firstTime)
        val taken = mutableListOf<PushData>()
        router.calls = CallPushHandler { push, _, _ -> taken += push; true }
        val ring = Fixtures.decode("news", NewsPage.serializer()).items.first { it.data["type"] == "call_incoming" }.data
        assertEquals(PushHandled.ToCalls, router.onMessage(ring, null, null, 0))
        assertEquals(PushHandled.Repeated, router.onMessage(ring, null, null, 0))
        val stop = mapOf("type" to "call_cancel", "callId" to "1287390234923430001", "reason" to "cancelled", "id" to "1290067327571542999")
        assertEquals(PushHandled.ToCalls, router.onMessage(stop, null, null, 0))
        assertEquals(listOf("call_incoming", "call_cancel"), taken.map { it.type })
    }

    /** A push nobody is signed in for is not counted as seen: whoever signs in hears of it. */
    @Test
    fun aPushThatWasDroppedIsNotTakenForASeenOne() = runTest {
        val memory = NewsMemory(MemoryPreferences())
        val router = PushRouter(shade, chat, Diag.Silent, firstTime = memory::firstTime)
        val push = message + ("id" to "1290066712003215360")
        chat.account = null
        assertEquals(PushHandled.Ignored, router.onMessage(push, null, null, 0))
        chat.account = "aaaaaaaaaaaaa"
        assertEquals(PushHandled.Shown, router.onMessage(push, null, null, 0))
    }

    @Test
    fun aPushOfATypeThisBuildDoesNotKnowIsDrawnAsWritten() = runTest {
        val gift = mapOf("type" to "gift", "id" to "1290", "title" to "یه هدیه داری", "body" to "بازش کن.", "channel" to "likes", "tag" to "gift:7")
        assertEquals(PushHandled.Shown, router.onMessage(gift, null, null, 0))
        assertEquals(PushDrawn("gift", "یه هدیه داری", "بازش کن.", "likes", "gift:7"), shade.asWritten.single())
        // A channel the app does not have, or one that rings, is the account's; without a tag it stands for itself.
        for (channel in listOf("sparkles", PushChannels.CALLS, PushChannels.CONNECTION, "")) {
            router.onMessage(gift + ("channel" to channel) - "tag", null, null, 0)
            assertEquals(PushDrawn("gift", "یه هدیه داری", "بازش کن.", PushChannels.ACCOUNT, "gift:1290"), shade.asWritten.last())
        }
        // Without something to read there is nothing to show.
        val drawn = shade.asWritten.size
        assertEquals(PushHandled.Ignored, router.onMessage(gift - "body", null, null, 0))
        assertEquals(PushHandled.Ignored, router.onMessage(gift + ("title" to " "), null, null, 0))
        assertEquals(drawn, shade.asWritten.size)
    }

    /** A known type whose data a newer server shaped otherwise still says what it has to say; a ring never does. */
    @Test
    fun aPushWhoseDataCannotBeReadIsDrawnAsWritten() = runTest {
        val odd = mapOf("type" to "message", "conversationId" to "x", "id" to "1291", "title" to "پیام تازه", "body" to "یه پیام تازه داری.", "channel" to "messages")
        assertEquals(PushHandled.Shown, router.onMessage(odd, null, null, 0))
        assertEquals(PushChannels.MESSAGES, shade.asWritten.single().channel)
        router.calls = CallPushHandler { _, _, _ -> true }
        assertEquals(PushHandled.Ignored, router.onMessage(odd + ("type" to "call_incoming"), null, null, 0))
        assertEquals(1, shade.asWritten.size)
    }

    /** A phone in a pocket shows the notification and asks the server for nothing; the screens hear of it when they are looked at. */
    @Test
    fun inTheBackgroundTheScreensHearOfAPushOnlyOnTheWayBack() = runTest {
        var front = false
        val router = PushRouter(shade, chat, Diag.Silent, inFront = { front })
        var reports = 0
        val replies = mutableListOf<Id>()
        router.reports = { reports++ }
        router.support = SupportPushHandler { replies += it; false }
        repeat(3) { router.onMessage(mapOf("type" to "match", "conversationId" to "1287390234923400001"), null, null, 0) }
        router.onMessage(mapOf("type" to "request", "requestId" to "1287390234923440001"), null, null, 0)
        router.onMessage(mapOf("type" to "report_outcome", "reportId" to "122804992858927105", "outcome" to "reviewed"), null, null, 0)
        router.onMessage(mapOf("type" to "support", "ticketId" to "1287390234923488001"), null, null, 0)
        assertEquals(6, shade.shown.size)
        assertEquals(0, chat.listReads + chat.inboxReads + reports + replies.size)

        front = true
        router.backInFront()
        assertEquals("three matches are one reading of the list", 1, chat.listReads)
        assertEquals(1, chat.inboxReads)
        assertEquals(1, reports)
        assertEquals(listOf("1287390234923488001"), replies)
        router.backInFront()
        assertEquals("told once", 1, chat.listReads)

        // Signed out in between: nobody's news.
        front = false
        router.onMessage(mapOf("type" to "match", "conversationId" to "1287390234923400001"), null, null, 0)
        router.forget()
        front = true
        router.backInFront()
        assertEquals(1, chat.listReads)
    }

    private companion object {
        /** The shared offer fixture's proof. */
        const val SIG = "Jx3fQ0mZtR8bWk-2"
    }
}
