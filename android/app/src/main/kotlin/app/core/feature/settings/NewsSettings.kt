@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.settings

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.call.openNotificationSettings
import app.core.feature.hints.roomFor
import app.core.i18n.AppLanguage
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.NewsMode
import app.core.model.NotificationPrefs
import app.core.model.NotificationPrefsPatch
import app.core.push.GoogleReach
import app.core.push.news.LiveNews
import app.core.push.news.NewsState
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.IconTile
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.RowEnd
import app.core.ui.components.SettingsRow
import app.core.ui.components.SheetBody
import app.core.ui.components.SpotArt
import app.core.ui.components.Unfolding
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import kotlinx.coroutines.launch

/** What the app does on a phone Google's pushes do not reach. */
internal sealed interface NewsHow {
    /** It stays connected («همیشه خبرم کن»). */
    data object AtOnce : NewsHow

    data class Every(val minutes: Int) : NewsHow

    /** The person asked to hear at once, and the panel has closed that for now: it asks now and then. */
    data object ForNow : NewsHow

    /** Nothing while it is closed: the panel has the news switched off. */
    data object OnlyOpen : NewsHow
}

/** A phone without Google's pushes: it has none of Google's services, or ([services]) it has them and nothing arrives over them; and [how] it hears its news. */
internal data class NewsAlone(val services: Boolean, val how: NewsHow)

/** How a phone Google's pushes do not reach hears its news; null for one they do. */
internal fun newsAlone(google: GoogleReach, news: NewsState): NewsAlone? = if (google == GoogleReach.Reaches) {
    null
} else {
    NewsAlone(
        services = google != GoogleReach.NoServices,
        how = when {
            news.mode == NewsMode.Live -> NewsHow.AtOnce
            news.mode == NewsMode.None -> NewsHow.OnlyOpen
            news.always && !news.alwaysOffered -> NewsHow.ForNow
            else -> NewsHow.Every(news.everyMinutes)
        },
    )
}

/** What the notifications sheet knows of this phone beside the account's own switches. */
internal data class NewsWay(
    /** The kinds of notification (their channels) turned off one by one in the phone's own settings. */
    val off: Set<String> = emptySet(),
    val alone: NewsAlone? = null,
    /** «همیشه خبرم کن», on or off; null where it cannot be chosen. */
    val always: Boolean? = null,
    /** The phone's battery saver may end the connection that was chosen. */
    val unfinished: Boolean = false,
    /** The maker's name, on a phone that closes apps by itself. */
    @param:StringRes val maker: Int? = null,
)

/** What the rows of [NewsWay] lead to. A row that opens another sheet says so first, and closes the one it is in. */
internal class NewsActions(
    val onAlways: (Boolean) -> Unit = {},
    val onFinish: () -> Unit = {},
    val onGuide: () -> Unit = {},
)

/** «اعلان‌ها», and what leads on from it and back to it. */
private enum class NewsStep { Switches, Always, Battery, Guide }

/**
 * «اعلان‌ها» as Settings opens it: the sheet of the switches
 * ([NotificationsSheet]) with the truth about this phone over them, and the
 * sheets it leads to, each of which comes back to it: what «همیشه خبرم کن»
 * means before it is turned on, the battery saver after it, and the guide for
 * a phone that closes apps by itself.
 */
@Composable
internal fun NotificationSettings(
    prefs: NotificationPrefs?,
    loaded: Boolean,
    onDismiss: () -> Unit,
    onOffers: (Boolean) -> Unit,
    onChange: (NotificationPrefsPatch) -> Unit,
) {
    val context = LocalContext.current
    val graph = LocalAppGraph.current
    val google by graph.push.google.collectAsStateWithLifecycle()
    val news by graph.push.news.state.collectAsStateWithLifecycle()
    // The phone's battery saver may end the quiet connection.
    val mayBeEnded = ofThePhone(LiveNews::mayBeEnded)
    val maker = remember { PhoneMaker.of() }
    var step by rememberSaveable { mutableStateOf(NewsStep.Switches) }
    // Where to, once the open sheet has gone with its own motion; without it Settings is what is left.
    var next by remember { mutableStateOf<NewsStep?>(null) }
    val back = { step = NewsStep.Switches }
    // Outlives Settings: the server is told how this phone wants its news.
    val choose: (Boolean) -> Unit = { always -> graph.appScope.launch { graph.push.news.choose(always) } }
    when (step) {
        NewsStep.Switches -> NotificationsSheet(
            prefs,
            loaded = loaded,
            onDismiss = {
                val to = next
                next = null
                if (to != null) step = to else onDismiss()
            },
            blocked = notificationsBlocked(),
            onAllow = { openNotificationSettings(context) },
            onOffers = onOffers,
            way = NewsWay(
                off = channelsOff(),
                alone = newsAlone(google, news),
                always = news.always.takeIf { news.alwaysOffered },
                unfinished = news.mode == NewsMode.Live && mayBeEnded,
                maker = maker?.calls(),
            ),
            actions = NewsActions(
                onAlways = { on -> if (on) next = NewsStep.Always else choose(false) },
                onFinish = { next = NewsStep.Battery },
                onGuide = { next = NewsStep.Guide },
            ),
            onChange = onChange,
        )
        NewsStep.Always -> AlwaysSheet(
            offered = news.alwaysOffered,
            onAgree = {
                choose(true)
                step = if (mayBeEnded && news.alwaysOffered) NewsStep.Battery else NewsStep.Switches
            },
            onDismiss = back,
        )
        NewsStep.Battery -> BatterySheet(
            offered = news.alwaysOffered,
            onAgree = {
                LiveNews.askToBeSpared(context)
                back()
            },
            onDismiss = back,
        )
        NewsStep.Guide -> if (maker != null) PhoneGuideSheet(maker, maker.calls(), onOpen = { openPhonePage(context, maker) }, onDismiss = back)
    }
}

// MARK: - In the sheet of the switches

/** What the phone does with the notifications the account wants. */
internal enum class OnThePhone {
    /** All of them are shown. */
    Shown,

    /** Some kinds are turned off there. */
    SomeOff,

    /** None is shown. */
    Blocked,
}

/**
 * The first thing the sheet says: that the phone keeps the notifications away,
 * all or some of them ([phone]; a tap leads to where that is changed), that
 * Google's do not come and what the app does instead ([alone]), or quietly
 * that they are on; nothing where the account wants none ([wanted]).
 */
@Composable
internal fun NewsTruth(phone: OnThePhone, alone: NewsAlone?, wanted: Boolean, onAllow: () -> Unit) {
    val under = Modifier.padding(top = Space.xs, bottom = SettingsLayout.noteBottom)
    // What folds away still says what it said.
    var last by remember { mutableStateOf(alone) }
    if (alone != null) last = alone
    Unfolding(phone == OnThePhone.Blocked) { NotificationsOffNote(brandString(R.string.settings_notify_blocked_line), onAllow, under) }
    Unfolding(phone == OnThePhone.SomeOff) {
        PhoneNote(PageIcons.BellOff, AppTheme.template.tints.sand, brandString(R.string.news_some_off), brandString(R.string.news_some_off_line), under, onAllow)
    }
    Unfolding(phone != OnThePhone.Blocked && alone != null) { last?.let { AloneNote(it, under) } }
    Unfolding(phone == OnThePhone.Shown && alone == null && wanted) { FineLine(Modifier.padding(bottom = NewsLayout.fineBottom)) }
}

@Composable
private fun AloneNote(alone: NewsAlone, modifier: Modifier) {
    val tints = AppTheme.template.tints
    val how = alone.how
    PhoneNote(
        icon = when (how) {
            NewsHow.AtOnce -> AppIcons.Bolt
            NewsHow.OnlyOpen -> PageIcons.BellOff
            else -> AppIcons.Clock
        },
        tint = when (how) {
            NewsHow.AtOnce -> tints.mint
            NewsHow.OnlyOpen -> tints.sand
            else -> tints.sky
        },
        title = brandString(if (alone.services) R.string.news_google_silent else R.string.news_no_google),
        line = when (how) {
            NewsHow.AtOnce -> brandString(R.string.news_at_once)
            NewsHow.OnlyOpen -> brandString(R.string.news_only_open)
            NewsHow.ForNow -> brandString(R.string.news_for_now)
            is NewsHow.Every -> paceLine(how.minutes)
        },
        // It changes under the finger that turns «همیشه خبرم کن» on or off.
        modifier = modifier.semantics { liveRegion = LiveRegionMode.Polite },
    )
}

/** «هر ۱۵ دقیقه نگاه می‌کنیم.», and in hours where they are whole ones. */
@Composable
private fun paceLine(minutes: Int): String {
    val language = screenLanguage()
    return when {
        minutes % 60 != 0 -> brandString(R.string.news_every_minutes, Numerals.format(minutes, language))
        minutes == 60 -> brandString(R.string.news_every_hour)
        else -> brandString(R.string.news_every_hours, Numerals.format(minutes / 60, language))
    }
}

@Composable
private fun FineLine(modifier: Modifier) {
    val t = AppTheme.template
    Row(modifier.semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.xs)) {
        Icon(AppIcons.CheckBold, contentDescription = null, tint = t.tints.mint.ink, modifier = Modifier.size(NewsLayout.check))
        Text(brandString(R.string.news_fine), style = t.type.bodySm.evenLines(), color = t.colors.text2)
    }
}

/** «همیشه خبرم کن» with what it costs, and under it, while the phone may still end the connection, the step that is left. */
@Composable
internal fun AlwaysRows(way: NewsWay, actions: NewsActions, first: Boolean) {
    val on = way.always ?: return
    val tints = AppTheme.template.tints
    val close = LocalSheetClose.current
    SettingsRow(
        brandString(R.string.news_always),
        subtitle = brandString(R.string.news_always_about),
        icon = AppIcons.Bolt,
        tint = tints.sky,
        // What it means is said on a sheet of its own first; off it goes at once.
        end = RowEnd.Switch(on) { chosen ->
            actions.onAlways(chosen)
            if (chosen) close {}
        },
        divider = !first,
        minHeight = SettingsLayout.row,
    )
    Unfolding(on && way.unfinished) {
        SettingsRow(
            brandString(R.string.news_battery_title),
            subtitle = brandString(R.string.news_battery_about),
            icon = PageIcons.Battery,
            tint = tints.sand,
            divider = true,
            minHeight = SettingsLayout.row,
            onClick = {
                actions.onFinish()
                close {}
            },
        )
    }
}

/** On a phone that closes apps by itself: the way to its guide. */
@Composable
internal fun GuideRow(way: NewsWay, actions: NewsActions) {
    val maker = way.maker ?: return
    val close = LocalSheetClose.current
    SettingsRow(
        brandString(R.string.phone_guide),
        subtitle = brandString(R.string.phone_guide_about, brandString(maker)),
        icon = PageIcons.Phone,
        tint = AppTheme.template.tints.mint,
        divider = true,
        minHeight = SettingsLayout.row,
        onClick = {
            actions.onGuide()
            close {}
        },
    )
}

// MARK: - What leads on from it

/** Before «همیشه خبرم کن» is turned on: what it does, and everything it costs. Closed any other way than by its button, it stays off. */
@Composable
internal fun AlwaysSheet(onAgree: () -> Unit, onDismiss: () -> Unit, offered: Boolean = true) {
    val tints = AppTheme.template.tints
    AgreeSheet(R.string.news_always, brandString(R.string.news_always_body), R.string.news_always_on, offered, onAgree, onDismiss) {
        // What it costs is read before it is agreed to: large type on a short phone takes the picture's room.
        if (roomFor(NewsLayout.ALWAYS_LINES)) {
            SpotArt(AppIcons.Bolt, tints.violet, Modifier.padding(bottom = NewsLayout.factsTop), near = AppIcons.Chat, nearTint = tints.sky, far = AppIcons.Phone, farTint = tints.mint)
        }
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(NewsLayout.factGap)) {
            Fact(AppIcons.Bell, tints.sand, R.string.news_always_stays)
            Fact(PageIcons.EyeOff, tints.violet, R.string.news_always_unseen)
            Fact(PageIcons.Battery, tints.mint, R.string.news_always_battery)
        }
    }
}

/** After it: the phone's battery saver may still end the connection; the phone asks about that itself. */
@Composable
internal fun BatterySheet(onAgree: () -> Unit, onDismiss: () -> Unit, offered: Boolean = true) {
    val tints = AppTheme.template.tints
    AgreeSheet(R.string.news_battery_title, brandString(R.string.news_battery_body), R.string.news_battery_open, offered, onAgree, onDismiss) {
        SpotArt(PageIcons.Battery, tints.mint, near = AppIcons.Bolt, nearTint = tints.sand, far = AppIcons.Phone, farTint = tints.violet)
    }
}

/**
 * A sheet with something to agree to. Once it is away, [onAgree]; closed any
 * other way, [onDismiss]. It goes by itself when that is no longer [offered]:
 * the panel took it back while it was being read.
 */
@Composable
private fun AgreeSheet(@StringRes title: Int, body: String, @StringRes action: Int, offered: Boolean, onAgree: () -> Unit, onDismiss: () -> Unit, content: @Composable () -> Unit) {
    var agreed by remember { mutableStateOf(false) }
    AppBottomSheet(onDismissRequest = { if (agreed) onAgree() else onDismiss() }) {
        val close = LocalSheetClose.current
        LaunchedEffect(offered) { if (!offered) close {} }
        SheetBody(
            title = brandString(title),
            body = body,
            action = brandString(action),
            onAction = {
                agreed = true
                close {}
            },
        ) {
            Column(Modifier.fillMaxWidth().padding(vertical = Space.md), horizontalAlignment = Alignment.CenterHorizontally) { content() }
        }
    }
}

/** One thing to know, in a line. */
@Composable
private fun Fact(icon: ImageVector, tint: Tint, @StringRes text: Int) {
    val t = AppTheme.template
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.md)) {
        IconTile(icon, tint, size = NewsLayout.tile)
        Text(brandString(text), style = t.type.body.evenLines(), color = t.colors.text, modifier = Modifier.weight(1f))
    }
}

/** What the owner of a [maker]'s phone does once so that it leaves the app be, in order, and the way there. The sheet stays: the phone's page shows one step of it at a time. */
@Composable
internal fun PhoneGuideSheet(maker: PhoneMaker, @StringRes name: Int, onOpen: () -> Unit, onDismiss: () -> Unit) {
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(
            title = brandString(R.string.phone_guide_title),
            body = brandString(R.string.phone_guide_body, brandString(name)),
            action = brandString(R.string.phone_guide_open),
            onAction = onOpen,
        ) {
            Column(Modifier.fillMaxWidth().padding(vertical = Space.sm), verticalArrangement = Arrangement.spacedBy(NewsLayout.stepGap)) {
                maker.steps.forEachIndexed { index, step -> Step(index + 1, step) }
            }
        }
    }
}

@Composable
private fun Step(number: Int, step: PhoneStep) {
    val t = AppTheme.template
    val tint = t.tints.violet
    Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(Space.md)) {
        Box(Modifier.size(NewsLayout.tile).background(tint.fill, RoundedCornerShape(NewsLayout.tile * 0.34f)), contentAlignment = Alignment.Center) {
            Text(Numerals.format(number, screenLanguage()), style = t.type.bodyStrong, color = tint.ink)
        }
        Column(Modifier.weight(1f).padding(top = NewsLayout.stepTextTop), verticalArrangement = Arrangement.spacedBy(Space.xxs)) {
            Text(brandString(step.words), style = t.type.body.evenLines(), color = t.colors.text)
            if (step.inEnglish != null && screenLanguage() != AppLanguage.EN) {
                val side = if (LocalLayoutDirection.current == LayoutDirection.Rtl) TextAlign.Right else TextAlign.Left
                Text(step.inEnglish, style = t.type.caption.copy(textDirection = TextDirection.Ltr, textAlign = side).evenLines(), color = t.colors.text2)
            }
        }
    }
}

private object NewsLayout {
    val check = 16.dp
    val fineBottom = 6.dp
    val tile = 32.dp
    val factsTop = 20.dp
    val factGap = 12.dp

    /** The height of the sheet before «همیشه خبرم کن», its picture included, in lines of type. */
    const val ALWAYS_LINES = 12
    val stepGap = 16.dp

    /** A step's first line stands level with its number. */
    val stepTextTop = 4.dp
}
