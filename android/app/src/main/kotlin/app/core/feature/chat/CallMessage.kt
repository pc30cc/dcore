package app.core.feature.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.testTag
import app.core.R
import app.core.feature.call.callLineTag
import app.core.feature.call.isMissedFor
import app.core.feature.call.lengthSeconds
import app.core.feature.call.rememberCallLengths
import app.core.feature.call.rememberLanguage
import app.core.feature.call.spokenComma
import app.core.feature.call.words
import app.core.i18n.brandString
import app.core.model.CallKind
import app.core.model.PublicUid
import app.core.ui.components.BubbleSide
import app.core.ui.components.BubbleTime
import app.core.ui.components.ChatBubbleFrame
import app.core.ui.icons.AppIcons

/**
 * A call in the thread, on the side of whoever placed it: its kind, how long
 * it took or how it ended, and when. While both allow calls ([onCallBack])
 * its disc is filled and a tap anywhere on it calls back with the same kind;
 * otherwise it is only a record. The red of a missed one is for the person it
 * did not reach. Nobody wrote anything in it, so it has no menu. TalkBack
 * reads one sentence: "Voice call, 2 minutes, 5 seconds, Outgoing, 5:57 PM".
 */
@Composable
internal fun CallMessage(item: ChatItem.Call, me: PublicUid?, lines: ThreadLines, fresh: Boolean, onCallBack: (() -> Unit)?, modifier: Modifier = Modifier) {
    val call = item.message.call ?: return
    val mine = call.caller == me
    val missed = call.isMissedFor(viewerIsCaller = mine)
    val comma = spokenComma(rememberLanguage())
    val lengths = rememberCallLengths()
    val words = call.words(viewerIsCaller = mine).map { brandString(it) }
    val seconds = call.lengthSeconds()
    val time = lines.clock.time(item.message.at)
    val direction = brandString(if (mine) R.string.call_line_outgoing else R.string.call_line_incoming)
    val callBack = brandString(R.string.call_line_call_back)
    val sentence = (words + listOfNotNull(seconds?.let(lengths::spoken), direction, time)).joinToString(comma)
    // A missed call has nothing to add, so there the way back is said in words.
    val saysBack = onCallBack != null && missed
    Box(modifier.fillMaxWidth().padding(top = BubbleLayout.gap).then(if (fresh) Modifier.comesIn(mine) else Modifier), contentAlignment = BubbleSide.box(mine)) {
        ChatBubbleFrame(
            mine = mine,
            maxWidth = lines.bubbleMax,
            theirs = lines.ink.theirs,
            own = if (mine) Modifier.ownBubbleFill(lines.list) else null,
            modifier = Modifier.bubbleShade(lines.ink, mine, tail = true),
            interaction = Modifier
                .then(if (onCallBack != null) Modifier.clickable(onClick = onCallBack) else Modifier)
                .clearAndSetSemantics {
                    testTag = callLineTag(call)
                    contentDescription = sentence
                    if (onCallBack != null) {
                        role = Role.Button
                        onClick(label = callBack) {
                            onCallBack()
                            true
                        }
                    }
                },
        ) {
            DiscMessage(
                icon = if (call.kind == CallKind.Video) AppIcons.Video else AppIcons.Phone,
                title = words.first(),
                under = if (saysBack) callBack else words.getOrNull(1) ?: seconds?.let(lengths::line) ?: direction,
                mine = mine,
                tone = when {
                    missed -> DiscTone.Missed
                    onCallBack != null -> DiscTone.Acts
                    else -> DiscTone.Quiet
                },
                ends = { ink, read -> BubbleTime(time, mine, ticks = null, ink = ink, read = read) },
                mark = if (mine) ChatIcons.CallOut else ChatIcons.CallIn,
                acts = saysBack,
            )
        }
    }
}
