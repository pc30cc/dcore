package app.core.feature.poem

import android.content.Context
import androidx.compose.runtime.Immutable
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.InputStream

/** Two half-lines that belong together. */
@Immutable
data class Couplet(val first: String, val second: String)

/** A ghazal of Hafez, by its number in the Qazvini and Ghani edition. */
@Immutable
data class Ghazal(val number: Int, val couplets: List<Couplet>)

/** A couplet and whose it is. */
@Immutable
data class PoetCouplet(val poet: String, val couplet: Couplet)

/**
 * The poems the app carries (`assets/poems`, written by
 * `tools/poems/build.py`), so they are there without a network. A file is
 * read off the main thread and only as far as the poem asked for.
 */
class PoemBook(private val open: (file: String) -> InputStream, private val io: CoroutineDispatcher = Dispatchers.IO) {

    constructor(context: Context) : this({ context.applicationContext.assets.open("poems/$it") })

    /** Ghazal [number], 1 to [PoemOfDay.COUNT]. */
    suspend fun ghazal(number: Int): Ghazal? = withContext(io) {
        val line = open(GHAZALS).bufferedReader().useLines { lines -> lines.drop(number - 1).firstOrNull() }
        line?.split('\t')?.takeIf { it.size >= 2 }?.let { halves -> Ghazal(number, halves.chunked(2) { Couplet(it[0], it[1]) }) }
    }

    /**
     * The couplet of a match: chosen by the conversation alone, so both
     * phones show the same one and neither has to ask. Each couplet draws a
     * lot with the conversation and the highest wins: couplets added to the
     * file later leave nearly every conversation the one it has.
     */
    suspend fun shared(conversationId: String): PoetCouplet? = withContext(io) {
        open(COUPLETS).bufferedReader().useLines { lines ->
            lines.filter { it.isNotBlank() }.maxByOrNull { lot(conversationId, it) }
        }?.split('\t')?.takeIf { it.size == 3 }?.let { (poet, first, second) -> PoetCouplet(poet, Couplet(first, second)) }
    }

    private companion object {
        const val GHAZALS = "hafez.txt"
        const val COUPLETS = "couplets.txt"
    }
}

/**
 * Which ghazal a day brings: each [reader] walks the whole Divan in an order
 * of their own and meets none twice before all [COUNT] have come. Nothing is
 * drawn, so opening it again shows the same one.
 */
internal object PoemOfDay {
    const val COUNT = 495

    /** The strides that visit every ghazal (495 = 3² · 5 · 11). */
    private val STRIDES = (2 until COUNT).filter { it % 3 != 0 && it % 5 != 0 && it % 11 != 0 }

    fun number(reader: String, day: Long): Int {
        val hash = lot(reader, "")
        val start = hash.mod(COUNT)
        val stride = STRIDES[(hash ushr 32).mod(STRIDES.size)]
        return (start + day.mod(COUNT) * stride).mod(COUNT) + 1
    }
}

/** FNV-1a over both texts, stirred so that its high bits differ too: the same on every phone and version. */
internal fun lot(a: String, b: String): Long {
    var hash = -0x340d631b7bdddcdbL
    for (byte in "$a\u0000$b".encodeToByteArray()) hash = (hash xor (byte.toLong() and 0xff)) * 0x100000001b3L
    hash = (hash xor (hash ushr 33)) * -0xae502812aa7333L
    return hash xor (hash ushr 33)
}
