package app.core.feature.safety

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.auth.TeamNote
import app.core.feature.support.TeamCard
import app.core.feature.support.pageWash
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.SettingsPatch
import app.core.net.ServerApi
import app.core.ui.components.AppBarTitle
import app.core.ui.components.HelperLine
import app.core.ui.components.PrimaryButton
import app.core.ui.components.PushedAppBar
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SpotArt
import app.core.ui.components.TextAction
import app.core.ui.components.evenLines
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Iran's cyber police: its line for crimes on the net, and its site. */
internal const val CYBER_POLICE_NUMBER = "096380"
internal const val CYBER_POLICE_SITE = "https://www.cyberpolice.ir"

/** The profile's own switch on the threatened page: whether it is hidden, a change on its way, and that the last one did not go. */
data class HideProfile(val hidden: Boolean = false, val saving: Boolean = false, val failed: Boolean = false)

/** Hides the profile with one touch (Settings' «توقف موقت پروفایل»), from the page where it is needed at once. */
class HideProfileModel(private val api: ServerApi, private val onChanged: () -> Unit) : ViewModel() {
    private val _state = MutableStateFlow(HideProfile())
    val state: StateFlow<HideProfile> = _state.asStateFlow()

    /** A change was asked for: an account read that left before it does not count any more. */
    private var asked = false

    init {
        viewModelScope.launch {
            // What the phone knows first: the switch does not jump when the server says the same.
            runCatchingUnlessCancelled { api.cachedMe() ?: api.me().value }.onSuccess { me ->
                if (!asked) _state.value = HideProfile(hidden = me.profile?.settings?.snoozed == true)
            }
        }
    }

    fun set(hidden: Boolean) {
        if (_state.value.saving) return
        asked = true
        _state.update { it.copy(saving = true, failed = false) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.updateSettings(SettingsPatch(snoozed = hidden)) }
                .onSuccess { saved ->
                    _state.value = HideProfile(hidden = saved.snoozed)
                    onChanged()
                }
                .onFailure { _state.update { it.copy(saving = false, failed = true) } }
        }
    }
}

/**
 * «اگه کسی تهدیدت کرد»: for someone being blackmailed. First that they are
 * not alone, and the team; then what to do, five steps in order, two of
 * them done right here (hide the profile, call the cyber police); and the
 * promise that keeps people from writing for help said out loud: nobody
 * tells their family.
 */
@Composable
fun ThreatenedScreen(
    profile: HideProfile,
    onBack: () -> Unit,
    onSupport: () -> Unit,
    onHide: (Boolean) -> Unit,
    onCall: () -> Unit,
    onSite: () -> Unit,
) {
    val t = AppTheme.template
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val scroll = rememberScrollState()
    Column(Modifier.fillMaxSize().background(t.colors.bg).pageWash(t.tints.rose).testTag(THREATENED_SCREEN_TAG)) {
        PushedAppBar(onBack = onBack, clear = true, under = { scroll.value > 0 }) { AppBarTitle(brandString(R.string.threat_title)) }
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(scroll)
                .padding(start = Space.gutter, end = Space.gutter, top = SafetyLayout.top, bottom = bottom + Space.xl),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            SpotArt(AppIcons.Shield, t.tints.mint, near = AppIcons.Heart, far = AppIcons.Lock, height = ThreatLayout.art)
            Text(
                brandString(R.string.threat_hero),
                style = t.type.h1.evenLines(),
                color = t.colors.text,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = ThreatLayout.underArt).semantics { heading() },
            )
            Text(
                brandString(R.string.threat_hero_line),
                style = t.type.body.evenLines(),
                color = t.colors.text2,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = ThreatLayout.underTitle).widthIn(max = ThreatLayout.words),
            )
            TeamCard(
                title = brandString(R.string.threat_team_title),
                line = brandString(R.string.threat_team_line),
                action = brandString(R.string.settings_support_contact),
                onAction = onSupport,
                modifier = Modifier.padding(top = SafetyLayout.section),
            )
            Steps(profile, onHide, onCall, onSite, Modifier.padding(top = SafetyLayout.gap))
            TeamNote(
                label = brandString(R.string.threat_promise),
                words = brandString(R.string.threat_promise_line),
                icon = AppIcons.Lock,
                tint = t.tints.mint,
                modifier = Modifier.padding(top = SafetyLayout.gap),
            )
        }
    }
}

@Composable
private fun Steps(profile: HideProfile, onHide: (Boolean) -> Unit, onCall: () -> Unit, onSite: () -> Unit, modifier: Modifier = Modifier) {
    val language = screenLanguage()
    Column(modifier.fillMaxWidth().templateCard(RoundedCornerShape(AppTheme.template.radii.card)).padding(start = Space.lg, end = Space.lg, top = ThreatLayout.stepsPad)) {
        Step(1, R.string.threat_pay_title, R.string.threat_pay_line)
        Step(2, R.string.threat_keep_title, R.string.threat_keep_line)
        Step(3, R.string.threat_report_title, R.string.threat_report_line)
        Step(4, R.string.threat_hide_title, R.string.threat_hide_line) { HideButton(profile, onHide) }
        Step(5, R.string.threat_police_title, R.string.threat_police_line, last = true) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.sm)) {
                val number = "\u2066${Numerals.digits(CYBER_POLICE_NUMBER, language)}\u2069"
                PrimaryButton(brandString(R.string.threat_police_call, number), onCall, small = true, fullWidth = false)
                SecondaryButton(brandString(R.string.threat_police_site), onSite, small = true, fullWidth = false)
            }
        }
    }
}

/** One step on the thread: its number, what to do, why, and what does it from here ([act]). */
@Composable
private fun Step(number: Int, title: Int, line: Int, last: Boolean = false, act: (@Composable () -> Unit)? = null) {
    val t = AppTheme.template
    val thread = t.colors.lineStrong
    Row(
        Modifier
            .fillMaxWidth()
            .drawBehind {
                if (last) return@drawBehind
                val x = if (layoutDirection == LayoutDirection.Rtl) size.width - ThreatLayout.number.toPx() / 2f else ThreatLayout.number.toPx() / 2f
                drawLine(thread, Offset(x, (ThreatLayout.number + ThreatLayout.threadGap).toPx()), Offset(x, size.height - ThreatLayout.threadGap.toPx()), ThreatLayout.thread.toPx(), StrokeCap.Round)
            }
            .padding(bottom = ThreatLayout.stepGap),
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Box(Modifier.size(ThreatLayout.number).background(t.tints.violet.fill, CircleShape), contentAlignment = Alignment.Center) {
            Text(Numerals.format(number, screenLanguage()), style = t.type.label, color = t.tints.violet.ink)
        }
        Column(Modifier.weight(1f)) {
            Text(brandString(title), style = t.type.h3.evenLines(), color = t.colors.text, modifier = Modifier.padding(top = ThreatLayout.stepTitleTop))
            Text(brandString(line), style = t.type.body.evenLines(), color = t.colors.text2, modifier = Modifier.padding(top = ThreatLayout.stepLineTop))
            if (act != null) Column(Modifier.padding(top = ThreatLayout.stepActTop), verticalArrangement = Arrangement.spacedBy(Space.xs)) { act() }
        }
    }
}

/** «همین حالا پنهانش کن», then that it is, with the way back beside it. */
@Composable
private fun HideButton(profile: HideProfile, onHide: (Boolean) -> Unit) {
    val t = AppTheme.template
    if (!profile.hidden) {
        PrimaryButton(brandString(R.string.threat_hide), { onHide(true) }, small = true, fullWidth = false, loading = profile.saving)
    } else {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.md), verticalArrangement = Arrangement.Center) {
            Row(
                Modifier
                    .heightIn(min = Space.minTouch)
                    .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(ThreatLayout.doneGap),
            ) {
                Icon(AppIcons.CheckBold, contentDescription = null, tint = t.tints.mint.ink, modifier = Modifier.size(ThreatLayout.done))
                Text(brandString(R.string.threat_hidden), style = t.type.bodyStrong.evenLines(), color = t.tints.mint.ink)
            }
            TextAction(brandString(R.string.threat_show_again), { onHide(false) }, style = t.type.label, enabled = !profile.saving)
        }
    }
    if (profile.failed) HelperLine(brandString(R.string.error_generic), error = true)
}

internal const val THREATENED_SCREEN_TAG = "safety.threatened.screen"

/** The threatened page on the design's phone (dp). */
private object ThreatLayout {
    val art = 132.dp
    val underArt = 12.dp
    val underTitle = 6.dp
    val words = 320.dp
    val stepsPad = 18.dp
    val number = 32.dp
    val thread = 2.dp
    val threadGap = 6.dp
    val stepGap = 22.dp
    val stepTitleTop = 4.dp
    val stepLineTop = 2.dp
    val stepActTop = 12.dp
    val done = 18.dp
    val doneGap = 6.dp
}
