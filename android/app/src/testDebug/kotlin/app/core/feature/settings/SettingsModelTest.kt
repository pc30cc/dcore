package app.core.feature.settings

import androidx.lifecycle.viewModelScope
import app.core.R
import app.core.billing.RestoreOutcome
import app.core.common.Diag
import app.core.common.FakeClock
import app.core.feature.auth.AuthGate
import app.core.feature.auth.Root
import app.core.feature.onboarding.StepError
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.RestoreNotice
import app.core.model.ConsentKind
import app.core.model.ConsentRecord
import app.core.model.NotificationPrefs
import app.core.model.NotificationPrefsPatch
import app.core.model.ProblemCodes
import app.core.model.SettingsPatch
import app.core.model.City
import app.core.i18n.AppLanguage
import app.core.model.Me
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.net.SampleApi
import app.core.net.ServerApi
import app.core.store.BillingUnavailableReason
import app.core.store.ExternalSignIn
import app.core.store.SmsCodeReceiver
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Settings' switches go to the server and back; incognito needs the plan; the export and signing out everywhere. */
@OptIn(ExperimentalCoroutinesApi::class)
class SettingsModelTest {

    private val clock = FakeClock()
    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    @Test
    fun eachNotificationKindIsSavedOnItsOwn() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        runCurrent()
        model.setNotifications(NotificationPrefsPatch(likes = false))
        model.setNotifications(NotificationPrefsPatch(previews = true))
        runCurrent()
        val prefs = model.state.value.notifications!!
        assertTrue(prefs.matches)
        assertFalse(prefs.likes)
        assertTrue(prefs.messages)
        assertTrue(prefs.previews)
        val saved = api.me().value.notifications!!
        assertFalse(saved.likes)
        assertTrue(saved.matches)
        assertTrue(saved.previews)
        model.viewModelScope.cancel()
    }

    @Test
    fun snoozeFromSettingsPausesTheDeckAndTellsIt() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        var deckTold = 0
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE, onSnoozeChanged = { deckTold++ })
        runCurrent()
        model.setPrivacy(SettingsPatch(snoozed = true))
        assertTrue("shown at once", model.state.value.settings!!.snoozed)
        runCurrent()
        assertTrue(api.me().value.profile!!.settings.snoozed)
        assertEquals(1, deckTold)
        try {
            api.deck()
            fail("the deck is paused")
        } catch (e: ApiError.Http) {
            assertEquals(ProblemCodes.SNOOZED, e.code)
        }
        // Another privacy switch does not touch the deck.
        model.setPrivacy(SettingsPatch(hideAge = true))
        runCurrent()
        assertEquals(1, deckTold)
        model.viewModelScope.cancel()
    }

    @Test
    fun incognitoWithoutThePlanOpensThePlansAndGoesBack() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        runCurrent()
        model.setPrivacy(SettingsPatch(incognito = true))
        runCurrent()
        assertEquals(SettingsEvent.NeedsPlan(PaywallEntry.INCOGNITO), model.events.first())
        assertFalse(model.state.value.settings!!.incognito)
        // A switch the plan does not gate is saved.
        model.setPrivacy(SettingsPatch(hideAge = true))
        runCurrent()
        assertTrue(model.state.value.settings!!.hideAge)
        assertTrue(api.me().value.profile!!.settings.hideAge)
        model.viewModelScope.cancel()
    }

    @Test
    fun thePlaceIsTheAccountsAndAHandPickedCityChangesOnceAWeek() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        var changed = 0
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE, onPlaceChanged = { changed++ })
        runCurrent()
        assertEquals(TEHRAN, model.place.state.value.location?.city?.id)

        model.place.setHome(City(ISFAHAN, "Isfahan"))
        runCurrent()
        assertEquals(SettingsEvent.PlaceSaved, model.events.first())
        assertEquals(ISFAHAN, model.place.state.value.location?.city?.id)
        assertEquals(ISFAHAN, api.me().value.location?.city?.id)
        assertEquals(1, changed)

        // A minute on, the week has not passed: the home stays and the notice says why.
        clock.millis += 61_000L
        model.place.setHome(City(TEHRAN, "Tehran"))
        runCurrent()
        assertEquals(SettingsEvent.Notice(R.string.settings_location_weekly), model.events.first())
        assertEquals(ISFAHAN, model.place.state.value.location?.city?.id)
        assertEquals(1, changed)
        model.viewModelScope.cancel()
    }

    @Test
    fun aTripWithoutThePlanOpensThePlansForTravel() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        runCurrent()
        model.place.startTravel(City(ISTANBUL, "Istanbul"), 7)
        runCurrent()
        assertEquals(SettingsEvent.NeedsPlan(PaywallEntry.TRAVEL), model.events.first())
        assertEquals(null, model.place.state.value.location?.travel)
        model.viewModelScope.cancel()
    }

    @Test
    fun theExportIsAskedForThenOpenedOnceReady() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        runCurrent()
        model.export()
        runCurrent()
        assertEquals(SettingsEvent.Notice(R.string.settings_export_started), model.events.first())
        // Built a while later: the next ask opens its link.
        clock.millis += 10 * 60_000L
        advanceTimeBy(10 * 60_000L)
        model.export()
        runCurrent()
        val opened = model.events.first()
        assertTrue("$opened", opened is SettingsEvent.Open)
        model.viewModelScope.cancel()
    }

    @Test
    fun signingOutEverywhereEndsTheSession() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        gate.start()
        runCurrent()
        assertEquals(Root.Main, gate.root.value)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        model.signOut(everywhere = true)
        runCurrent()
        assertEquals(Root.SignIn, gate.root.value)
        assertFalse(api.hasSession())
        model.viewModelScope.cancel()
    }

    @Test
    fun signingOutEverywhereThatTheServerCannotTakeKeepsThisPhoneSignedInAndSaysSo() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        var down = true
        val api = object : ServerApi by sample {
            override suspend fun logout(allSessions: Boolean) {
                if (down) throw ApiError.Network(java.io.IOException("down")) else sample.logout(allSessions)
            }
        }
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        gate.start()
        runCurrent()
        assertEquals(Root.Main, gate.root.value)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        model.signOut(everywhere = true)
        runCurrent()
        // The other devices are still signed in: nothing here pretends otherwise.
        assertEquals(Root.Main, gate.root.value)
        assertTrue(api.hasSession())
        assertEquals(SettingsEvent.Notice(R.string.error_offline), model.events.first())
        // Online again: the same tap ends every session.
        down = false
        model.signOut(everywhere = true)
        runCurrent()
        assertEquals(Root.SignIn, gate.root.value)
        assertFalse(api.hasSession())
        model.viewModelScope.cancel()
    }

    @Test
    fun signingOutHereOfflineStillForgetsTheSessionOnThePhone() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        val api = object : ServerApi by sample {
            override suspend fun logout(allSessions: Boolean) = throw ApiError.Network(java.io.IOException("down"))
        }
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        gate.start()
        runCurrent()
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        model.signOut(everywhere = false)
        runCurrent()
        assertEquals(Root.SignIn, gate.root.value)
        assertFalse(api.hasSession())
        model.viewModelScope.cancel()
    }

    @Test
    fun theSwitchesWaitForTheAccountAndAFailedReadIsTriedAgain() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        var down = true
        val api = object : ServerApi by sample {
            override suspend fun me(): Fetched<Me> = if (down) throw ApiError.Network(java.io.IOException("down")) else sample.me()
        }
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        runCurrent()
        // Nothing read: the sheets draw the switches, but they cannot be moved.
        assertFalse(model.state.value.loaded)
        down = false
        // Opening a sheet with switches reads again.
        model.ensureLoaded()
        runCurrent()
        assertTrue(model.state.value.loaded)
        assertEquals(sample.me().value.notifications, model.state.value.notifications)
        model.viewModelScope.cancel()
    }

    @Test
    fun whatThisPhoneKnowsStandsUntilTheServerAnswers() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        val known = sample.me().value
        var down = true
        val api = object : ServerApi by sample {
            override suspend fun cachedMe(): Me? = known
            override suspend fun me(): Fetched<Me> = if (down) throw ApiError.Network(java.io.IOException("down")) else sample.me()
        }
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        runCurrent()
        val offline = model.state.value
        assertEquals(known, offline.me)
        assertEquals(known.notifications, offline.notifications)
        assertEquals(known.profile?.settings, offline.settings)
        // Someone is there to see, so nothing is wrong with the card; the switches still wait for the account itself.
        assertNull(offline.unread)
        assertFalse(offline.loaded)
        down = false
        model.load()
        runCurrent()
        assertTrue(model.state.value.loaded)
        model.viewModelScope.cancel()
    }

    @Test
    fun aReadAnOpenSheetWaitsForSaysWhyItFailedAndOnlyThatOne() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        val api = object : ServerApi by sample {
            override suspend fun cachedMe(): Me? = null
            override suspend fun me(): Fetched<Me> = throw ApiError.Network(java.io.IOException("down"))
        }
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        val said = mutableListOf<SettingsEvent>()
        backgroundScope.launch { model.events.collect { said += it } }
        runCurrent()
        // The page's own read: the person's card says it, nothing else does.
        assertEquals(StepError.Offline, model.state.value.unread)
        assertEquals(emptyList<SettingsEvent>(), said)
        // A sheet with switches opens over it: they stand still, and this is why.
        model.ensureLoaded()
        runCurrent()
        assertEquals(listOf<SettingsEvent>(SettingsEvent.Notice(R.string.error_offline)), said)
        model.load()
        runCurrent()
        assertEquals(1, said.size)
        model.viewModelScope.cancel()
    }

    @Test
    fun theAccountRowNamesWhatThisPhoneSignedInWith() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE, signedInAs = { "+989123456789" })
        runCurrent()
        assertEquals("+989123456789", model.state.value.signedInAs)
        // As its holder writes it at home, in the screen's digits, kept left to right.
        assertEquals("\u2066۰۹۱۲ ۳۴۵ ۶۷۸۹\u2069", signInLabel("+989123456789", AppLanguage.FA))
        assertEquals("\u20660912 345 6789\u2069", signInLabel("+989123456789", AppLanguage.EN))
        assertEquals("\u2066sam@example.com\u2069", signInLabel("sam@example.com", AppLanguage.FA))
        model.viewModelScope.cancel()
    }

    // MARK: - Offers (the marketing consent)

    /** The sample server, with every consent write it was sent ([kind]:[accepted]) and what the next one does. */
    private class ConsentWrites(val sample: SampleApi) : ServerApi by sample {
        val sent = mutableListOf<String>()
        var failure: Throwable? = null
        var answer: ((List<ConsentRecord>) -> List<ConsentRecord>)? = null

        override suspend fun setConsent(kind: ConsentKind, version: Int, accepted: Boolean): List<ConsentRecord> {
            sent += "${kind.wire}:$version:$accepted"
            failure?.let { failure = null; throw it }
            val saved = sample.setConsent(kind, version, accepted)
            return answer?.invoke(saved) ?: saved
        }
    }

    @Test
    fun offersIsOffUntilTurnedOnAndRecordsTheMarketingConsent() = runTest(dispatcher) {
        val api = ConsentWrites(SampleApi(clock = clock))
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        runCurrent()
        assertFalse(model.state.value.notifications!!.offers)
        model.setOffers(true)
        // The switch moves at once.
        assertTrue(model.state.value.notifications!!.offers)
        runCurrent()
        assertEquals(listOf("marketing_push:1:true"), api.sent)
        assertEquals(1, api.sample.marketingConsent)
        assertTrue(model.state.value.notifications!!.offers)
        // The server keeps the offers notifications in step: no notifications PATCH is sent for it.
        assertTrue(api.sample.me().value.notifications!!.offers)
        assertFalse(api.sample.requestLog.contains("me.notifications"))
        // Off withdraws it.
        model.setOffers(false)
        runCurrent()
        assertEquals(listOf("marketing_push:1:true", "marketing_push:1:false"), api.sent)
        assertEquals(null, api.sample.marketingConsent)
        assertFalse(model.state.value.notifications!!.offers)
        assertFalse(api.sample.me().value.notifications!!.offers)
        model.viewModelScope.cancel()
    }

    @Test
    fun offersThatTheServerCouldNotTakeGoBackAndSaySo() = runTest(dispatcher) {
        val api = ConsentWrites(SampleApi(clock = clock))
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        runCurrent()
        api.failure = ApiError.Network(java.io.IOException("down"))
        model.setOffers(true)
        runCurrent()
        assertFalse(model.state.value.notifications!!.offers)
        assertEquals(SettingsEvent.Notice(R.string.error_offline), model.events.first())
        assertEquals(null, api.sample.marketingConsent)
        model.viewModelScope.cancel()
    }

    @Test
    fun offersShowsWhatTheServerRecorded() = runTest(dispatcher) {
        val api = ConsentWrites(SampleApi(clock = clock))
        // A server that answers with the consent withdrawn: the switch shows that, not the tap.
        api.answer = { saved -> saved.map { if (it.kind == ConsentKind.MarketingPush) it.copy(withdrawnAt = clock.now()) else it } }
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        runCurrent()
        model.setOffers(true)
        runCurrent()
        assertFalse(model.state.value.notifications!!.offers)
        model.viewModelScope.cancel()
    }

    /** The sample server with a slow consent write: it is still out when Settings closes. */
    private class SlowConsent(val sample: SampleApi) : ServerApi by sample {
        val sent = mutableListOf<Boolean>()

        override suspend fun setConsent(kind: ConsentKind, version: Int, accepted: Boolean): List<ConsentRecord> {
            sent += accepted
            delay(1_500)
            return sample.setConsent(kind, version, accepted)
        }
    }

    @Test
    fun turningOffersOffReachesTheServerAfterSettingsCloses() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        sample.setConsent(ConsentKind.MarketingPush, MARKETING_CONSENT_VERSION, accepted = true)
        val api = SlowConsent(sample)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        // As in the app: the writes run in a scope that outlives the screen.
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE, offers = OffersConsent(api, backgroundScope))
        runCurrent()
        assertTrue(model.state.value.notifications!!.offers)
        model.setOffers(false)
        runCurrent()
        assertEquals(listOf(false), api.sent)
        // Settings closes (Back, or a notification tap) while the write is out: its model is cleared.
        model.viewModelScope.cancel()
        advanceTimeBy(2_000)
        runCurrent()
        assertEquals(null, sample.marketingConsent)
        assertFalse(sample.me().value.notifications!!.offers)
        assertTrue(sample.consents().single { it.kind == ConsentKind.MarketingPush }.withdrawnAt != null)
    }

    /** The sample server whose notifications PATCH answers late, with what it had when it ran, or fails. */
    private class LateGroups(val sample: SampleApi, val fails: Boolean) : ServerApi by sample {
        override suspend fun updateNotifications(patch: NotificationPrefsPatch): NotificationPrefs {
            val saved = if (fails) null else sample.updateNotifications(patch)
            delay(1_000)
            return saved ?: throw ApiError.Network(java.io.IOException("down"))
        }
    }

    @Test
    fun aGroupsWriteNeverMovesTheOffersSwitch() = runTest(dispatcher) {
        for (fails in listOf(true, false)) {
            val api = LateGroups(SampleApi(clock = clock), fails)
            val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
            val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
            runCurrent()
            model.setNotifications(NotificationPrefsPatch(matches = false, likes = false))
            runCurrent()
            // Offers goes on while the groups write is out, and the consent is recorded.
            model.setOffers(true)
            runCurrent()
            assertTrue(model.state.value.notifications!!.offers)
            assertEquals(1, api.sample.marketingConsent)
            advanceTimeBy(1_500)
            runCurrent()
            val prefs = model.state.value.notifications!!
            assertTrue("offers after a groups write that ${if (fails) "failed" else "answered late"}", prefs.offers)
            // The groups write's own switch: back on a failure, as saved otherwise.
            assertEquals(fails, prefs.matches)
            assertEquals(fails, prefs.likes)
            assertTrue(prefs.messages)
            model.viewModelScope.cancel()
        }
    }

    @Test
    fun quickTapsSendTheLastOneOnly() = runTest(dispatcher) {
        val api = ConsentWrites(SampleApi(clock = clock))
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val model = SettingsModel(api, gate, clock, restore = NO_RESTORE)
        runCurrent()
        model.setOffers(true)
        model.setOffers(false)
        model.setOffers(true)
        runCurrent()
        assertEquals(listOf("marketing_push:1:true"), api.sent)
        assertTrue(model.state.value.notifications!!.offers)
        model.viewModelScope.cancel()
    }

    @Test
    fun restorePurchasesRunsThePaywallsRestoreOnceAndKeepsItsAnswer() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        var asked = 0
        val answer = CompletableDeferred<RestoreOutcome>()
        val model = SettingsModel(api, gate, clock, restore = {
            asked++
            answer.await()
        })
        runCurrent()
        assertFalse(model.state.value.restoring)
        assertNull(model.state.value.restoreNotice)
        model.restorePurchases()
        runCurrent()
        assertTrue(model.state.value.restoring)
        // A second tap while the first is on its way asks nothing more.
        model.restorePurchases()
        runCurrent()
        assertEquals(1, asked)
        answer.complete(RestoreOutcome.Done(granted = setOf("plus_monthly"), foreign = 0, invalid = 0, later = 0, added = setOf("plus_monthly"), addedKnown = true))
        runCurrent()
        assertFalse(model.state.value.restoring)
        assertEquals(RestoreNotice.RESTORED, model.state.value.restoreNotice)
        model.viewModelScope.cancel()
    }

    @Test
    fun restorePurchasesSaysWhatThePaywallSays() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, backgroundScope, Diag.Silent)
        val answers = ArrayDeque<() -> RestoreOutcome>(
            listOf(
                { RestoreOutcome.NothingToRestore },
                { RestoreOutcome.Offline },
                { RestoreOutcome.StoreUnavailable(BillingUnavailableReason.STORE_NOT_INSTALLED) },
                { throw IllegalStateException("broken") },
            ),
        )
        val model = SettingsModel(api, gate, clock, restore = { answers.removeFirst()() })
        runCurrent()
        for (expected in listOf(RestoreNotice.NOTHING, RestoreNotice.OFFLINE, RestoreNotice.STORE_UNAVAILABLE, RestoreNotice.FAILED)) {
            model.restorePurchases()
            runCurrent()
            assertFalse(model.state.value.restoring)
            assertEquals(expected, model.state.value.restoreNotice)
        }
        model.viewModelScope.cancel()
    }

    private companion object {
        /** Settings without a restore to run: a store that holds nothing. */
        val NO_RESTORE: suspend () -> RestoreOutcome = { RestoreOutcome.NothingToRestore }

        // Sample cities (SampleData).
        const val TEHRAN = 112931
        const val ISFAHAN = 418863
        const val ISTANBUL = 745044
    }
}
