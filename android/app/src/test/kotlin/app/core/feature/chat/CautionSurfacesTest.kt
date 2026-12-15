package app.core.feature.chat

import app.core.model.IncomingRequest
import app.core.model.LikeItem
import app.core.model.MessageCaution
import app.core.model.MessageRequest
import app.core.model.ProfileCard
import app.core.model.Wire
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The word of care on a message request and a like's comment: read from the wire, put away by key. */
class CautionSurfacesTest {

    private fun request(caution: String?): MessageRequest = Wire.json.decodeFromString(
        MessageRequest.serializer(),
        """{"id":"r1","peer":{"id":"zpeer0000001","name":"Negar"},"body":"usdt?","status":"pending","at":"2026-12-15T10:00:00Z"""" +
            (caution?.let { ""","caution":"$it"""" } ?: "") + "}",
    )

    private fun like(caution: String?): LikeItem = Wire.json.decodeFromString(
        LikeItem.serializer(),
        """{"liker":{"id":"zpeer0000001","name":"Negar"},"kind":"like","comment":"call me"""" +
            (caution?.let { ""","caution":"$it"""" } ?: "") + "}",
    )

    @Test
    fun everyValueIsReadOnARequestALikeAndARealtimeRequest() {
        for (caution in listOf(MessageCaution.Harsh, MessageCaution.Money, MessageCaution.Link, MessageCaution.Contact)) {
            assertEquals(caution, request(caution.wire).caution)
            assertEquals(caution, request(caution.wire).shownCaution(emptySet()))
            assertEquals(caution, like(caution.wire).caution)
            assertEquals(caution, like(caution.wire).shownCaution(emptySet()))
            val incoming = Wire.json.decodeFromString(
                IncomingRequest.serializer(),
                """{"id":"r2","from":{"id":"zpeer0000001","name":"Negar"},"body":"hi","at":"2026-12-15T10:00:00Z","caution":"${caution.wire}"}""",
            )
            assertEquals(caution, incoming.caution)
        }
    }

    @Test
    fun noneOrAValueThisBuildCannotNameDrawsNothing() {
        assertNull(request(null).caution)
        assertNull(request(null).shownCaution(emptySet()))
        assertEquals(MessageCaution.Unknown, request("shouting").caution)
        assertNull(request("shouting").shownCaution(emptySet()))
        assertNull(like(null).shownCaution(emptySet()))
        assertNull(like("shouting").shownCaution(emptySet()))
    }

    @Test
    fun aPutAwayKeyHidesOnlyItsOwnCard() {
        val money = request("money")
        assertEquals("request:r1", CautionKeys.request(money.id))
        assertNull(money.shownCaution(setOf("request:r1")))
        assertEquals(MessageCaution.Money, money.copy(id = "r9").shownCaution(setOf("request:r1")))

        val harsh = like("harsh")
        val key = CautionKeys.like(harsh)!!
        assertNull(harsh.shownCaution(setOf(key)))
        assertEquals(MessageCaution.Harsh, harsh.copy(comment = "another").shownCaution(setOf(key)))
        assertEquals(MessageCaution.Harsh, harsh.copy(liker = ProfileCard(id = "zother000001", name = "Elif")).shownCaution(setOf(key)))
        // A hidden like (no card) or one without words has nothing to put away.
        assertNull(harsh.copy(liker = null).shownCaution(emptySet()))
        assertNull(harsh.copy(comment = null).shownCaution(emptySet()))
    }
}
