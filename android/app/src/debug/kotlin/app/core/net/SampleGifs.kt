package app.core.net

import app.core.model.GifItem
import java.util.Locale

/** The debug backend's GIFs: a fixed list with a few words each, on the sample media host. */
object SampleGifs {
    const val ATTRIBUTION = "Sample GIFs"
    const val GIF_UNKNOWN = "gif_unknown"
    const val GIF_UNAVAILABLE = "gif_unavailable"

    /** The query that answers as a provider that cannot. */
    const val DOWN_QUERY = "unavailable"

    private data class Entry(val n: Int, val w: Int, val h: Int, val words: Set<String>)

    private val entries = listOf(
        Entry(1, 220, 165, setOf("hi", "hello", "سلام", "merhaba")),
        Entry(2, 220, 293, setOf("love", "عشق", "aşk", "heart")),
        Entry(3, 220, 220, setOf("lol", "خنده", "haha", "kahkaha")),
        Entry(4, 220, 124, setOf("coffee", "قهوه", "kahve")),
        Entry(5, 220, 248, setOf("dance", "رقص", "dans")),
        Entry(6, 220, 165, setOf("hi", "wave", "سلام", "merhaba")),
        Entry(7, 220, 330, setOf("wow", "واو", "vay")),
        Entry(8, 220, 147, setOf("thanks", "ممنون", "teşekkürler")),
        Entry(9, 220, 220, setOf("love", "heart", "عشق", "aşk")),
        Entry(10, 220, 183, setOf("sleep", "خواب", "uyku")),
        Entry(11, 220, 275, setOf("cat", "گربه", "kedi")),
        Entry(12, 220, 165, setOf("dog", "سگ", "köpek")),
    ) + (13..40).map { n -> Entry(n, 220, 140 + (n * 37) % 180, setOf("party", "جشن", "parti")) }

    private val items: List<GifItem> = entries.map { e ->
        val id = "sa:g%02d".format(Locale.ROOT, e.n)
        GifItem(id = id, w = e.w, h = e.h, still = "https://media.example.com/gif/$id/still", anim = "https://media.example.com/gif/$id/anim")
    }
    private val words = entries.associate { e -> "sa:g%02d".format(Locale.ROOT, e.n) to e.words }

    /** Trending (every one) without [query]; else those whose words start with it. */
    fun search(query: String?): List<GifItem> =
        if (query == null) items else items.filter { item -> words[item.id].orEmpty().any { it.startsWith(query) } }

    fun byId(id: String): GifItem? = items.firstOrNull { it.id == id }
}
