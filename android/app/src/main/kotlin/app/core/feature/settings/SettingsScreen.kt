package app.core.feature.settings

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.BuildConfig
import app.core.LocalAppGraph
import app.core.R
import app.core.brand.AppBrand
import app.core.brand.LocalMarket
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.feature.auth.PhoneNumbers
import app.core.feature.card.UnitChoice
import app.core.feature.chat.listTime
import app.core.feature.chat.rememberChatClock
import app.core.feature.home.planDateLine
import app.core.feature.home.planValue
import app.core.feature.onboarding.CoarseLocation
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.RestoreNotice
import app.core.feature.paywall.isError
import app.core.feature.paywall.message
import app.core.feature.referral.InviteCodeRow
import app.core.i18n.AppLanguage
import app.core.i18n.AppLocales
import app.core.i18n.Digits
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.AccountLocation
import app.core.model.PlanKey
import app.core.model.UiConfig
import app.core.push.OpenTarget
import app.core.store.ExternalSignIn
import app.core.store.RatingOutcome
import app.core.store.UpdateCheck
import app.core.store.UpdateMode
import app.core.ui.components.AppDialog
import app.core.ui.components.AppSnackbar
import app.core.ui.components.LocalSheetSnackbar
import app.core.ui.components.RowEnd
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.components.TabTitle
import app.core.ui.components.ToTopOnTabAgain
import app.core.ui.components.evenLines
import app.core.ui.components.listBottomPadding
import app.core.ui.components.shownChoice
import app.core.ui.components.snackbarBottomPadding
import app.core.ui.components.tabTopInsets
import app.core.ui.components.templateName
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

/** The screens Settings opens over the tabs; a row whose screen is null is left out. */
class SettingsLinks(
    val onDelete: () -> Unit,
    val onSupport: () -> Unit = {},
    val onSafety: () -> Unit = {},
    val onPhone: (() -> Unit)? = null,
    val onReports: (() -> Unit)? = null,
    val onHidden: (() -> Unit)? = null,
    val onBlocked: (() -> Unit)? = null,
    val onStanding: (() -> Unit)? = null,
    val onQuestions: (() -> Unit)? = null,
)

/** The sheet open over Settings, kept across a configuration change. */
private enum class SettingsSheet { Template, Language, Location, Units, HomeCity, TravelCity, Notifications, Privacy, Account, Devices, Help, Legal, Licences }

/**
 * Settings (m18), the last tab. First the person ([PersonCard]: the photo,
 * the name, the number, the plan; the way to the profile), then groups of
 * rows: «قالب» (with the stored choice), «زبان» (with the language), «موقعیت»
 * (the city, or the trip's), «واحدها» (automatic, kilometres or miles),
 * «اعلان‌ها» («خاموش» while the phone keeps them away), «حریم خصوصی و
 * ایمنی»; «حساب», «اشتراک» (with the plan), «بازیابی خریدها»
 * ([RestorePurchasesRow]) and, while one may still be given, «کد دعوت داری؟»
 * ([InviteCodeRow]); «کمک و پشتیبانی», «قوانین و حریم خصوصی»;
 * last and quiet «خروج از حساب» and «حذف حساب»; under them the brand's own
 * pages elsewhere, where the panel names any ([BrandPages]), and the version. Each
 * row has its icon on a tile of its own tint, and opens a sheet (or the
 * plans, or [SettingsLinks.onDelete]). The title stays small at the top once
 * it has scrolled away ([ScrolledTitle]).
 */
@Composable
fun SettingsRoute(links: SettingsLinks) {
    val snackbar = remember { SnackbarHostState() }
    CompositionLocalProvider(LocalSheetSnackbar provides snackbar) { SettingsPage(links, snackbar) }
}

@Composable
private fun SettingsPage(links: SettingsLinks, snackbar: SnackbarHostState) {
    val onDelete = links.onDelete
    val onSupport = links.onSupport
    val onSafety = links.onSafety
    val onPhone = links.onPhone
    val onReports = links.onReports
    val onBlocked = links.onBlocked
    val onStanding = links.onStanding
    val onQuestions = links.onQuestions
    val graph = LocalAppGraph.current
    val model: SettingsModel = viewModel(
        factory = viewModelFactory {
            initializer {
                SettingsModel(
                    graph.api,
                    graph.auth,
                    graph.clock,
                    graph.preferences::signedInAs,
                    graph.offersConsent,
                    onPlaceChanged = { graph.deck.filtersChanged() },
                    onSnoozeChanged = { graph.deck.filtersChanged() },
                    phone = graph.preferences::phone,
                    restore = { graph.purchases.restore(manual = true) },
                )
            }
        },
    )
    val state by model.state.collectAsStateWithLifecycle()
    // Each time the tab comes to the front (back from the number change, too).
    LaunchedEffect(model) { model.opened() }
    val googleModel: GoogleLinkModel = viewModel { GoogleLinkModel(graph.api, if (AppBrand.supportsGoogleSignIn) graph.auth.externalSignIn else ExternalSignIn.None) }
    val devicesModel: DevicesModel = viewModel { DevicesModel(graph.api) }
    val devices by devicesModel.state.collectAsStateWithLifecycle()
    val google by googleModel.state.collectAsStateWithLifecycle()
    val googleText = google.message?.let { brandString(it.text) }
    val place by model.place.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()
    val entitlements by graph.entitlements.entitlements.collectAsStateWithLifecycle()
    val templates by graph.templates.state.collectAsStateWithLifecycle()
    val drawnTemplate by graph.templates.effective.collectAsStateWithLifecycle()
    val supportUnread by graph.support.unread.collectAsStateWithLifecycle()
    val unitChoice by graph.unitChoice.collectAsStateWithLifecycle()
    LaunchedEffect(graph) { graph.entitlements.ensure() }
    val paywall = LocalPaywall.current
    val activity = LocalActivity.current
    val context = LocalContext.current
    val uri = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    var sheet by rememberSaveable { mutableStateOf<SettingsSheet?>(null) }
    var confirmSignOut by rememberSaveable { mutableStateOf<Boolean?>(null) }
    // What the open place sheet has come to: the city is kept, or the phone cannot tell and it is picked by hand. It leaves first.
    var placeSaved by remember { mutableStateOf(false) }
    var pickByHand by remember { mutableStateOf(false) }
    val language = screenLanguage()
    // Notices are shown in the screen's language; a resource read once per event.
    val notices = rememberNotices()
    LaunchedEffect(model) {
        model.events.collect { event ->
            when (event) {
                is SettingsEvent.Notice -> snackbar.showSnackbar(notices(event.text))
                is SettingsEvent.Open -> runCatching { uri.openUri(event.url) }
                is SettingsEvent.NeedsPlan -> paywall.plans(event.entry)
                SettingsEvent.PlaceSaved -> placeSaved = sheet == SettingsSheet.HomeCity || sheet == SettingsSheet.TravelCity
                SettingsEvent.PickCity -> if (sheet == SettingsSheet.Location) {
                    pickByHand = true
                } else {
                    model.place.clearSearch()
                    sheet = SettingsSheet.HomeCity
                }
            }
        }
    }

    val t = AppTheme.template
    val scroll = rememberScrollState()
    ToTopOnTabAgain { scroll.animateScrollTo(0) }
    val offered = (templates.ui ?: UiConfig.Default).templates
    val planName = planValue(entitlements, config?.planNames.orEmpty())
    Box(Modifier.fillMaxSize().background(t.colors.bg)) {
        Column(Modifier.fillMaxSize()) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .verticalScroll(scroll)
                    .tabTopInsets()
                    .padding(start = Space.gutter, end = Space.gutter, bottom = listBottomPadding),
                verticalArrangement = Arrangement.spacedBy(SettingsLayout.groupGap),
            ) {
                TabTitle(brandString(R.string.settings_title))
                PersonCard(
                    profile = state.me?.profile,
                    signIn = state.signedInAs?.let { signInLabel(it, language) },
                    plan = planName,
                    paid = entitlements?.let { PlanKey.isPaid(it.plan) } == true,
                    onOpen = { graph.push.links.open(OpenTarget.InApp(PROFILE_EDITOR)) },
                    unread = state.unread,
                    onRetry = model::load,
                )
                SettingsGroup {
                    SettingsRow(
                        brandString(R.string.settings_template),
                        icon = PageIcons.Palette,
                        tint = t.tints.violet,
                        value = brandString(if (templates.followsPhone) R.string.settings_template_phone else templateName(shownChoice(templates.choice, offered))),
                        minHeight = SettingsLayout.row,
                        onClick = { sheet = SettingsSheet.Template },
                    )
                    // Nothing to choose in a brand with one language.
                    val languages = AppLocales.offered.size > 1
                    if (languages) {
                        SettingsRow(
                            brandString(R.string.settings_language),
                            icon = AppIcons.Globe,
                            tint = t.tints.sky,
                            value = brandString(AppLocales.current(context).nameRes()),
                            divider = true,
                            minHeight = SettingsLayout.row,
                            onClick = { sheet = SettingsSheet.Language },
                        )
                    }
                    SettingsRow(
                        brandString(R.string.settings_location),
                        icon = AppIcons.Pin,
                        tint = t.tints.mint,
                        value = placeValue(place.location),
                        divider = true,
                        minHeight = SettingsLayout.row,
                        onClick = {
                            model.ensureLoaded()
                            sheet = SettingsSheet.Location
                        },
                    )
                    // One market measures one way; a choice made before stays reachable.
                    if ((languages && LocalMarket.current.only == null) || unitChoice != UnitChoice.Auto) {
                        SettingsRow(
                            brandString(R.string.settings_units),
                            icon = AppIcons.Height,
                            tint = t.tints.sand,
                            value = brandString(unitsValue(unitChoice)),
                            divider = true,
                            minHeight = SettingsLayout.row,
                            onClick = { sheet = SettingsSheet.Units },
                        )
                    }
                    val silent = brandString(R.string.news_off).takeIf { notificationsBlocked() }
                    SettingsRow(brandString(R.string.settings_notifications), icon = AppIcons.Bell, tint = t.tints.rose, value = silent, divider = true, minHeight = SettingsLayout.row, onClick = {
                        model.ensureLoaded()
                        sheet = SettingsSheet.Notifications
                    })
                    SettingsRow(brandString(R.string.settings_privacy), icon = AppIcons.Shield, tint = t.tints.sky, divider = true, minHeight = SettingsLayout.row, onClick = {
                        model.ensureLoaded()
                        sheet = SettingsSheet.Privacy
                    })
                }
                SettingsGroup {
                    SettingsRow(
                        brandString(R.string.settings_account),
                        icon = AppIcons.Profile,
                        tint = t.tints.violet,
                        minHeight = SettingsLayout.row,
                        onClick = { sheet = SettingsSheet.Account },
                    )
                    SettingsRow(
                        brandString(R.string.me_plan),
                        icon = AppIcons.Crown,
                        tint = t.tints.sand,
                        subtitle = planDateLine(entitlements),
                        value = planName,
                        divider = true,
                        minHeight = SettingsLayout.row,
                        onClick = { paywall.plans(PaywallEntry.GENERAL) },
                    )
                    RestorePurchasesRow(state.restoring, state.restoreNotice, onRestore = model::restorePurchases)
                    InviteCodeRow()
                }
                SettingsGroup {
                    SettingsRow(
                        brandString(R.string.settings_help),
                        icon = PageIcons.Question,
                        tint = t.tints.sky,
                        minHeight = SettingsLayout.row,
                        // An answer from support not seen yet.
                        dot = if (supportUnread) brandString(R.string.support_unread) else null,
                        onClick = { sheet = SettingsSheet.Help },
                    )
                    SettingsRow(brandString(R.string.settings_legal), icon = PageIcons.Paper, tint = t.tints.mint, divider = true, minHeight = SettingsLayout.row, onClick = { sheet = SettingsSheet.Legal })
                }
                // Last and quiet: grey tiles, and red only in the words of what cannot be undone.
                val quiet = Tint(t.colors.surface3, t.colors.text2)
                SettingsGroup {
                    SettingsRow(brandString(R.string.action_sign_out), icon = AppIcons.SignOut, tint = quiet, end = RowEnd.None, minHeight = SettingsLayout.row, onClick = { confirmSignOut = false })
                    SettingsRow(brandString(R.string.settings_delete), icon = AppIcons.Trash, tint = quiet, end = RowEnd.None, danger = true, divider = true, minHeight = SettingsLayout.row, onClick = onDelete)
                }
                BrandPages(rememberControl(AppControls.BrandLinks), onOpen = { address -> runCatching { uri.openUri(address) } })
                Text(
                    brandString(R.string.settings_version, versionLabel(BuildConfig.VERSION_NAME, language)),
                    style = t.type.caption,
                    color = t.colors.text3,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().padding(top = SettingsLayout.versionTop),
                )
            }
        }
        ScrolledTitle(brandString(R.string.settings_title), scroll)
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(start = Space.gutter, end = Space.gutter, bottom = snackbarBottomPadding)) { data -> AppSnackbar(data.visuals.message) }
    }

    val ratingUnavailable = brandString(R.string.rating_unavailable)
    val upToDate = brandString(R.string.update_up_to_date)
    val updateFailed = brandString(R.string.update_check_failed)
    // Play reports the update flow's result here; the next check shows the state.
    val updateLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) {}
    // Notifications switched on while the phone does not allow them (Android 13+): ask it too. What it answers outlives Settings.
    val askNotifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (allowed) graph.appScope.launch { graph.push.allowed() }
    }
    val close = { sheet = null }
    // The phone's position for «موقعیتم رو پیدا کن»: undispatched, so the row shows the wait on this very tap; leaving
    // the screen ends the request.
    val locate: () -> Unit = {
        scope.launch(start = CoroutineStart.UNDISPATCHED) { model.place.locate { CoarseLocation.current(context.applicationContext) } }
    }
    val askLocation = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) locate() else model.place.couldNotLocate()
    }
    val travelIncluded = entitlements?.features?.travelMode == true
    val clock = rememberChatClock()
    when (sheet) {
        SettingsSheet.Template -> TemplateSheet(templates.choice, offered, drawnTemplate, onDismiss = close, onChoose = graph.templates::setChoice)
        SettingsSheet.Units -> UnitsSheet(unitChoice, onDismiss = close, onChoose = graph::chooseUnits)
        SettingsSheet.Language -> LanguageSheet(AppLocales.chosen(context), onDismiss = close) { choice -> activity?.let { AppLocales.choose(it, choice) } }
        SettingsSheet.Location -> LocationSheet(
            place,
            until = { at -> clock.day(clock.date(at), clock.date(graph.clock.now())) },
            onDismiss = close,
            onUseLocation = {
                if (CoarseLocation.permitted(context)) locate() else askLocation.launch(Manifest.permission.ACCESS_COARSE_LOCATION)
            },
            byHand = pickByHand,
            onPickCity = {
                pickByHand = false
                model.place.clearSearch()
                sheet = SettingsSheet.HomeCity
            },
            onTravel = {
                if (travelIncluded) {
                    model.place.clearSearch()
                    sheet = SettingsSheet.TravelCity
                } else {
                    paywall.plans(PaywallEntry.TRAVEL)
                }
            },
            onEndTravel = model.place::endTravel,
        )
        SettingsSheet.HomeCity, SettingsSheet.TravelCity -> {
            val travel = sheet == SettingsSheet.TravelCity
            PlaceCitySheet(
                place,
                travel = travel,
                saved = placeSaved,
                onDismiss = {
                    placeSaved = false
                    sheet = SettingsSheet.Location
                },
                onSearch = model.place::search,
            ) { city, days -> if (travel) model.place.startTravel(city, days) else model.place.setHome(city) }
        }
        SettingsSheet.Notifications -> {
            val askIfBlocked = {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                ) {
                    askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
            }
            NotificationSettings(
                state.notifications,
                loaded = state.loaded,
                onDismiss = close,
                onOffers = { on ->
                    if (on) askIfBlocked()
                    model.setOffers(on)
                },
            ) { patch ->
                if (listOf(patch.matches, patch.likes, patch.messages, patch.calls).any { it == true }) askIfBlocked()
                model.setNotifications(patch)
            }
        }
        SettingsSheet.Privacy -> PrivacySheet(
            state.settings,
            loaded = state.loaded,
            incognitoIncluded = entitlements?.features?.incognito == true,
            onDismiss = close,
            onHidden = links.onHidden,
            onBlocked = onBlocked,
            onStanding = onStanding,
        ) { patch ->
            if (patch.incognito == true && entitlements?.features?.incognito != true) {
                paywall.plans(PaywallEntry.INCOGNITO)
            } else {
                model.setPrivacy(patch)
            }
        }
        SettingsSheet.Account -> AccountSheet(
            phone = state.phone,
            google = google.methods?.google,
            onGoogle = if (googleModel.offered) {
                { activity?.let(googleModel::tapped) }
            } else {
                null
            },
            onPhone = onPhone,
            googleNote = googleText,
            exporting = state.exporting,
            onDismiss = {
                googleModel.messageShown()
                close()
            },
            onExport = model::export,
            onDevices = { sheet = SettingsSheet.Devices },
            onSignOutEverywhere = { confirmSignOut = true },
        )
        SettingsSheet.Devices -> {
            val now = graph.clock.now()
            DevicesSheet(
                devices,
                lastUsed = { at -> listTime(clock, at, clock.date(now), now) },
                onDismiss = close,
                onRetry = devicesModel::read,
                onSignOut = devicesModel::ask,
            )
        }
        SettingsSheet.Help -> HelpSheet(
            supportEmail = config?.legal?.supportEmail?.takeIf { it.isNotBlank() } ?: AppBrand.Legal.supportEmail,
            supportUnread = supportUnread,
            onSupport = onSupport,
            onSafety = onSafety,
            onReports = onReports,
            onQuestions = onQuestions,
            onDismiss = close,
            onEmail = { email ->
                val intent = Intent(Intent.ACTION_SENDTO, "mailto:$email".toUri())
                runCatching { activity?.startActivity(intent) }
            },
            onRate = {
                val host = activity
                if (host != null) {
                    scope.launch {
                        if (graph.store.rating.requestRating(host) is RatingOutcome.Unavailable) snackbar.showSnackbar(ratingUnavailable)
                    }
                }
            },
            onUpdates = {
                val host = activity
                if (host != null) {
                    scope.launch {
                        val store = graph.store
                        when (val check = store.updates.check()) {
                            UpdateCheck.UpToDate -> snackbar.showSnackbar(upToDate)
                            // Immediate only: the flexible flow's "restart to install" step is not built.
                            is UpdateCheck.Available ->
                                if (!(check.immediateAllowed && store.updates.start(host, updateLauncher, check, UpdateMode.IMMEDIATE))) {
                                    if (!store.info.openAppPage(host)) snackbar.showSnackbar(updateFailed)
                                }
                            // Cafe Bazaar: its app page is where updates are.
                            is UpdateCheck.Unsupported -> if (!store.info.openAppPage(host)) snackbar.showSnackbar(updateFailed)
                            is UpdateCheck.Failed -> snackbar.showSnackbar(updateFailed)
                        }
                    }
                }
            },
        )
        SettingsSheet.Legal -> {
            val legal = config?.legal
            LegalSheet(
                termsUrl = legal?.termsUrl?.takeIf { it.isNotBlank() } ?: AppBrand.Legal.termsUrl,
                privacyUrl = legal?.privacyUrl?.takeIf { it.isNotBlank() } ?: AppBrand.Legal.privacyUrl,
                guidelinesUrl = legal?.guidelinesUrl?.takeIf { it.isNotBlank() } ?: AppBrand.Legal.guidelinesUrl,
                onDismiss = close,
                onOpen = { url -> runCatching { uri.openUri(url) } },
                onLicences = { sheet = SettingsSheet.Licences },
                crashReports = config?.crashReports?.enabled == true,
            )
        }
        SettingsSheet.Licences -> LicencesSheet(onDismiss = close)
        null -> Unit
    }

    LaunchedEffect(sheet) { if (sheet == SettingsSheet.Account) googleModel.read() }
    LaunchedEffect(sheet) { if (sheet == SettingsSheet.Devices) devicesModel.read() }
    // With the Account sheet open the note is drawn in the sheet (it covers
    // the snackbar) and cleared when the sheet closes; otherwise it is
    // cleared at once and shown from the screen's scope: clearing it ends
    // this effect, which must not take the snackbar with it.
    LaunchedEffect(googleText, sheet) {
        if (googleText != null && sheet != SettingsSheet.Account) {
            googleModel.messageShown()
            scope.launch { snackbar.showSnackbar(googleText) }
        }
    }
    if (google.confirmUnlink) {
        AppDialog(
            title = brandString(R.string.google_unlink_title),
            body = brandString(R.string.google_unlink_body),
            confirm = brandString(R.string.google_unlink_confirm),
            onConfirm = googleModel::unlink,
            dismiss = brandString(R.string.google_unlink_keep),
            onDismiss = googleModel::cancelUnlink,
        )
    }

    devices.asking?.let { device ->
        AppDialog(
            title = brandString(R.string.devices_confirm_title, deviceName(device)),
            body = brandString(R.string.devices_confirm_body),
            confirm = brandString(R.string.devices_sign_out),
            onConfirm = devicesModel::signOut,
            dismiss = brandString(R.string.devices_keep),
            onDismiss = devicesModel::keep,
            destructive = false,
        )
    }

    confirmSignOut?.let { everywhere ->
        AppDialog(
            title = brandString(if (everywhere) R.string.settings_sign_out_all_title else R.string.dialog_sign_out_title),
            body = null,
            confirm = brandString(R.string.dialog_sign_out_confirm),
            onConfirm = {
                confirmSignOut = null
                model.signOut(everywhere)
            },
            dismiss = brandString(R.string.dialog_sign_out_stay),
            onDismiss = { confirmSignOut = null },
            // Signing out loses nothing: the confirming word in the ordinary ink, red only for deleting.
            destructive = false,
        )
    }
}

/**
 * «بازیابی خریدها», under the plan: the paywall's restore. The paywall's
 * line goes under the row while it asks and once it answered (in `--error`
 * when something went wrong), as a text of its own outside the row's tap
 * target, so TalkBack reads it out as it changes; the row waits while one
 * is on its way.
 */
@Composable
internal fun RestorePurchasesRow(restoring: Boolean, notice: RestoreNotice?, onRestore: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val line = when {
        restoring -> brandString(R.string.paywall_restoring)
        notice != null -> brandString(notice.message(), brandString(R.string.store_name))
        else -> null
    }
    val error = !restoring && notice?.isError == true
    Column(modifier.fillMaxWidth()) {
        SettingsRow(
            brandString(R.string.settings_restore_purchases),
            icon = AppIcons.Rotate,
            tint = t.tints.mint,
            end = RowEnd.None,
            divider = true,
            minHeight = SettingsLayout.row,
            enabled = !restoring,
            onClick = onRestore,
        )
        if (line != null) {
            Text(
                line,
                style = t.type.bodySm.evenLines(),
                color = if (error) t.colors.error else t.colors.text3,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = SettingsLayout.words, bottom = SettingsLayout.restoreLineBottom)
                    .semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
    }
}

/** The «موقعیت» row's value: the trip's city while one runs, else the home city. */
@Composable
private fun placeValue(location: AccountLocation?): String? {
    val travel = location?.travel
    return if (travel != null) brandString(R.string.settings_location_travel_value, travel.city.name) else location?.city?.name
}

/** A string resource by id, in the screen's language, for notices raised outside composition. */
@Composable
private fun rememberNotices(): (Int) -> String {
    val resources = androidx.compose.ui.platform.LocalResources.current
    val name = app.core.i18n.LocalAppName.current
    val overrides = app.core.i18n.LocalTextOverrides.current
    return remember(resources, name, overrides) { { id: Int -> resources.brandString(id, overrides = overrides, appName = name) } }
}

/**
 * What the account was signed in with, as the Account row shows it: a
 * number as its holder writes it at home in the screen's digits
 * («۰۹۱۲ ۳۴۵ ۶۷۸۹»), an address as it is; both kept left to right inside a
 * right-to-left line.
 */
fun signInLabel(identity: String, language: AppLanguage): String {
    val shown = if (identity.startsWith("+")) Digits.localize(PhoneNumbers.displayNational(identity), language) else identity
    return LTR_ISOLATE + shown + POP_ISOLATE
}

private const val LTR_ISOLATE = "\u2066"
private const val POP_ISOLATE = "\u2069"

/**
 * The version as the screen's language writes numbers: Persian digits with
 * «٫» between the parts in Persian («۱٫۰٫۰»), the build's own text otherwise.
 */
fun versionLabel(versionName: String, language: AppLanguage): String =
    if (language == AppLanguage.FA) Numerals.digits(versionName, language).replace('.', '٫') else versionName

@StringRes
internal fun AppLanguage.nameRes(): Int = when (this) {
    AppLanguage.EN -> R.string.language_en
    AppLanguage.FA -> R.string.language_fa
    AppLanguage.TR -> R.string.language_tr
}

/** The path the profile's editor opens at (`CampaignLink`), as a link in the app does. */
private const val PROFILE_EDITOR = "/profile/edit"

/** Settings on the design's phone (dp). */
internal object SettingsLayout {
    val groupGap = 12.dp
    val row = 56.dp

    /** Where a row's words begin, after its icon's tile. */
    val words = 44.dp
    val versionTop = 2.dp
    val pickerTop = 8.dp
    val noteBottom = 8.dp
    /** Under the restore's line, before the group's next row. */
    val restoreLineBottom = 10.dp
}
