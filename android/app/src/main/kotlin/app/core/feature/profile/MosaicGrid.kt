package app.core.feature.profile

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect

/**
 * Where the tiles of one's photos lie in [width]: the first over four cells
 * at the start of the line, two beside it, then rows of three. Every cell
 * has the main one's shape, so a tile on its way from one to another only
 * grows or shrinks.
 */
internal data class MosaicGrid(private val width: Float, private val gap: Float, private val rtl: Boolean) {
    private val cellWidth = (width - gap * (COLUMNS - 1)) / COLUMNS
    private val cellHeight = cellWidth / CELL_SHAPE

    /** The place of the tile at [index], in the grid. */
    fun slot(index: Int): Rect {
        val column = if (index < BESIDE) (if (index == 0) 0 else COLUMNS - 1) else index % COLUMNS
        val row = if (index < BESIDE) maxOf(0, index - 1) else index / COLUMNS + 1
        val span = if (index == 0) MAIN_SPAN else 1
        val w = cellWidth * span + gap * (span - 1)
        val start = column * (cellWidth + gap)
        val left = if (rtl) width - start - w else start
        val top = row * (cellHeight + gap)
        return Rect(left, top, left + w, top + cellHeight * span + gap * (span - 1))
    }

    /** How high [slots] of them stand. */
    fun height(slots: Int): Float {
        val rows = MAIN_SPAN + maxOf(0, slots - BESIDE + COLUMNS - 1) / COLUMNS
        return rows * cellHeight + (rows - 1) * gap
    }

    /** The tile under [point] among the first [count], or -1. */
    fun at(point: Offset, count: Int): Int = (0 until count).firstOrNull { slot(it).contains(point) } ?: -1

    internal companion object {
        const val COLUMNS = 3

        /** A cell's width for its height: near enough to a photo's 4:5 that a crop takes nothing that matters. */
        const val CELL_SHAPE = 0.82f

        /** The main tile's cells each way, and the tiles that lie in its rows. */
        private const val MAIN_SPAN = 2
        private const val BESIDE = 3

        /** The slots a page of photos starts with. */
        const val LEAST = 2 * COLUMNS

        /** How many slots there are for [filled] tiles: [least] until those are full, then a row more at a time, up to [max]. */
        fun slots(filled: Int, max: Int, least: Int = LEAST): Int = minOf(max, maxOf(least, (filled + COLUMNS) / COLUMNS * COLUMNS)).coerceAtLeast(filled)
    }
}

/**
 * What the tiles are called while they are on screen. A photo keeps the name
 * its upload had, so that the tile stays the same one when the server has it:
 * nothing blinks.
 */
internal class TileNames {
    private val names = linkedMapOf<String, String>()

    /** The names of the tiles with these [keys], in their order. */
    fun of(keys: List<String>): List<String> {
        val finished = ArrayDeque(names.keys.filter { it !in keys && it.startsWith(UPLOAD) })
        for (key in keys) {
            if (key !in names) names[key] = if (key.startsWith(UPLOAD)) key else finished.removeFirstOrNull()?.let(names::get) ?: key
        }
        names.keys.retainAll(keys.toSet())
        return keys.map(names::getValue)
    }

    private companion object {
        const val UPLOAD = "l:"
    }
}
