package app.core.ui.components

import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.LineBreak

/**
 * For a short text of two or three lines (a title, the line under it, what a
 * dialog says): its lines come out about as long as each other, so that no
 * word is left alone on the last one. Not for running text or what someone
 * wrote in a chat, which fill their lines.
 */
fun TextStyle.evenLines(): TextStyle = copy(lineBreak = LineBreak.Heading)
