package app.core.push

import app.core.model.PushData
import app.core.model.PushTypes
import org.junit.Assert.assertEquals
import org.junit.Test

/** The face check's result: one notification on the account channel, which opens the check. */
class VerificationPushTest {

    @Test
    fun itOpensTheCheckInItsOwnPlace() {
        val push = PushData.parse(mapOf("type" to PushTypes.VERIFICATION))
        assertEquals(PushData.VerificationResult, push)
        assertEquals(OpenTarget.FaceCheck, OpenTargets.of(PushData.VerificationResult))
        assertEquals("verification", NotificationTags.of(PushData.VerificationResult))
        assertEquals(PushChannels.ACCOUNT, NotificationTags.channel(PushData.VerificationResult))
        assertEquals(PushData.VerificationResult, PushData.parse(OpenTargets.extras(PushData.VerificationResult)))
    }
}
