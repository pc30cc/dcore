package app.core.ui.theme

import android.app.ActivityManager
import android.content.Context
import android.provider.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** How much moves and shines, as the panel has it: it can take motion and blur away, and never gives a phone what it does not have. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [35])
class EffectsTest {

    @get:Rule val compose = createComposeRule()

    private val context = ApplicationProvider.getApplicationContext<Context>()
    private var effects by mutableStateOf(Effects.Full)

    /** Glass, any blur at all, motion cut short: what every screen reads. */
    private data class Drawn(val glass: Boolean, val blur: Boolean, val still: Boolean)

    private var drawn: Drawn? = null

    /** A phone with room for glass. */
    @Before
    fun strongPhone() = memory(gb = 8)

    private fun memory(gb: Long) {
        val info = ActivityManager.MemoryInfo().apply { totalMem = gb * 1_000_000_000L }
        shadowOf(context.getSystemService(ActivityManager::class.java)).setMemoryInfo(info)
    }

    private fun show(template: AppTemplate = Templates.Neon) = compose.setContent {
        AppTheme(template, effects) { drawn = Drawn(LocalGlass.current, LocalBlur.current, LocalReducedMotion.current) }
    }

    private fun under(value: Effects): Drawn? {
        compose.runOnIdle { effects = value }
        compose.waitForIdle()
        return drawn
    }

    @Test
    fun allOfItUntilThePanelWantsLess() {
        show()
        assertEquals(Drawn(glass = true, blur = true, still = false), under(Effects.Full))
        assertEquals("plain glass, and every move stays", Drawn(glass = false, blur = false, still = false), under(Effects.Light))
        assertEquals("and no longer motion either", Drawn(glass = false, blur = false, still = true), under(Effects.Still))
        assertEquals("back again", Drawn(glass = true, blur = true, still = false), under(Effects.Full))
    }

    @Test
    fun aPartInAnotherTemplatesClothesMovesAsTheRest() {
        compose.setContent {
            AppTheme(Templates.White, effects) {
                AppTheme(Templates.Neon) { drawn = Drawn(LocalGlass.current, LocalBlur.current, LocalReducedMotion.current) }
            }
        }
        assertEquals(Drawn(glass = true, blur = true, still = false), under(Effects.Full))
        assertEquals(Drawn(glass = false, blur = false, still = true), under(Effects.Still))
    }

    @Test
    fun aWeakPhoneStaysPlainWhateverThePanelSays() {
        memory(gb = 3)
        show()
        assertEquals(Drawn(glass = false, blur = false, still = false), under(Effects.Full))
    }

    @Test
    fun aPhoneWithItsOwnAnimationsOffStaysStill() {
        Settings.Global.putFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 0f)
        show()
        assertEquals(Drawn(glass = true, blur = true, still = true), under(Effects.Full))
        assertEquals(Drawn(glass = false, blur = false, still = true), under(Effects.Light))
    }
}
