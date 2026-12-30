package app.core.feature.verify

import androidx.activity.ComponentActivity
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.profile.EditProfileModel
import app.core.feature.profile.EditorBody
import app.core.feature.profile.OwnPhotos
import app.core.feature.profile.mainPhoto
import app.core.media.LocalPhotoCache
import app.core.media.LocalRemoteImages
import app.core.media.PhotoUploader
import app.core.model.Verification
import app.core.model.VerificationStatus
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The editor's photos of somebody with the badge: every way to another main photo asks first, and the rest just happens. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-xhdpi")
class FaceGuardInEditorTest {

    @get:Rule(order = 0) val compose = createAndroidComposeRule<ComponentActivity>()

    @get:Rule(order = 1) val folder = TemporaryFolder()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var model: EditProfileModel

    @After
    fun close() {
        model.viewModelScope.cancel()
        scope.cancel()
    }

    private fun open() {
        val config = SampleData.config("bazaar", "fa", 1)
        val api = SampleApi(clock = Clock.System)
        val photos = OwnPhotos(api, PhotoUploader(api, api, Clock.System, Diag.Silent), LocalPhotoCache(folder.newFolder()), scope, Diag.Silent)
        model = EditProfileModel(api, photos, Clock.System) { config }
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    val ui by model.state.collectAsState()
                    Column(Modifier.fillMaxSize()) {
                        ui.profile?.let { EditorBody(model, it, config.catalog, playVideo = false, face = FaceCheckUi(said = Verification(VerificationStatus.Verified), photo = it.mainPhoto, mainPhoto = MainPhoto.Approved)) {} }
                    }
                }
            }
        }
        compose.waitUntil(10_000) { tiles().size > 2 }
    }

    private fun str(@StringRes id: Int) = compose.activity.getString(id)

    private fun SemanticsNode.ways() = config.getOrNull(SemanticsActions.CustomActions).orEmpty()

    /** The photos in their order, as TalkBack finds them. */
    private fun tiles(): List<SemanticsNode> =
        compose.onAllNodes(SemanticsMatcher("a photo") { node -> node.ways().any { it.label == str(R.string.ui_remove_photo) } }).fetchSemanticsNodes()

    private fun photos(): List<String> = model.photos.state.value.tiles.map { it.key }

    private fun act(photo: Int, @StringRes way: Int) {
        compose.runOnUiThread { tiles()[photo].ways().single { it.label == str(way) }.action() }
        compose.waitForIdle()
    }

    private fun asked() = compose.onAllNodes(hasText(str(R.string.verify_photo_line))).fetchSemanticsNodes().isNotEmpty()

    @Test
    fun everyWayToAnotherMainPhotoAsksFirst() {
        open()
        val before = photos()
        for ((photo, way) in listOf(0 to R.string.ui_remove_photo, 0 to R.string.photo_move_later, 1 to R.string.photo_move_earlier, 2 to R.string.photo_make_main)) {
            act(photo, way)
            assertTrue("«${str(way)}» of photo ${photo + 1}", asked())
            assertEquals(before, photos())
            compose.onNode(hasText(str(R.string.verify_photo_stay)) and hasClickAction()).performClick()
            compose.waitUntil(5_000) { !asked() }
            assertEquals(before, photos())
        }
        act(2, R.string.photo_make_main)
        compose.onNode(hasText(str(R.string.verify_photo_go)) and hasClickAction()).performClick()
        compose.waitUntil(10_000) { photos() == listOf(before[2], before[0], before[1]) + before.drop(3) }
    }

    @Test
    fun theOtherPhotosAreMovedAndTakenAwayWithoutAQuestion() {
        open()
        val before = photos()
        act(1, R.string.photo_move_later)
        assertFalse(asked())
        compose.waitUntil(10_000) { photos() == listOf(before[0], before[2], before[1]) + before.drop(3) }
        compose.waitUntil(10_000) { !model.photos.state.value.busy }
        act(1, R.string.ui_remove_photo)
        assertFalse(asked())
        compose.waitUntil(10_000) { before[2] !in photos() }
        assertEquals(before[0], photos().first())
    }
}
