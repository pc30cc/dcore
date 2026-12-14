package app.core.storage

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The account's number for Settings: the one signed in with, then the one a
 * number change kept (which the sign-in shown follows when it was a number,
 * not a Google address); sealed, and forgotten at sign-out.
 */
class PreferencesPhoneTest {

    @Test
    fun aNumberSignInIsTheNumberAndAChangeReplacesBoth() = runTest {
        val store = MemorySecretStore()
        val prefs = Preferences(store)
        prefs.rememberSignIn("+989121234567")
        assertEquals("+989121234567", prefs.phone())
        prefs.rememberPhone("+989127654321")
        assertEquals("+989127654321", prefs.phone())
        assertEquals("+989127654321", prefs.signedInAs())
        // As the next launch reads them.
        val again = Preferences(store)
        assertEquals("+989127654321", again.phone())
        assertEquals("+989127654321", again.signedInAs())
        // Sealed, never in the plain store.
        assertEquals("+989127654321", store.storedSecrets["session.phone"])
        assertNull(store.read("session.phone"))
    }

    @Test
    fun aGoogleSignInKeepsItsAddressAndAnAddedNumberIsKeptBeside() = runTest {
        val store = MemorySecretStore()
        val prefs = Preferences(store)
        prefs.rememberSignIn("+989121234567")
        prefs.rememberSignIn("someone@example.com")
        assertNull("another sign-in forgets the last account's number", prefs.phone())
        prefs.rememberPhone("+905321234567")
        assertEquals("+905321234567", prefs.phone())
        assertEquals("someone@example.com", prefs.signedInAs())
        prefs.rememberSignIn(null)
        assertNull(prefs.phone())
        assertNull(Preferences(store).phone())
    }

    @Test
    fun anInstallThatKeptOnlyTheSignInReadsTheNumberFromIt() = runTest {
        val store = MemorySecretStore()
        store.writeSecret("session.signedInAs", "+989121234567")
        assertEquals("+989121234567", Preferences(store).phone())
        store.writeSecret("session.signedInAs", "someone@example.com")
        assertNull(Preferences(store).phone())
    }
}
