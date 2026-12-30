package app.core.feature.deck

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.LikeTarget
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.feature.card.rememberTimeOfDay
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.model.BoostKind
import app.core.model.ItemKind
import app.core.model.SwipeAction
import app.core.model.WalletItem
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppIconButton
import app.core.ui.components.ButtonTone
import app.core.ui.components.HeartSeal
import app.core.ui.components.HelperLine
import app.core.ui.components.IconTile
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PrimaryButton
import app.core.ui.components.PromptQuote
import app.core.ui.components.SecondaryButton
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.fieldFrame
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import java.time.Instant

/** A sheet's content in the 20 dp gutter, scrolling when large text makes it taller than the screen. */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
internal fun Sheet(onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    AppBottomSheet(onDismissRequest = onDismiss) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = Space.gutter, end = Space.gutter, bottom = SheetLayout.bottom),
            content = content,
        )
    }
}

@Composable
internal fun SheetTitle(text: String, modifier: Modifier = Modifier, centred: Boolean = false) {
    val t = AppTheme.template
    Text(text, style = t.type.h2, color = t.colors.text, textAlign = if (centred) TextAlign.Center else null, modifier = modifier.semantics { heading() })
}

/**
 * The bolt with spotlights in the wallet: a boost (more visible nearby) or a
 * spotlight (first in line for people nearby, from the wallet; how many are
 * left said), each 30 minutes, a card each.
 */
@Composable
fun BoostChoiceSheet(spotlights: Int, number: (Int) -> String, onChoose: (BoostKind) -> Unit, onDismiss: () -> Unit) {
    val tints = AppTheme.template.tints
    Sheet(onDismiss) {
        val close = LocalSheetClose.current
        SheetTitle(brandString(R.string.deck_boost_choice_title))
        Spacer(Modifier.height(SheetLayout.titleGap))
        BoostChoiceCard(AppIcons.Bolt, tints.violet, brandString(R.string.deck_boost_choice_boost), brandString(R.string.deck_boost_choice_boost_line)) {
            close { onChoose(BoostKind.Boost) }
        }
        Spacer(Modifier.height(SheetLayout.buttonsGap))
        BoostChoiceCard(AppIcons.Sparkle, tints.sand, brandString(R.string.deck_boost_choice_spotlight), brandString(R.string.deck_boost_choice_spotlight_line, number(spotlights))) {
            close { onChoose(BoostKind.Spotlight) }
        }
    }
}

@Composable
private fun BoostChoiceCard(icon: ImageVector, tint: Tint, title: String, line: String, onClick: () -> Unit) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    Row(
        Modifier
            .fillMaxWidth()
            .templateCard(shape)
            .clip(shape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(SheetLayout.choicePadding),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconTile(icon, tint, size = SheetLayout.choiceTile)
        Column(Modifier.weight(1f).padding(start = SheetLayout.choicePadding)) {
            Text(title, style = t.type.bodyStrong, color = t.colors.text)
            Text(line, style = t.type.bodySm, color = t.colors.text2, modifier = Modifier.padding(top = SheetLayout.choiceLineGap))
        }
    }
}

/**
 * Out of likes or super likes: when they come back, what includes more (the
 * paywall), and for super likes the packs.
 */
@Composable
fun QuotaSheet(action: SwipeAction, resetsAt: Instant?, onDismiss: () -> Unit) {
    val t = AppTheme.template
    val time = rememberTimeOfDay()
    val paywall = LocalPaywall.current
    val superlike = action == SwipeAction.Superlike
    Sheet(onDismiss) {
        val close = LocalSheetClose.current
        // The page to pay on comes in over the sheet, and it goes down behind it.
        fun open(page: () -> Unit) {
            page()
            close {}
        }
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            if (superlike) IconTile(AppIcons.Star, t.tints.sand, Modifier.padding(top = SheetLayout.lineGap), size = SheetLayout.quotaMark) else HeartSeal(SheetLayout.quotaMark, Modifier.padding(top = SheetLayout.lineGap))
            SheetTitle(brandString(if (superlike) R.string.deck_out_of_superlikes_title else R.string.deck_out_of_likes_title), Modifier.padding(top = SheetLayout.titleGap), centred = true)
            Text(
                if (resetsAt != null) brandString(R.string.deck_quota_resets, time(resetsAt)) else brandString(R.string.deck_quota_resets_soon),
                style = t.type.body,
                color = t.colors.text2,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = SheetLayout.lineGap),
            )
            // No plan names: the config names every plan, also those not on sale or not giving more of this.
            Text(
                brandString(R.string.upsell_plans_generic),
                style = t.type.body,
                color = t.colors.text2,
                textAlign = TextAlign.Center,
            )
        }
        Spacer(Modifier.height(SheetLayout.actionsGap))
        if (superlike) {
            PrimaryButton(brandString(R.string.quota_buy_superlikes), { open { paywall.packs(WalletItem.Superlike, PaywallEntry.OUT_OF_SUPERLIKES) } }, tone = ButtonTone.Money)
            Spacer(Modifier.height(SheetLayout.buttonsGap))
            SecondaryButton(brandString(R.string.upsell_see_plans), { open { paywall.plans(PaywallEntry.OUT_OF_SUPERLIKES) } })
        } else {
            PrimaryButton(brandString(R.string.quota_more_likes), { open { paywall.plans(PaywallEntry.OUT_OF_LIKES) } }, tone = ButtonTone.Money)
        }
        TextAction(brandString(R.string.upsell_not_now), { close {} }, kind = TextActionKind.Neutral, modifier = Modifier.align(Alignment.CenterHorizontally))
    }
}

/**
 * The like on one photo or one answer (m06): the title with a close at the
 * end, the photo (or the answer as a pull quote), «یادداشت (اختیاری)» over
 * a multi-line field with its count, «لایک رو بفرست», and, where the
 * account has any ([superlikesLeft]; null means no limit), the same as a
 * super like. It stays open until the server answered; a refused note can
 * be edited and sent again.
 */
@Composable
fun ItemLikeSheet(
    target: LikeTarget,
    state: ItemLikeState,
    commentMax: Int,
    onSend: (String) -> Unit,
    onDismiss: () -> Unit,
    superlikesLeft: Int? = 0,
    onSuperlike: ((String) -> Unit)? = null,
) {
    val t = AppTheme.template
    var comment by rememberSaveable(target.card.id, target.item.ref) { mutableStateOf(target.note.take(commentMax)) }
    val number = rememberNumbers()
    Sheet(onDismiss) {
        val close = LocalSheetClose.current
        Row(verticalAlignment = Alignment.CenterVertically) {
            SheetTitle(
                brandString(if (target.item.kind == ItemKind.Photo) R.string.like_item_photo_title else R.string.like_item_prompt_title, isolate(target.card.name)),
                Modifier.weight(1f),
            )
            AppIconButton(AppIcons.Close, brandString(R.string.action_close), { close {} }, modifier = Modifier.padding(start = Space.sm).offset(x = SheetLayout.closeToGutter))
        }
        Spacer(Modifier.height(SheetLayout.titleGap))
        val photo = target.photoIndex?.let { target.card.photos.getOrNull(it) }
        if (target.item.kind == ItemKind.Photo && photo != null) {
            PhotoImage(
                photo,
                contentDescription = null,
                alignment = SheetLayout.likedAlignment,
                modifier = Modifier.fillMaxWidth().height(SheetLayout.liked).clip(RoundedCornerShape(t.radii.card)),
            )
        } else if (target.item.kind == ItemKind.Prompt) {
            PromptQuote(question = target.question.orEmpty(), answer = target.promptText.orEmpty())
        }
        Spacer(Modifier.height(SheetLayout.labelGap))
        NoteField(comment, { comment = it.take(commentMax) }, commentMax, number, enabled = !state.sending, error = state.error == ItemLikeError.Refused)
        state.error?.let { error ->
            HelperLine(
                brandString(
                    when (error) {
                        ItemLikeError.Refused -> R.string.like_item_refused
                        ItemLikeError.Offline -> R.string.like_item_offline
                        ItemLikeError.Failed -> R.string.like_item_failed
                    },
                ),
                error = true,
                modifier = Modifier.padding(top = SheetLayout.lineGap),
            )
        }
        Spacer(Modifier.height(SheetLayout.buttonGap))
        PrimaryButton(brandString(R.string.like_item_send), { onSend(comment) }, loading = state.sending)
        if (onSuperlike != null && superlikesLeft != 0) {
            Spacer(Modifier.height(SheetLayout.superGap))
            TextAction(
                if (superlikesLeft == null) brandString(R.string.like_item_super_any) else brandString(R.string.like_item_super, number(superlikesLeft)),
                { onSuperlike(comment) },
                enabled = !state.sending,
                modifier = Modifier.align(Alignment.CenterHorizontally),
            )
        }
    }
}

/**
 * The note: its label above (`--type-section`, `--text-2`), a field of 112
 * dp at least (`--r-field`, `--field-line`; the 2 dp `--primary-ring` when
 * focused), the text in `--type-body` and the count at its bottom end.
 */
@Composable
private fun NoteField(value: String, onValue: (String) -> Unit, max: Int, number: (Int) -> String, enabled: Boolean, error: Boolean) {
    val t = AppTheme.template
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    val label = brandString(R.string.like_item_comment_label)
    Text(label, style = t.type.section, color = t.colors.text2, modifier = Modifier.padding(bottom = SheetLayout.labelToField))
    BasicTextField(
        value = value,
        onValueChange = onValue,
        enabled = enabled,
        textStyle = t.type.body.copy(color = t.colors.text),
        cursorBrush = SolidColor(t.colors.caret),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        interactionSource = interaction,
        maxLines = 5,
        modifier = Modifier.fillMaxWidth().semantics { contentDescription = label },
        decorationBox = { inner ->
            Box(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = SheetLayout.note)
                    .fieldFrame(t.radii.field, focused, error)
                    .padding(horizontal = SheetLayout.notePadH, vertical = SheetLayout.notePadV),
            ) {
                Box(Modifier.padding(bottom = SheetLayout.countRoom)) {
                    if (value.isEmpty()) Text(brandString(R.string.like_item_comment_hint), style = t.type.body, color = t.colors.text3, modifier = Modifier.clearAndSetSemantics {})
                    inner()
                }
                Text(
                    brandString(R.string.like_item_counter, number(value.length), number(max)),
                    style = t.type.bodySm,
                    color = t.colors.text3,
                    modifier = Modifier.align(Alignment.BottomEnd),
                )
            }
        },
    )
}

/** The deck sheets' layout, from the design's sheets (m03, m06). */
private object SheetLayout {
    val bottom = 30.dp
    val titleGap = 12.dp
    val lineGap = 6.dp
    val actionsGap = 20.dp
    val buttonsGap = 10.dp
    val choicePadding = 14.dp
    val choiceTile = 48.dp
    val quotaMark = 64.dp
    /** The close's glyph ends on the gutter, its target past it. */
    val closeToGutter = 14.dp
    val choiceLineGap = 2.dp
    val liked = 228.dp
    val likedAlignment = androidx.compose.ui.BiasAlignment(0f, -0.64f)
    val labelGap = 16.dp
    val labelToField = 8.dp
    val note = 112.dp
    val notePadH = 18.dp
    val notePadV = 14.dp
    val countRoom = 26.dp
    val buttonGap = 16.dp
    val superGap = 4.dp
}
