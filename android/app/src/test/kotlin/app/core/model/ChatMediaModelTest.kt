package app.core.model

import app.core.billing.PlanGroup
import app.core.billing.PlanNeed
import app.core.feature.paywall.PaywallEntry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The plan's chat media switches on the wire: `chatMedia` in the
 * entitlements (and the realtime event), `chat_photos`, `chat_voice` and
 * `chat_gifs` in a store plan's features, and the `chat_media_not_allowed`
 * refusal. A server older than the switches sends none of them: everything
 * stays open.
 */
class ChatMediaModelTest {

    private fun entitlements(json: String) = Wire.json.decodeFromString(Entitlements.serializer(), json)

    @Test
    fun entitlementsWithoutTheSwitchesAllowEverything() {
        val older = entitlements("""{"plan":"free","features":{"see_likes":false}}""")
        assertEquals(ChatMedia(photos = true, voice = true, gifs = true), older.chatMedia)
        assertEquals("a null reads as absent", ChatMedia(), entitlements("""{"plan":"free","chatMedia":null}""").chatMedia)
        assertEquals("a member left out is on", ChatMedia(photos = false), entitlements("""{"plan":"free","chatMedia":{"photos":false}}""").chatMedia)
    }

    @Test
    fun theSwitchesTheServerSendsAreRead() {
        val e = entitlements("""{"plan":"plus","chatMedia":{"photos":false,"voice":true,"gifs":false}}""")
        assertEquals(ChatMedia(photos = false, voice = true, gifs = false), e.chatMedia)
        assertFalse(e.chatMedia.allows(ChatMediaKind.Photo))
        assertTrue(e.chatMedia.allows(ChatMediaKind.Voice))
        assertFalse(e.chatMedia.allows(ChatMediaKind.Gif))
        assertEquals(ChatMedia(voice = false), ChatMedia().without(ChatMediaKind.Voice))

        val event = RealtimeEvents.decode(
            Wire.json.parseToJsonElement(
                """{"t":"entitlement","v":1,"id":"e1","d":{"plan":"plus","store":"bazaar","chatMedia":{"photos":true,"voice":false,"gifs":true}}}""",
            ),
        ) as RealtimeEvent.EntitlementsChanged
        assertEquals(ChatMedia(voice = false), event.entitlements.chatMedia)
    }

    @Test
    fun aStorePlansChatSwitchesAreOpenUnlessTurnedOff() {
        fun plan(features: String) = Wire.json.decodeFromString(StorePlan.serializer(), """{"key":"plus","features":$features}""").features
        val older = plan("""{"see_likes":true,"audio_calls":true}""")
        assertTrue(older.chatPhotos && older.chatVoice && older.chatGifs)
        val off = plan("""{"chat_photos":false,"chat_voice":true,"chat_gifs":false}""")
        assertFalse(off.chatPhotos)
        assertTrue(off.chatVoice)
        assertFalse(off.chatGifs)
        // Written back under the server's keys.
        val back = Wire.json.encodeToJsonElement(PlanFlags.serializer(), off).toString()
        assertTrue(back, back.contains("\"chat_photos\":false") && back.contains("\"chat_gifs\":false"))
    }

    @Test
    fun theRefusalNamesTheKind() {
        val body = """{"type":"about:blank","title":"Not in your plan","status":403,"code":"chat_media_not_allowed","kind":"voice","reason":"plan"}"""
        val problem = Problem.parse(403, body)
        assertEquals(ProblemCodes.CHAT_MEDIA_NOT_ALLOWED, problem.code)
        assertEquals("voice", problem.mediaKind)
        assertEquals("plan", problem.reason)
        assertEquals(ChatMediaKind.Voice, ChatMediaKind.of(problem.mediaKind))
        assertEquals(ChatMediaKind.Photo, ChatMediaKind.of("photo"))
        assertEquals(ChatMediaKind.Gif, ChatMediaKind.of("gif"))
        assertNull(ChatMediaKind.of("file"))
        assertEquals(ChatMediaKind.Photo, ChatMediaKind.of(MessageKind.Image))
        assertNull("a text is never limited", ChatMediaKind.of(MessageKind.Text))
    }

    @Test
    fun eachLockedButtonsEntryAsksForAPlanThatGivesIt() {
        assertEquals(PlanNeed.CHAT_PHOTOS, PaywallEntry.CHAT_PHOTOS.need)
        assertEquals(PlanNeed.CHAT_VOICE, PaywallEntry.CHAT_VOICE.need)
        assertEquals(PlanNeed.CHAT_GIFS, PaywallEntry.CHAT_GIFS.need)
        val all = PlanGroup("plus", emptyList())
        val noPhotos = PlanGroup("lite", emptyList(), features = PlanFlags(chatPhotos = false))
        assertTrue(PlanNeed.CHAT_PHOTOS.givenBy(all))
        assertFalse(PlanNeed.CHAT_PHOTOS.givenBy(noPhotos))
        assertTrue(PlanNeed.CHAT_VOICE.givenBy(noPhotos))
        assertFalse(PlanNeed.CHAT_VOICE.givenBy(PlanGroup("x", emptyList(), features = PlanFlags(chatVoice = false))))
        assertFalse(PlanNeed.CHAT_GIFS.givenBy(PlanGroup("x", emptyList(), features = PlanFlags(chatGifs = false))))
    }
}
