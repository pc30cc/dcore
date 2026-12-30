package app.core.feature.hide

import app.core.common.Clock
import app.core.model.HiddenContact
import app.core.model.Id
import app.core.model.Problem
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.CompletableDeferred
import java.io.IOException

/**
 * The server's side of the list for the tests: the rows it has, what it
 * refuses, and all it was asked ([log]). Like the real one it knows a number
 * only to find its row again, and says of no number whose it is.
 */
internal class HideApi(private val clock: Clock) : ServerApi by unsupportedApi() {
    val log = mutableListOf<String>()
    private val rows = LinkedHashMap<String, HiddenContact>()
    private val refusals = mutableMapOf<String, ArrayDeque<ApiError>>()
    private var made = 0

    /** The answer to the next list, held back until a test lets it go. */
    var slowList: CompletableDeferred<Unit>? = null

    /** The answer to every new number, held back likewise. */
    var slowAdd: CompletableDeferred<Unit>? = null

    /** The next answers to [question] (`list`, `hide`, `show`, `clear`) are these refusals, one after the other. */
    fun refuse(question: String, vararg errors: ApiError) {
        refusals.getOrPut(question) { ArrayDeque() } += errors
    }

    /** Somebody added on another phone, or on this one before it knew. */
    fun has(phone: String): HiddenContact = rows.getOrPut(phone) { HiddenContact("h${++made}", clock.now()) }

    /** Taken off on another phone. */
    fun lost(phone: String) {
        rows.remove(phone)
    }

    val ids: List<Id> get() = rows.values.map { it.id }.reversed()

    fun count(question: String): Int = log.count { it.substringBefore(' ') == question }

    private suspend fun asked(question: String, about: String? = null, slow: CompletableDeferred<Unit>? = null) {
        log += listOfNotNull(question, about).joinToString(" ")
        slow?.await()
        refusals[question]?.removeFirstOrNull()?.let { throw it }
    }

    override suspend fun hiddenContacts(): List<HiddenContact> {
        val now = rows.values.reversed()
        asked("list")
        slowList?.also { slowList = null }?.await()
        return now
    }

    override suspend fun hideContact(phone: String): HiddenContact {
        asked("hide", phone, slowAdd)
        return has(phone)
    }

    override suspend fun unhideContact(id: Id) {
        asked("show", id)
        rows.entries.removeAll { it.value.id == id }
    }

    override suspend fun unhideAllContacts() {
        asked("clear")
        rows.clear()
    }

    companion object {
        const val ME = "me00000000000"

        fun refusal(status: Int, code: String, vararg members: Pair<String, Any?>): ApiError = ApiError.Http(status, Problem.of(status, code, *members))

        fun offline(): ApiError = ApiError.Network(IOException("unreachable"))
    }
}
