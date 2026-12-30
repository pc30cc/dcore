package app.core.feature.profile

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.home.planDateLine
import app.core.model.Entitlements
import app.core.model.PlanKey
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.time.Instant

/** The line under «اشتراک»: when a paid plan renews or ends; nothing for the free plan or an open-ended one. */
@RunWith(AndroidJUnit4::class)
class PlanDateLineTest {

    @get:Rule val compose = createComposeRule()

    @Test
    fun aPaidPlanSaysWhenItRenewsOrEnds() {
        val ends = Instant.parse("2099-03-14T10:00:00Z")
        val out = mutableListOf<String?>()
        compose.setContent {
            out += planDateLine(Entitlements(plan = "gold", planExpiresAt = ends, autoRenew = true))
            out += planDateLine(Entitlements(plan = "gold", planExpiresAt = ends, autoRenew = false))
            out += planDateLine(Entitlements(plan = "gold", planExpiresAt = ends))
            out += planDateLine(Entitlements(plan = "gold"))
            out += planDateLine(Entitlements(plan = PlanKey.FREE, planExpiresAt = ends))
            out += planDateLine(null)
        }
        compose.waitForIdle()
        assertEquals(listOf("Renews 14 March 2099", "Ends 14 March 2099", "Ends 14 March 2099", null, null, null), out)
    }
}
