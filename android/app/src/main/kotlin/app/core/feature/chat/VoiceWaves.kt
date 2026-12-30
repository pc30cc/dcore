package app.core.feature.chat

import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import androidx.compose.runtime.Stable
import androidx.compose.runtime.mutableStateMapOf
import app.core.model.MessageMedia
import java.io.File
import java.io.IOException
import java.nio.ByteOrder
import kotlin.coroutines.coroutineContext
import kotlin.math.pow
import kotlin.math.sqrt
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * How loud voice messages are along their length, read from the sound itself
 * once it is on this phone (recorded here, or played before): in the
 * background, one at a time, each once. A message whose sound is not here
 * has no wave to show, and none is fetched for it.
 */
@Stable
class VoiceWaves(
    /** A message's sound on this phone; null while it is not here. */
    private val file: (MessageMedia) -> File?,
    private val read: suspend (File) -> FloatArray? = ::readLevels,
    private val background: CoroutineDispatcher = Dispatchers.IO,
) {
    private val known = mutableStateMapOf<String, FloatArray>()
    private val turn = Mutex()

    /** [media]'s levels, 0 to 1 from its start to its end; null until they are read. */
    internal fun of(media: MessageMedia): FloatArray? = names(media).firstNotNullOfOrNull { known[it] }

    /** Reads [media]'s levels if its sound is here and they are not known. */
    internal suspend fun look(media: MessageMedia) {
        val names = names(media)
        // A message that was sent keeps its wave under the name the server gave it.
        val levels = of(media) ?: turn.withLock {
            of(media) ?: withContext(background) { file(media)?.let { read(it) } }
        } ?: return
        for (name in names) if (name !in known) known[name] = levels
    }

    private fun names(media: MessageMedia): List<String> = listOfNotNull(media.local, media.id)
}

/** How many levels a voice message is read to. */
internal const val VOICE_LEVELS = 48

/**
 * [count] levels of the recording in [file]: the loudness of each stretch of
 * it beside its loudest; null when it cannot be read.
 */
internal suspend fun readLevels(file: File, count: Int = VOICE_LEVELS): FloatArray? {
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    try {
        extractor.setDataSource(file.absolutePath)
        val track = (0 until extractor.trackCount).firstOrNull { extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME).orEmpty().startsWith("audio/") } ?: return null
        val format = extractor.getTrackFormat(track)
        val lengthUs = format.getLong(MediaFormat.KEY_DURATION).takeIf { it > 0 } ?: return null
        extractor.selectTrack(track)
        val decoder = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME) ?: return null)
        codec = decoder
        decoder.configure(format, null, null, 0)
        decoder.start()
        val sums = LevelSums(count, lengthUs)
        val info = MediaCodec.BufferInfo()
        var fed = false
        var rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        var idle = 0
        while (idle < IDLE_TURNS) {
            coroutineContext.ensureActive()
            if (!fed) {
                val slot = decoder.dequeueInputBuffer(WAIT_US)
                if (slot >= 0) {
                    val size = decoder.getInputBuffer(slot)?.let { extractor.readSampleData(it, 0) } ?: -1
                    if (size < 0) {
                        decoder.queueInputBuffer(slot, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        fed = true
                    } else {
                        decoder.queueInputBuffer(slot, 0, size, extractor.sampleTime, 0)
                        extractor.advance()
                    }
                }
            }
            val out = decoder.dequeueOutputBuffer(info, WAIT_US)
            if (out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                rate = decoder.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                channels = decoder.outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            }
            if (out < 0) {
                idle++
                continue
            }
            idle = 0
            decoder.getOutputBuffer(out)?.let { buffer ->
                buffer.position(info.offset).limit(info.offset + info.size)
                val samples = buffer.order(ByteOrder.nativeOrder()).asShortBuffer()
                val step = channels.coerceAtLeast(1) * EVERY
                for (i in 0 until samples.remaining() step step) {
                    sums.add(info.presentationTimeUs + i / channels.coerceAtLeast(1) * SECOND_US / rate.coerceAtLeast(1), samples.get(i))
                }
            }
            decoder.releaseOutputBuffer(out, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return sums.levels()
        }
        return null
    } catch (e: IOException) {
        return null
    } catch (e: IllegalStateException) {
        // Not a sound this phone can read, or its decoder gave up ([MediaCodec.CodecException]).
        return null
    } catch (e: IllegalArgumentException) {
        return null
    } finally {
        runCatching { codec?.release() }
        runCatching { extractor.release() }
    }
}

/** Gathers samples into stretches of equal length, and says how loud each was. */
internal class LevelSums(private val count: Int, private val lengthUs: Long) {
    private val squares = DoubleArray(count)
    private val samples = IntArray(count)

    fun add(atUs: Long, sample: Short) {
        val i = (atUs * count / lengthUs).toInt().coerceIn(0, count - 1)
        val s = sample / FULL
        squares[i] += s * s
        samples[i]++
    }

    /** Each stretch beside the loudest one; a recording that is quiet all through stays low. */
    fun levels(): FloatArray {
        val loud = DoubleArray(count) { if (samples[it] == 0) 0.0 else sqrt(squares[it] / samples[it]) }
        val most = maxOf(loud.maxOrNull() ?: 0.0, QUIET)
        return FloatArray(count) { (loud[it] / most).pow(BEND).toFloat() }
    }

    private companion object {
        const val FULL = 32_768.0

        /** Below this share of full scale even the loudest part is quiet. */
        const val QUIET = 0.02

        /** The ear hears half the pressure as more than half as loud. */
        const val BEND = 0.65
    }
}

private const val WAIT_US = 10_000L
private const val SECOND_US = 1_000_000L

/** Every so many samples is enough for loudness. */
private const val EVERY = 4

/** A decoder that says nothing for this many turns has stopped. */
private const val IDLE_TURNS = 200
