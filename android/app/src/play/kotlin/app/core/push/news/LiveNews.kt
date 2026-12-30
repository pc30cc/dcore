package app.core.push.news

import android.content.Context

/** The Google Play build keeps no connection while the app is closed: «همیشه خبرم کن» does not exist in it. */
object LiveNews {
    const val OFFERED = false

    @Suppress("UNUSED_PARAMETER")
    fun start(context: Context) = Unit

    @Suppress("UNUSED_PARAMETER")
    fun stop(context: Context) = Unit
}
