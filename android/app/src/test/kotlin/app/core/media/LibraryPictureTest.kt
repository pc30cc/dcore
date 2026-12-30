package app.core.media

import android.content.Context
import android.graphics.Bitmap
import androidx.test.core.app.ApplicationProvider
import app.core.net.ApiHosts
import coil3.decode.BitmapFactoryDecoder
import coil3.request.ErrorResult
import coil3.request.ImageResult
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class LibraryPictureTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val asked = CopyOnWriteArrayList<String>()
    private lateinit var server: HttpServer

    @Before
    fun start() {
        val picture = ByteArrayOutputStream().also { Bitmap.createBitmap(6, 4, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0).apply {
            createContext("/") { exchange ->
                asked += exchange.requestURI.path
                exchange.sendResponseHeaders(200, picture.size.toLong())
                exchange.responseBody.use { it.write(picture) }
            }
            start()
        }
    }

    @After
    fun stop() {
        server.stop(0)
        ImageLoading.hosts = null
    }

    private fun hosts(vararg bases: String) = object : ApiHosts by ApiHosts.fixed(bases.first()) {
        override suspend fun candidates(): List<String> = bases.toList()
    }

    @Test
    fun `only a path of the library is one`() {
        assertEquals(PATH, LibraryPicture.of(PATH)?.path)
        for (other in listOf(null, "", "https://example.com$PATH", "$PATH?x=1", "/v1/pictures/../me", "/v1/me")) assertNull(other, LibraryPicture.of(other))
    }

    @Test
    fun `it comes from the next host when one does not answer, and then never again`() = runBlocking {
        val nobody = ServerSocket(0).use { "http://127.0.0.1:${it.localPort}" }
        val live = "http://127.0.0.1:${server.address.port}"
        ImageLoading.hosts = { hosts(nobody, live) }
        val loader = ImageLoading.loader(context)
        // Robolectric has no decoder of files but this one.
        val request = ImageLoading.request(context, LibraryPicture(PATH)).newBuilder().decoderFactory(BitmapFactoryDecoder.Factory()).build()
        assertNull(loader.execute(request).failure())
        assertEquals(listOf(PATH), asked)
        loader.memoryCache?.clear()
        assertNull(loader.execute(request).failure())
        assertEquals(listOf(PATH), asked)
    }

    private fun ImageResult.failure(): Throwable? = (this as? ErrorResult)?.throwable

    private companion object {
        const val PATH = "/v1/pictures/5b1f8f6f4a3c4d2e9b7a6c5d4e3f2a1b.webp"
    }
}
