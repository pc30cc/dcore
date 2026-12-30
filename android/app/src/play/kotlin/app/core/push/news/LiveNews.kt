package app.core.push.news

import android.content.Context

/** The Google Play build keeps no connection while the app is closed: «همیشه خبرم کن» does not exist in it. */
@Suppress("UNUSED_PARAMETER")
object LiveNews {
    const val OFFERED = false

    fun start(context: Context) = Unit

    fun stop(context: Context) = Unit

    fun mayBeEnded(context: Context): Boolean = false

    fun askToBeSpared(context: Context) = Unit
}
