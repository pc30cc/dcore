package app.core.crash

import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.BuildConfig
import app.core.model.CrashKind
import app.core.model.CrashReport
import app.core.model.Wire
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowActivityManager.ApplicationExitInfoBuilder
import java.time.Instant

/** What a report says of the phone, and the endings Android remembers because the app could not write them down. */
@RunWith(AndroidJUnit4::class)
class CrashFactsTest {

    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val manager = context.getSystemService(ActivityManager::class.java)
    private val facts = CrashFacts(context)
    private val written = "somebody@example.org 0912 345 6789"

    private fun ended(
        at: Long,
        reason: Int,
        note: CrashFacts.Note? = CrashFacts.Note(7, "1.2.3", since = at / 1_000 - 42, screen = "Conversation"),
        importance: Int = RunningAppProcessInfo.IMPORTANCE_FOREGROUND,
        trace: String? = null,
    ) = shadowOf(manager).addApplicationExitInfo(
        ApplicationExitInfoBuilder.newBuilder()
            .setProcessName(context.packageName).setPid(4_000).setReason(reason).setTimestamp(at).setImportance(importance)
            // Android's own words about it may name anything.
            .setDescription(written)
            .setProcessStateSummary(note?.bytes())
            .setTraceInputStream(trace?.byteInputStream())
            .build(),
    )

    @Test
    fun aReportSaysThePhonesKindAndNothingOfItsOwn() {
        facts.screen = "Conversation"
        val report = facts.report(CrashKind.Crash, "java.lang.IllegalStateException")
        assertEquals(BuildConfig.VERSION_CODE, report.build)
        assertEquals(Build.VERSION.RELEASE, report.osVersion)
        assertEquals("Conversation", report.screen)
        assertTrue(report.openSeconds!! in 0..60)
        // Its fields, by name: a new one is a decision, not an accident.
        val fields = Wire.json.encodeToJsonElement(CrashReport.serializer(), report).let { it as kotlinx.serialization.json.JsonObject }.keys
        val known = setOf("kind", "build", "buildName", "store", "osVersion", "maker", "model", "freeMemoryMb", "lowMemory", "openSeconds", "screen", "at", "stack")
        assertTrue("${fields - known}", known.containsAll(fields))
    }

    @Test
    fun anAppThatStoppedAnsweringIsReportedAfterwards() {
        val trace = "\"main\" prio=5 tid=1 Blocked\n  | group=\"main\"\n  at a.b.c(SourceFile:12)\n  - waiting to lock <0x1> (a java.lang.Object)\n\n\"$written\" tid=2\n  at a.b.d(SourceFile:1)\n"
        ended(at = 1_767_000_000_000, reason = ApplicationExitInfo.REASON_ANR, trace = trace)
        val ending = facts.endingsAfter(0).single()
        assertEquals(1_767_000_000_000, ending.at)
        with(ending.report) {
            assertEquals(CrashKind.Anr, kind)
            assertEquals("the build that stopped, not this one", 7, build)
            assertEquals("1.2.3", buildName)
            assertEquals(42L, openSeconds)
            assertEquals("Conversation", screen)
            assertEquals(Instant.ofEpochMilli(1_767_000_000_000), at)
            assertEquals("\tat a.b.c(SourceFile:12)", stack)
            assertFalse(written in Wire.json.encodeToString(CrashReport.serializer(), this))
        }
    }

    @Test
    fun eachEndingIsReportedOnce() {
        ended(at = 1_767_000_000_000, reason = ApplicationExitInfo.REASON_ANR)
        ended(at = 1_767_000_100_000, reason = ApplicationExitInfo.REASON_CRASH_NATIVE)
        assertEquals(listOf(CrashKind.Anr, CrashKind.Native), facts.endingsAfter(0).map { it.report.kind })
        assertEquals(listOf(CrashKind.Native), facts.endingsAfter(1_767_000_000_000).map { it.report.kind })
        assertTrue(facts.endingsAfter(1_767_000_100_000).isEmpty())
    }

    @Test
    fun memoryIsAFaultOnlyWhereSomebodySawTheAppGo() {
        ended(at = 1_767_000_000_000, reason = ApplicationExitInfo.REASON_LOW_MEMORY, importance = RunningAppProcessInfo.IMPORTANCE_CACHED)
        assertTrue(facts.endingsAfter(0).isEmpty())
        ended(at = 1_767_000_100_000, reason = ApplicationExitInfo.REASON_LOW_MEMORY)
        assertEquals(CrashKind.Memory, facts.endingsAfter(0).single().report.kind)
    }

    @Test
    fun anOrdinaryEndIsNoneAndNeitherIsWhatWasWrittenDownAlready() {
        for (reason in listOf(ApplicationExitInfo.REASON_USER_REQUESTED, ApplicationExitInfo.REASON_EXIT_SELF, ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_SIGNALED)) {
            ended(at = 1_767_000_000_000 + reason, reason = reason)
        }
        assertTrue(facts.endingsAfter(0).isEmpty())
    }

    @Test
    fun anEndingFromBeforeThisBuildWithoutItsNoteIsNobodys() {
        ended(at = 1_000, reason = ApplicationExitInfo.REASON_ANR, note = null)
        @Suppress("DEPRECATION")
        shadowOf(context.packageManager).getInternalMutablePackageInfo(context.packageName).lastUpdateTime = 2_000
        assertTrue(facts.endingsAfter(0).isEmpty())
        ended(at = 3_000, reason = ApplicationExitInfo.REASON_ANR, note = null)
        with(facts.endingsAfter(0).single().report) {
            assertEquals(BuildConfig.VERSION_CODE, build)
            assertNull(openSeconds)
            assertNull(screen)
            assertEquals("", stack)
        }
    }

    @Test
    fun theNoteForTheNextStartIsShortAndComesBackWhole() {
        val note = CrashFacts.Note(2_099_999_999, "12.34.567-long-name-of-a-build", 1_767_000_000, "ConversationWithAVeryLongNameIndeed")
        assertTrue("${note.bytes().size}", note.bytes().size <= 128)
        assertEquals(note, CrashFacts.Note.of(note.bytes()))
        assertEquals(note.copy(screen = null), CrashFacts.Note.of(note.copy(screen = null).bytes()))
        assertNull(CrashFacts.Note.of(null))
        assertNull(CrashFacts.Note.of("another library's words".toByteArray()))
    }

    @Test
    @Config(sdk = [29])
    fun beforeAndroid11NothingIsAskedOfThePhone() {
        facts.leaveForNextStart()
        assertTrue(facts.endingsAfter(0).isEmpty())
    }
}
