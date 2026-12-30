package app.core.feature.safety

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.chat.ChatClockText
import app.core.feature.chat.rememberChatClock
import app.core.feature.settings.PageIcons
import app.core.feature.support.TeamCard
import app.core.feature.support.pageWash
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.EmergencyKind
import app.core.model.EmergencyNumber
import app.core.model.Id
import app.core.push.OpenTarget
import app.core.ui.components.AppBarTitle
import app.core.ui.components.FoldingRows
import app.core.ui.components.IconTile
import app.core.ui.components.PushedAppBar
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SectionLabel
import app.core.ui.components.SettingsGroup
import app.core.ui.components.Unfolding
import app.core.ui.components.evenLines
import app.core.ui.components.pressScale
import app.core.ui.components.rowLine
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.TemplateTints
import app.core.ui.theme.Tint
import java.time.Instant
import java.time.LocalDate
import kotlinx.coroutines.launch

/**
 * The safety page: the emergency numbers of the country the phone is in
 * (each opens the dialer, which needs no permission and still asks the
 * person to press call), the way to «اگه کسی تهدیدت کرد», the date check-ins
 * waiting on this phone, what to keep in mind before a date, and the team.
 */
@Composable
fun SafetyRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val config by graph.config.config.collectAsStateWithLifecycle()
    val checkIns by graph.safetyCheckIns.list.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    LaunchedEffect(graph) { graph.safetyCheckIns.load() }
    val numbers = remember(config?.safety) { EmergencyNumbers.forCountry(config?.safety, deviceCountry(context)) }
    // The threatened page belongs to this one: back from it comes here.
    var threatened by rememberSaveable { mutableStateOf(false) }
    BackHandler(enabled = threatened) { threatened = false }
    fun dial(number: String) {
        runCatching { context.startActivity(Intent(Intent.ACTION_DIAL, "tel:$number".toUri())) }
    }
    val support = { graph.push.links.open(OpenTarget.Support(null)) }
    SafetyPages(threatened) { steps ->
        if (steps) {
            val hiding: HideProfileModel = viewModel { HideProfileModel(graph.api, onChanged = { graph.deck.filtersChanged() }) }
            val profile by hiding.state.collectAsStateWithLifecycle()
            ThreatenedScreen(
                profile = profile,
                onBack = { threatened = false },
                onSupport = support,
                onHide = hiding::set,
                onCall = { dial(CYBER_POLICE_NUMBER) },
                onSite = { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, CYBER_POLICE_SITE.toUri())) } },
            )
        } else {
            SafetyScreen(
                numbers = numbers,
                checkIns = checkIns,
                onBack = onBack,
                onDial = { dial(it.number) },
                onCancelCheckIn = { id -> scope.launch { graph.safetyCheckIns.cancel(id) } },
                onThreatened = { threatened = true },
                onSupport = support,
            )
        }
    }
}

/** The page and the one inside it, moving as the app's own pages do: the inner one comes from the end and goes back there. */
@Composable
private fun SafetyPages(inner: Boolean, page: @Composable (inner: Boolean) -> Unit) {
    val still = LocalReducedMotion.current
    val sign = if (LocalLayoutDirection.current == LayoutDirection.Rtl) -1 else 1
    AnimatedContent(
        targetState = inner,
        transitionSpec = {
            when {
                still -> fadeIn(tween(Motion.REDUCED_MS)) togetherWith fadeOut(tween(Motion.REDUCED_MS))
                targetState -> slideInHorizontally(Motion.screen) { sign * it } togetherWith slideOutHorizontally(Motion.screen) { -sign * it / 4 } + fadeOut(tween(Motion.MEDIUM_MS))
                else -> (slideInHorizontally(Motion.screen) { -sign * it / 4 } + fadeIn(tween(Motion.MEDIUM_MS)) togetherWith slideOutHorizontally(Motion.screen) { sign * it }).apply { targetContentZIndex = -1f }
            }
        },
        label = "safety",
    ) { page(it) }
}

@Composable
fun SafetyScreen(
    numbers: List<EmergencyNumber>,
    checkIns: List<CheckIn>,
    onBack: () -> Unit,
    onDial: (EmergencyNumber) -> Unit,
    onCancelCheckIn: (Id) -> Unit,
    onThreatened: () -> Unit,
    onSupport: () -> Unit,
) {
    val t = AppTheme.template
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val scroll = rememberScrollState()
    Column(Modifier.fillMaxSize().background(t.colors.bg).pageWash(t.tints.mint).testTag(SAFETY_SCREEN_TAG)) {
        PushedAppBar(onBack = onBack, clear = true, under = { scroll.value > 0 }) { AppBarTitle(brandString(R.string.safety_title)) }
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(scroll)
                .padding(start = Space.gutter, end = Space.gutter, top = SafetyLayout.top, bottom = bottom + Space.xl),
        ) {
            Text(
                brandString(R.string.safety_hero),
                style = t.type.h1.evenLines(),
                color = t.colors.text,
                modifier = Modifier.padding(bottom = SafetyLayout.heroBottom).semantics { heading() },
            )
            EmergencyCard(numbers, onDial)
            ThreatCard(onThreatened, Modifier.padding(top = SafetyLayout.gap))
            Unfolding(checkIns.isNotEmpty()) {
                Column {
                    SectionLabel(brandString(R.string.safety_checkins), Modifier.padding(top = SafetyLayout.section, bottom = SafetyLayout.labelBottom))
                    CheckInsCard(checkIns, onCancelCheckIn)
                }
            }
            SectionLabel(brandString(R.string.safety_tips), Modifier.padding(top = SafetyLayout.section, bottom = SafetyLayout.labelBottom))
            Tips()
            TeamCard(
                title = brandString(R.string.safety_team_title),
                line = brandString(R.string.safety_team_line),
                action = brandString(R.string.settings_support_contact),
                onAction = onSupport,
                modifier = Modifier.padding(top = SafetyLayout.section),
            )
            Adults(Modifier.padding(top = SafetyLayout.section))
        }
    }
}

/** Danger, first on the page: every number a large button with who answers it. */
@Composable
private fun EmergencyCard(numbers: List<EmergencyNumber>, onDial: (EmergencyNumber) -> Unit) {
    val t = AppTheme.template
    Column(
        Modifier.fillMaxWidth().background(t.colors.errorTint, RoundedCornerShape(t.radii.card)).padding(Space.lg),
        verticalArrangement = Arrangement.spacedBy(SafetyLayout.numberGap),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(bottom = SafetyLayout.dangerBottom),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            Box(Modifier.size(SafetyLayout.disc).background(t.colors.error, CircleShape), contentAlignment = Alignment.Center) {
                Icon(AppIcons.Phone, contentDescription = null, tint = Color.White, modifier = Modifier.size(SafetyLayout.discIcon))
            }
            Column(Modifier.weight(1f)) {
                Text(brandString(R.string.safety_danger), style = t.type.h3.evenLines(), color = t.colors.text)
                Text(brandString(R.string.safety_danger_line), style = t.type.bodySm.evenLines(), color = t.colors.text2)
            }
        }
        val large = LocalDensity.current.fontScale > LARGE_TEXT
        val perRow = if (numbers.size == 3 && !large) 3 else 2
        for (row in numbers.chunked(perRow)) {
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(SafetyLayout.numberGap)) {
                for (number in row) NumberButton(number, Modifier.weight(1f).fillMaxHeight()) { onDial(number) }
            }
        }
    }
}

@Composable
private fun NumberButton(number: EmergencyNumber, modifier: Modifier, onDial: () -> Unit) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.tile)
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    Column(
        modifier
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .clip(shape)
            .background(t.colors.surface1)
            .clickable(interactionSource = interaction, indication = ripple(), role = Role.Button, onClickLabel = brandString(R.string.safety_call), onClick = onDial)
            .testTag(EMERGENCY_ROW_TAG + number.number)
            .heightIn(min = SafetyLayout.number)
            .padding(horizontal = SafetyLayout.numberPadH, vertical = SafetyLayout.numberPadV),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("\u2066${Numerals.digits(number.number, screenLanguage())}\u2069", style = t.type.number, color = t.colors.error, maxLines = 1)
        Text(brandString(emergencyLabel(number)), style = t.type.bodySm, color = t.colors.text2, textAlign = TextAlign.Center)
    }
}

/** The way to «اگه کسی تهدیدت کرد»: said plainly, so whoever needs it knows it is for them. */
@Composable
private fun ThreatCard(onClick: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    Row(
        modifier
            .fillMaxWidth()
            .templateCard(shape)
            .clip(shape)
            .clickable(role = Role.Button, onClick = onClick)
            .testTag(THREATENED_ROW_TAG)
            .padding(Space.lg),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        IconTile(AppIcons.ShieldAlert, t.tints.rose, size = SafetyLayout.disc)
        Column(Modifier.weight(1f)) {
            Text(brandString(R.string.threat_title), style = t.type.h3.evenLines(), color = t.colors.text)
            Text(brandString(R.string.threat_teaser), style = t.type.bodySm.evenLines(), color = t.colors.text2)
        }
        Icon(AppIcons.ChevronEnd, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(SafetyLayout.chevron))
    }
}

/** The check-ins waiting on this phone; each is called off by its own button, never by a touch on its row. */
@Composable
private fun CheckInsCard(checkIns: List<CheckIn>, onCancel: (Id) -> Unit) {
    val t = AppTheme.template
    val clock = rememberChatClock()
    val today = remember { LocalDate.now() }
    SettingsGroup {
        FoldingRows(checkIns.sortedBy { it.atMillis }, id = { it.conversationId }) { checkIn, first, going ->
            val at = Instant.ofEpochMilli(checkIn.atMillis)
            val title = brandString(R.string.safety_checkin_with, checkIn.name)
            val cancel = brandString(R.string.safety_checkin_cancel)
            Row(
                Modifier
                    .fillMaxWidth()
                    .then(if (!first) Modifier.rowLine(t.colors.line, SafetyLayout.tile + Space.md) else Modifier)
                    .heightIn(min = SafetyLayout.checkIn)
                    .padding(vertical = Space.sm),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.md),
            ) {
                IconTile(AppIcons.Clock, t.tints.sand, size = SafetyLayout.tile)
                Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}) {
                    Text(title, style = t.type.bodyStrong.copy(textDirection = TextDirection.Content).evenLines(), color = t.colors.text)
                    Text(brandString(R.string.safety_checkin_at, dayWord(clock, clock.date(at), today), clock.time(at)), style = t.type.bodySm, color = t.colors.text3)
                }
                SecondaryButton(cancel, { onCancel(checkIn.conversationId) }, small = true, fullWidth = false, enabled = !going, modifier = Modifier.semantics { contentDescription = "$cancel، $title" })
            }
        }
    }
}

/** What to keep in mind before a date: a card each, two beside each other while their words are not large. */
@Composable
private fun Tips() {
    val large = LocalDensity.current.fontScale > LARGE_TEXT
    Column(verticalArrangement = Arrangement.spacedBy(SafetyLayout.gap)) {
        for (row in TIPS.chunked(if (large) 1 else 2)) {
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(SafetyLayout.gap)) {
                for (tip in row) TipCard(tip, Modifier.weight(1f).fillMaxHeight())
            }
        }
    }
}

@Composable
private fun TipCard(tip: Tip, modifier: Modifier) {
    val t = AppTheme.template
    Column(
        modifier.templateCard(RoundedCornerShape(t.radii.card)).padding(SafetyLayout.tipPad).semantics(mergeDescendants = true) {},
    ) {
        IconTile(tip.icon, tip.tint(t.tints), size = SafetyLayout.tile)
        Text(brandString(tip.title), style = t.type.bodyStrong.evenLines(), color = t.colors.text, modifier = Modifier.padding(top = SafetyLayout.tipTitle))
        Text(brandString(tip.line), style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.padding(top = SafetyLayout.tipLine))
    }
}

/** Who the app is for, at the end of the page. */
@Composable
private fun Adults(modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(
        modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Box(Modifier.size(SafetyLayout.tile).background(t.colors.surface2, CircleShape), contentAlignment = Alignment.Center) {
            Text("\u2066+${Numerals.format(ADULT_AGE, screenLanguage())}\u2069", style = t.type.captionStrong, color = t.colors.text2)
        }
        Text(brandString(R.string.safety_adults), style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.weight(1f))
    }
}

private class Tip(val icon: ImageVector, val tint: (TemplateTints) -> Tint, @param:StringRes val title: Int, @param:StringRes val line: Int)

private val TIPS = listOf(
    Tip(AppIcons.MapFolded, { it.sky }, R.string.safety_tip_public_title, R.string.safety_tip_public),
    Tip(AppIcons.People, { it.violet }, R.string.safety_tip_friend_title, R.string.safety_tip_friend),
    Tip(PageIcons.Card, { it.sand }, R.string.safety_tip_money_title, R.string.safety_tip_money),
    Tip(AppIcons.Rings, { it.rose }, R.string.safety_tip_rush_title, R.string.safety_tip_rush),
    Tip(AppIcons.Image, { it.rose }, R.string.safety_tip_photo_title, R.string.safety_tip_photo),
    Tip(AppIcons.Wave, { it.mint }, R.string.safety_tip_leave_title, R.string.safety_tip_leave),
)

/** The day as words («امروز», «فردا», else the weekday and the date: «جمعه ۲۲ آذر»), for the chips and the shared text. */
@Composable
internal fun dayWord(clock: ChatClockText, date: LocalDate, today: LocalDate): String = when (date) {
    today -> brandString(R.string.chat_day_today)
    today.plusDays(1) -> brandString(R.string.safety_day_tomorrow)
    else -> "${clock.weekday(date)} ${clock.shortDay(date)}"
}

private fun emergencyLabel(number: EmergencyNumber): Int = when (number.kind) {
    EmergencyKind.Police -> R.string.safety_kind_police
    EmergencyKind.Ambulance -> R.string.safety_kind_ambulance
    EmergencyKind.Fire -> R.string.safety_kind_fire
    EmergencyKind.Helpline -> if (number.number == EmergencyNumbers.SOCIAL_EMERGENCY_IR) R.string.safety_kind_social else R.string.safety_kind_helpline
    EmergencyKind.Emergency, EmergencyKind.Unknown -> R.string.safety_kind_emergency
}

/** Above this letter size, cards stand under each other. */
internal const val LARGE_TEXT = 1.2f
private const val ADULT_AGE = 18

internal const val SAFETY_SCREEN_TAG = "safety.screen"
internal const val EMERGENCY_ROW_TAG = "safety.number."
internal const val THREATENED_ROW_TAG = "safety.threatened"

/** The safety pages on the design's phone (dp). */
internal object SafetyLayout {
    val top = 4.dp
    val heroBottom = 16.dp
    val gap = 12.dp
    val section = 28.dp
    val labelBottom = 10.dp
    val disc = 44.dp
    val discIcon = 22.dp
    val dangerBottom = 4.dp
    val number = 72.dp
    val numberGap = 8.dp
    val numberPadH = 8.dp
    val numberPadV = 8.dp
    val chevron = 20.dp
    val tile = 40.dp
    val checkIn = 64.dp
    val tipPad = 14.dp
    val tipTitle = 12.dp
    val tipLine = 2.dp
}
