package app.core.feature.main

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.Clock
import app.core.model.ConsentKind
import app.core.model.LegalLinks
import app.core.net.SampleApi
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * A text whose version the panel raised after sign-up: asked once over the
 * main screens, accepted at the version the configuration names, and gone;
 * the account's deletion stays within reach.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class TermsUpdateTest {

    @get:Rule val compose = createComposeRule()

    @Test
    fun aRaisedTextIsAskedAndAcceptedAtTheConfiguredVersion() {
        val sample = SampleApi(clock = Clock.System)
        runBlocking { sample.raiseLegalVersion(ConsentKind.Terms) }
        val versions = runBlocking { sample.config("en").value.legal.versions }
        assertEquals(2, versions.terms)
        val model = TermsUpdateModel(sample) { versions }
        try {
            model.check()
            compose.waitUntil(5_000) { model.state.value.due.isNotEmpty() }
            assertEquals(listOf(ConsentKind.Terms), model.state.value.due)
            model.accept()
            compose.waitUntil(5_000) { !model.state.value.saving }
            assertEquals(emptyList<ConsentKind>(), model.state.value.due)
            assertTrue(runBlocking { sample.me().value.consentsDue }.isEmpty())
        } finally {
            model.viewModelScope.cancel()
        }
    }

    @Test
    fun theCardLinksEachUpdatedTextAndOffersDeletion() {
        val calls = mutableListOf<String>()
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                TermsUpdateDialog(
                    state = TermsUpdateState(due = listOf(ConsentKind.Terms, ConsentKind.Guidelines)),
                    legal = LegalLinks(termsUrl = "https://example.com/terms", guidelinesUrl = "https://example.com/rules"),
                    onOpen = { calls += "open:$it" },
                    onAccept = { calls += "accept" },
                    onDeleteAccount = { calls += "delete" },
                )
            }
        }
        compose.onAllNodes(hasText("We’ve updated our terms")).assertCountEquals(1)
        compose.onAllNodes(hasText("Privacy policy")).assertCountEquals(0)
        compose.onNode(hasText("Our rules")).performClick()
        compose.onNode(hasText("Terms of use")).performClick()
        compose.onNode(hasText("I agree")).performClick()
        compose.onNode(hasText("Delete my account instead")).performClick()
        assertEquals(listOf("open:https://example.com/rules", "open:https://example.com/terms", "accept", "delete"), calls)
    }
}
