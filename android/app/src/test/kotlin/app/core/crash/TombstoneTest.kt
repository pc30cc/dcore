package app.core.crash

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream

/** A crash in native code: of everything the phone's record holds, the frames of the thread that crashed. */
class TombstoneTest {

    /** Writes a protobuf message field by field. */
    private class Pb {
        private val out = ByteArrayOutputStream()
        private fun varint(value: Long) {
            var v = value
            while (v and 0x7f.inv() != 0L) {
                out.write(((v and 0x7f) or 0x80).toInt())
                v = v ushr 7
            }
            out.write(v.toInt())
        }
        fun number(field: Int, value: Long) = apply { varint(field.toLong() shl 3); varint(value) }
        fun bytes(field: Int, value: ByteArray) = apply { varint((field.toLong() shl 3) or 2); varint(value.size.toLong()); out.write(value) }
        fun text(field: Int, value: String) = bytes(field, value.toByteArray())
        fun fixed64(field: Int, value: Long) = apply { varint((field.toLong() shl 3) or 1); repeat(8) { out.write((value ushr (8 * it)).toInt()) } }
        fun fixed32(field: Int, value: Int) = apply { varint((field.toLong() shl 3) or 5); repeat(4) { out.write(value ushr (8 * it)) } }
        fun done(): ByteArray = out.toByteArray()
    }

    private val written = "somebody@example.org 0912 345 6789"

    private fun frame(pc: Long, function: String, offset: Long, file: String) = Pb()
        .number(1, pc).number(2, 0x7d5c3e3c00).number(3, 0x7ffc001000)
        .text(4, function).number(5, offset).text(6, file).number(7, 0).text(8, "9f86d081884c7d659a2feaa0c55ad015")
        .done()

    private fun thread(id: Long, vararg frames: ByteArray) = Pb().number(1, id).text(2, written)
        .bytes(3, Pb().text(1, "x0").number(2, 912_345_6789).done())
        .apply { frames.forEach { bytes(4, it) } }
        .bytes(5, Pb().text(1, "stack").bytes(4, written.toByteArray()).done())
        .done()

    private fun entry(id: Long, thread: ByteArray) = Pb().number(1, id).bytes(2, thread).done()

    private fun record(crashed: Long) = Pb()
        .number(1, 1).text(2, "google/device/device:14/UP1A/1:user").number(5, 4_000).number(6, crashed)
        .text(9, written).text(14, written)
        .bytes(16, entry(4_000, thread(4_000, frame(0x10, "other", 1, "/system/lib64/libother.so"))))
        .bytes(
            16,
            entry(
                4_031,
                thread(
                    4_031,
                    frame(0x4d1a0, "symbol", 12, "/data/app/~~zXy==/app.core-9A==/lib/arm64/libfoo.so"),
                    frame(0x1f3c, "", 0, "/data/app/~~zXy==/app.core-9A==/base.apk!libbar.so"),
                    frame(0xffff_ffffL, "abort", 164, "/apex/com.android.runtime/lib64/bionic/libc.so"),
                ),
            ),
        )
        .bytes(18, Pb().text(1, "main").bytes(2, Pb().text(5, written).done()).done())
        .fixed64(40, 7).fixed32(41, 7)
        .done()

    @Test
    fun theFramesOfTheThreadThatCrashed() {
        assertEquals(
            listOf(
                "\t#00 pc 4d1a0 libfoo.so (symbol+12)",
                "\t#01 pc 1f3c libbar.so",
                "\t#02 pc ffffffff libc.so (abort+164)",
            ),
            Tombstone.frames(record(crashed = 4_031)),
        )
    }

    @Test
    fun nothingElseOfTheRecordIsRead() {
        val all = Tombstone.frames(record(crashed = 4_031)).joinToString("\n")
        for (part in listOf("somebody", "@", "0912", "/data", "app.core", "9A==")) assertTrue(part, part !in all)
    }

    @Test
    fun aRecordThatCannotBeReadHasNone() {
        val whole = record(crashed = 4_031)
        assertEquals(emptyList<String>(), Tombstone.frames(whole.copyOf(whole.size - 9)))
        assertEquals(emptyList<String>(), Tombstone.frames(ByteArray(64) { 0xff.toByte() }))
        assertEquals(emptyList<String>(), Tombstone.frames(ByteArray(0)))
        assertEquals("nobody of that number", emptyList<String>(), Tombstone.frames(record(crashed = 7)))
        assertEquals("a text, as Android 11 keeps them", emptyList<String>(), Tombstone.frames("*** *** ***\nBuild fingerprint: '$written'".toByteArray()))
    }
}
