package app.core.feature.chat

import android.graphics.Bitmap
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.minutesAgo
import app.core.feature.chat.ChatTestData.row
import app.core.media.LocalRemoteImages
import app.core.realtime.RealtimeHealth
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.lang.reflect.Proxy
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor

/**
 * The sides of a thread in screen terms: the account's own bubbles against
 * the right edge with the tail at the bottom-right, the other side's against
 * the left edge with the tail at the bottom-left, the typing bubble on the
 * left; in a run only the newest bubble has the tail. The same in a
 * right-to-left (fa) and a left-to-right (en) layout.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class BubbleSidesTest {

    @get:Rule val compose = createComposeRule()

    /** Actions that do nothing: nothing is tapped here. */
    private val actions = Proxy.newProxyInstance(ChatActions::class.java.classLoader, arrayOf(ChatActions::class.java)) { proxy, method, args ->
        when {
            method.name == "hashCode" && method.parameterCount == 0 -> System.identityHashCode(proxy)
            method.name == "equals" && method.parameterCount == 1 -> proxy === args?.get(0)
            method.name == "toString" && method.parameterCount == 0 -> "idle ChatActions"
            method.returnType == Boolean::class.javaPrimitiveType -> false
            else -> null
        }
    } as ChatActions

    /** Two runs: two of the account's own, newest first, over two of the peer's. */
    private val rows = listOf(
        row(104, mine = true, body = "Mine newer", at = minutesAgo(1)),
        row(103, mine = true, body = "Mine older", at = minutesAgo(2)),
        row(102, mine = false, body = "Theirs newer", at = minutesAgo(3)),
        row(101, mine = false, body = "Theirs older", at = minutesAgo(4)),
    )

    @Test
    @Config(qualifiers = "+fa")
    fun rightToLeftOwnBubblesAreOnTheRightTheirsOnTheLeftWithTheTailAtTheBottomOfTheNewest() = sides(LayoutDirection.Rtl)

    @Test
    @Config(qualifiers = "+en")
    fun leftToRightOwnBubblesAreOnTheRightTheirsOnTheLeftWithTheTailAtTheBottomOfTheNewest() = sides(LayoutDirection.Ltr)

    private fun sides(direction: LayoutDirection) {
        val c = conversation(peerReadId = "104", peerDeliveredId = "104")
        val state = ChatUiState(
            me = ME,
            conversation = c,
            items = buildTranscript(rows, emptyList(), c, readReceipts = true, atTop = true, me = ME, zone = ChatTestData.zone),
            loading = false,
            moreOlder = false,
            connection = RealtimeHealth.CONNECTED,
            typing = true,
        )
        var drawn: LayoutDirection? = null
        compose.setContent {
            CompositionLocalProvider(LocalLayoutDirection provides direction) {
                AppTheme(template = Templates.White) {
                    drawn = LocalLayoutDirection.current
                    CompositionLocalProvider(LocalRemoteImages provides false) {
                        ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                    }
                }
            }
        }
        compose.waitForIdle()
        assertEquals(direction, drawn)

        val root = compose.onRoot().fetchSemanticsNode().boundsInRoot
        val gutter = with(compose.density) { Space.gutter.toPx() }
        for (body in listOf("Mine newer", "Mine older")) {
            val b = bubble(body)
            assertEquals("$body: against the right edge of the list", root.right - gutter, b.right, 1f)
            assertTrue("$body: in the right half ($b)", b.center.x > root.center.x)
        }
        for (body in listOf("Theirs newer", "Theirs older")) {
            val b = bubble(body)
            assertEquals("$body: against the left edge of the list", root.left + gutter, b.left, 1f)
            assertTrue("$body: in the left half ($b)", b.center.x < root.center.x)
        }
        val typing = compose.onNode(hasContentDescription("Negar", substring = true) and SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion))
            .fetchSemanticsNode().boundsInRoot
        assertTrue("the typing bubble is the other side's: on the left ($typing)", typing.right < root.center.x)

        val picture = compose.onRoot().captureToImage().asAndroidBitmap()
        assertEquals("the newest of the own run", setOf(Corner.BottomRight), tails(picture, bubble("Mine newer")))
        assertEquals("the older one of the run is round", emptySet<Corner>(), tails(picture, bubble("Mine older")))
        assertEquals("the newest of the peer's run", setOf(Corner.BottomLeft), tails(picture, bubble("Theirs newer")))
        assertEquals("the older one of the run is round", emptySet<Corner>(), tails(picture, bubble("Theirs older")))
    }

    /** A bubble's bounds, by the words in what TalkBack reads for it. */
    private fun bubble(body: String): Rect = compose.onNode(hasContentDescription(body, substring = true)).fetchSemanticsNode().boundsInRoot

    private enum class Corner { TopLeft, TopRight, BottomRight, BottomLeft }

    /**
     * The corners of [bounds] drawn in the bubble's own fill: a point 3 dp in
     * from each corner is inside a 6 dp tail and outside a 20 dp round corner
     * (where the page shows), and is compared with the fill on the same side
     * at the bubble's middle.
     */
    private fun tails(picture: Bitmap, bounds: Rect): Set<Corner> {
        val inset = with(compose.density) { 3.dp.toPx() }.toInt()
        val left = ceil(bounds.left).toInt() + inset
        val right = floor(bounds.right).toInt() - 1 - inset
        val top = ceil(bounds.top).toInt() + inset
        val bottom = floor(bounds.bottom).toInt() - 1 - inset
        val middle = bounds.center.y.toInt()
        fun filled(x: Int, y: Int): Boolean = distance(picture.getPixel(x, y), picture.getPixel(x, middle)) < SAME
        return buildSet {
            if (filled(left, top)) add(Corner.TopLeft)
            if (filled(right, top)) add(Corner.TopRight)
            if (filled(right, bottom)) add(Corner.BottomRight)
            if (filled(left, bottom)) add(Corner.BottomLeft)
        }
    }

    private fun distance(a: Int, b: Int): Int =
        abs(android.graphics.Color.red(a) - android.graphics.Color.red(b)) +
            abs(android.graphics.Color.green(a) - android.graphics.Color.green(b)) +
            abs(android.graphics.Color.blue(a) - android.graphics.Color.blue(b))

    private companion object {
        /** Under this summed channel distance two pixels are the same fill (`--bubble-in` and `--bg` are 40 apart in `white`). */
        const val SAME = 16
    }
}
