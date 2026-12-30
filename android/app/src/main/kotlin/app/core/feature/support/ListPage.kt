package app.core.feature.support

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import app.core.ui.components.AppBarTitle
import app.core.ui.components.FailedState
import app.core.ui.components.IconTile
import app.core.ui.components.PagePhotoBox
import app.core.ui.components.PushedAppBar
import app.core.ui.components.SkeletonLine
import app.core.ui.components.SkeletonSwap
import app.core.ui.components.SkeletonTile
import app.core.ui.components.evenLines
import app.core.ui.components.templateCard
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Tint

/**
 * A page that lists something of the account's (its requests to the team,
 * its reports, who it blocked, where it stands): the bar; [waiting] until
 * the first answer, the cards that are coming with shapes for what is on
 * them; [content], the list or what an empty one says over its photograph;
 * and, when there is nothing to show because the read [failed], why, with
 * the way to try again. [under] says that the list lies under the bar.
 */
@Composable
internal fun ListPage(
    title: String,
    loaded: Boolean,
    failed: Boolean,
    offline: Boolean,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    waiting: @Composable ColumnScope.() -> Unit,
    under: () -> Boolean = { false },
    content: @Composable () -> Unit,
) {
    PagePhotoBox(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            PushedAppBar(onBack = onBack, clear = true, under = under) { AppBarTitle(title) }
            SkeletonSwap(loading = !loaded && !failed, modifier = Modifier.weight(1f).fillMaxWidth(), skeleton = { Waiting(title, waiting) }) {
                if (!loaded) PageMiddle { FailedState(offline, onRetry) } else content()
            }
        }
    }
}

/** What a page says in its middle; it scrolls where the letters are large. */
@Composable
internal fun PageMiddle(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) { content() }
}

/** What is coming, each shape where it will be; for TalkBack only the page's name. */
@Composable
private fun Waiting(title: String, shapes: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier
            .fillMaxSize()
            .padding(start = Space.gutter, end = Space.gutter, top = SupportLayout.listTop)
            .clearAndSetSemantics { contentDescription = title },
        verticalArrangement = Arrangement.spacedBy(SupportLayout.cardGap),
        content = shapes,
    )
}

/** A few [SentCard]s before they are here: on each its tile, its two lines and where it stands. */
@Composable
internal fun WaitingCards() {
    repeat(WAITING_CARDS) {
        Row(
            Modifier
                .fillMaxWidth()
                .templateCard(RoundedCornerShape(AppTheme.template.radii.card))
                .height(SupportLayout.card)
                .padding(SupportLayout.rowPad),
            horizontalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            SkeletonTile(SupportLayout.tile)
            Column(Modifier.padding(top = SupportLayout.waitTop), verticalArrangement = Arrangement.spacedBy(SupportLayout.waitGap)) {
                SkeletonLine(SupportLayout.waitTitle)
                SkeletonLine(SupportLayout.waitLine, height = SupportLayout.waitSmall)
                SkeletonLine(SupportLayout.waitStatus, height = SupportLayout.waitPill)
            }
        }
    }
}

private const val WAITING_CARDS = 3

/**
 * Something that went to the team, in such a list: what it is about ([look]
 * and [title], [line] under it), when it last moved, and where it stands
 * ([status]), with the `--like` dot and its words for TalkBack ([news])
 * while there is something in it the person has not seen.
 */
@Composable
internal fun SentCard(
    look: Look,
    title: String,
    time: String,
    status: String,
    statusTint: Tint,
    modifier: Modifier = Modifier,
    line: String? = null,
    /** The title is the person's own words: it takes the direction of its text. */
    ownWords: Boolean = false,
    news: String? = null,
    onClick: (() -> Unit)? = null,
) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    Row(
        modifier
            .fillMaxWidth()
            .templateCard(shape)
            .clip(shape)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier.semantics(mergeDescendants = true) {})
            .padding(SupportLayout.rowPad),
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        IconTile(look.icon, look.tint, size = SupportLayout.tile)
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
                Text(
                    title,
                    style = t.type.bodyStrong.copy(textDirection = if (ownWords) TextDirection.Content else TextDirection.Unspecified),
                    color = t.colors.text,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Text(time, style = t.type.caption, color = if (news != null) t.colors.primary else t.colors.text3, maxLines = 1)
            }
            if (line != null) Text(line, style = t.type.bodySm, color = t.colors.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(
                Modifier.fillMaxWidth().padding(top = SupportLayout.statusTop),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                StatusPill(status, statusTint)
                if (news != null) Box(Modifier.size(SupportLayout.dot).background(t.colors.like, CircleShape).semantics { contentDescription = news })
            }
        }
    }
}

/** Where something stands, in a word on its colour. */
@Composable
internal fun StatusPill(text: String, tint: Tint, modifier: Modifier = Modifier) {
    Text(
        text,
        style = AppTheme.template.type.captionStrong,
        color = tint.ink,
        maxLines = 1,
        modifier = modifier.background(tint.fill, CircleShape).padding(horizontal = SupportLayout.pillPadH, vertical = SupportLayout.pillPadV),
    )
}

/** The colours of where things stand: with the team, done, over. */
internal object StandTints {
    val waiting: Tint @Composable get() = AppTheme.template.tints.sand
    val done: Tint @Composable get() = AppTheme.template.tints.mint
    val over: Tint @Composable get() = with(AppTheme.template.colors) { Tint(surface2, text2) }
}

/** What a list page says under its list, on a quiet ground: [icon] and the words. */
@Composable
internal fun PageNote(text: String, icon: ImageVector, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(
        modifier
            .fillMaxWidth()
            .background(t.colors.surface2, RoundedCornerShape(t.radii.tile))
            .padding(SupportLayout.rowPad)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Icon(icon, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(SupportLayout.noteIcon))
        Text(text, style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.weight(1f))
    }
}
