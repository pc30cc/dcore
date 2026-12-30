package app.core.crash

/**
 * The frames of the thread that crashed, out of the record Android 12 and
 * later keep of a crash in native code (protobuf, `debuggerd`'s
 * `tombstone.proto`).
 *
 * Only a frame's address, its library and its function are read. Everything
 * else in the record (registers, memory, the log, what the code said when it
 * gave up) may hold what the app was working on: it is stepped over unread.
 */
internal object Tombstone {

    /** `\t#00 pc 4d1a0 libfoo.so (symbol+12)`, one a frame; none for a record that cannot be read. */
    fun frames(record: ByteArray): List<String> = runCatching { read(Message(record)) }.getOrDefault(emptyList())

    private fun read(tombstone: Message): List<String> {
        var crashed = -1L
        val threads = HashMap<Long, Message>()
        tombstone.each { field ->
            when (field) {
                TID -> crashed = number
                THREADS -> {
                    // A map: the thread's number, then the thread.
                    var id = -1L
                    var thread: Message? = null
                    message().each { if (it == KEY) id = number else if (it == VALUE) thread = message() }
                    thread?.let { threads[id] = it }
                }
            }
        }
        val frames = mutableListOf<String>()
        threads[crashed]?.each { field -> if (field == BACKTRACE && frames.size < MAX_FRAMES) frames += frame(frames.size, message()) }
        return frames
    }

    private fun frame(index: Int, frame: Message): String {
        var pc = 0L
        var offset = 0L
        var function = ""
        var library = ""
        frame.each { field ->
            when (field) {
                REL_PC -> pc = number
                FUNCTION -> function = text()
                FUNCTION_OFFSET -> offset = number
                // The library alone: its path names the app's own folder on this phone.
                FILE -> library = text().substringAfterLast('/').substringAfterLast('!')
            }
        }
        val place = "\t#${index.toString().padStart(2, '0')} pc ${pc.toULong().toString(16)} ${library.ifEmpty { "unknown" }}"
        return if (function.isEmpty()) place else "$place ($function+$offset)"
    }

    /** A protobuf message, read field by field; what nobody asks for is stepped over. */
    private class Message(private val bytes: ByteArray, private val from: Int = 0, private val to: Int = bytes.size) {
        private var at = from
        private var start = 0
        private var end = 0

        /** The value of the field just read, when it is a number. */
        var number = 0L
            private set

        /** The field just read, as a message or a text of its own. */
        fun message() = Message(bytes, start, end)
        fun text() = String(bytes, start, end - start, Charsets.UTF_8)

        fun each(read: Message.(field: Int) -> Unit) {
            at = from
            while (at < to) {
                val key = varint()
                when ((key and 7).toInt()) {
                    0 -> number = varint()
                    1 -> skip(8)
                    2 -> {
                        val length = varint()
                        start = at
                        skip(length)
                        end = at
                    }
                    5 -> skip(4)
                    else -> error("not a field")
                }
                read((key ushr 3).toInt())
            }
        }

        private fun skip(length: Long) {
            require(length in 0..(to - at)) { "cut off" }
            at += length.toInt()
        }

        private fun varint(): Long {
            var value = 0L
            var shift = 0
            while (true) {
                require(at < to && shift < 64)
                val byte = bytes[at++].toInt()
                value = value or ((byte and 0x7f).toLong() shl shift)
                if (byte and 0x80 == 0) return value
                shift += 7
            }
        }
    }

    // Tombstone
    private const val TID = 6
    private const val THREADS = 16
    private const val KEY = 1
    private const val VALUE = 2

    // Thread
    private const val BACKTRACE = 4

    // BacktraceFrame
    private const val REL_PC = 1
    private const val FUNCTION = 4
    private const val FUNCTION_OFFSET = 5
    private const val FILE = 6

    private const val MAX_FRAMES = 64
}
