package app.core.crash

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalContext
import app.core.CoreApp

/**
 * Tells the crash reports which screen is open: the app's own name of it, from
 * the class of its place in the navigation ([key]), never what is on it or
 * whose it is.
 */
@Composable
fun CrashPlace(key: Any?) {
    val app = LocalContext.current.applicationContext as? CoreApp ?: return
    LaunchedEffect(key) { app.crashes.onScreen(nameOf(key)) }
}

/** `ChatKey` is «Chat»: one Latin word, or nothing. */
internal fun nameOf(key: Any?): String? =
    key?.javaClass?.simpleName?.removeSuffix("Key")?.takeIf { name -> name.isNotEmpty() && name.all { it in 'a'..'z' || it in 'A'..'Z' } }
