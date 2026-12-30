package app.core.feature.auth

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.core.LocalAppGraph
import app.core.R
import app.core.brand.LocalMarket
import app.core.feature.card.whenAgain
import app.core.feature.onboarding.LineLink
import app.core.feature.onboarding.LinkedLine
import app.core.feature.onboarding.StepOpening
import app.core.feature.onboarding.easesHeight
import app.core.i18n.AppLanguage
import app.core.i18n.Digits
import app.core.i18n.brandString
import app.core.model.OtpChannel
import app.core.ui.components.BandFlag
import app.core.ui.components.HelperLine
import app.core.ui.components.PhoneField
import app.core.ui.components.PrimaryButton
import app.core.ui.components.SecondaryButton
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.delay
import java.time.Instant

// MARK: - Phone number

/**
 * What the number and code pages ask of their model: sign-in's
 * ([AuthViewModel]) or a number change's (Settings).
 */
interface OtpSteps {
    fun phoneChanged(input: String)
    fun countryChanged(country: DialCountry)
    fun sendCode(channel: OtpChannel? = null)
    fun resend(channel: OtpChannel? = null)
    fun codeChanged(input: String)

    /** A code read from the text message: filled in and verified like a typed one. */
    fun codeReceived(code: String)
    fun retryVerify()

    /** Back one page; false when this was the first one. */
    fun back(): Boolean
}

/** Sign-in's number page, with «یا» and «ادامه با گوگل» under it where Google sign-in is offered (the Play build). */
@Composable
internal fun PhoneStep(state: AuthUiState, model: AuthViewModel, language: AppLanguage, support: SupportLink? = null) {
    val activity = LocalActivity.current
    NumberPage(
        otp = state.otp,
        steps = model,
        language = language,
        title = brandString(R.string.auth_phone_title),
        lead = brandString(R.string.auth_phone_body),
        opening = StepOpening(brandString(R.string.auth_phone_kicker), R.drawable.signup_phone),
        onBack = { model.back() },
        support = support,
        alternative = if (!state.googleOffered) {
            null
        } else {
            {
                val t = AppTheme.template
                OrLine()
                SecondaryButton(
                    text = brandString(R.string.auth_continue_google),
                    onClick = { activity?.let(model::signInWithGoogle) },
                    enabled = !state.googleBusy,
                    icon = {
                        if (state.googleBusy) {
                            CircularProgressIndicator(Modifier.size(PhoneLayout.googleLogo), strokeWidth = PhoneLayout.spinnerStroke, color = t.colors.text)
                        } else {
                            Icon(painterResource(R.drawable.ic_sign_in_google), contentDescription = null, tint = Color.Unspecified, modifier = Modifier.size(PhoneLayout.googleLogo))
                        }
                    },
                )
                Column(Modifier.fillMaxWidth().easesHeight()) {
                    state.googleError?.let {
                        HelperLine(googleErrorText(it), Modifier.fillMaxWidth().padding(top = PhoneLayout.errorTop), error = true)
                        if (it == GoogleError.Banned) ContactSupport(support)
                    }
                }
            }
        },
    )
}

/**
 * The number: the title (and [lead] under it, when there is one), the field
 * (country pill, the number left to right, the clear button; no country in
 * an app for one) and «کد رو بفرست». Where there is another way in ([alternative]) the button follows
 * the field, then that; otherwise the button is docked above the keyboard,
 * which comes up at once.
 */
@Composable
internal fun NumberPage(
    otp: OtpState,
    steps: OtpSteps,
    language: AppLanguage,
    title: String,
    onBack: () -> Unit,
    lead: String? = null,
    hero: Boolean = true,
    opening: StepOpening? = null,
    alternative: (@Composable ColumnScope.() -> Unit)? = null,
    /** «تماس با پشتیبانی» under a banned number's refusal ([SendError.Banned]); none when null. */
    support: SupportLink? = null,
) {
    val t = AppTheme.template
    var picking by rememberSaveable { mutableStateOf(false) }
    val home = remember { otp.country }
    // Every number is of the one country the app is for: nothing to choose, and nothing said about it.
    val oneCountry = LocalMarket.current.only != null
    val haptics = rememberHaptics()
    // A refusal that is there when the page is made again was felt before.
    val known = remember { arrayOf(otp.sendError) }
    LaunchedEffect(otp.sendError) {
        val news = otp.sendError != null && otp.sendError != known[0]
        known[0] = otp.sendError
        if (news) haptics(Touch.Refuse)
    }
    val invalidShown = otp.parsed is PhoneParse.Invalid && PhoneNumbers.national(otp.phoneInput).length >= 4
    val numberWrong = invalidShown || otp.sendError == SendError.Invalid || otp.sendError == SendError.NotAllowed
    val wait = if (otp.longWaitUntil == null) otp.sendError.waitLabel(otp.nowMillis) else null
    val message = when {
        // The button counts the wait down: no second clock under the field.
        otp.sendError is SendError.RateLimited && wait != null -> null
        otp.sendError != null -> sendErrorText(otp.sendError, otp)
        invalidShown -> brandString(R.string.auth_error_phone_invalid)
        else -> null
    }
    val docked = alternative == null
    // With the button docked the keyboard comes up with the page, under it.
    val numberFocus = remember { FocusRequester() }
    LaunchedEffect(docked) {
        if (docked) {
            delay(Motion.MEDIUM_MS.toLong())
            runCatching { numberFocus.requestFocus() }
        }
    }
    val send: @Composable () -> Unit = {
        PrimaryButton(
            text = wait ?: brandString(R.string.auth_send_code),
            onClick = { steps.sendCode() },
            enabled = otp.canSend || otp.sending,
            loading = otp.sending,
        )
    }
    AuthPage(
        title = title,
        onBack = onBack,
        hero = hero,
        opening = opening,
        actions = if (docked) ({ send() }) else null,
    ) {
        if (lead != null) {
            Gap(PhoneLayout.leadTop)
            Text(lead, style = t.type.bodySm, color = t.colors.text2)
        }
        Gap(PhoneLayout.fieldTop)
        // What is wrong with it makes its room smoothly: over a keyboard the whole page gives way to it.
        Column(Modifier.fillMaxWidth().easesHeight()) {
            PhoneField(
                value = otp.phoneInput,
                onValueChange = steps::phoneChanged,
                dialCode = if (oneCountry) null else Digits.localize("+${otp.country.dialCode}", language),
                onCountryClick = { picking = true },
                placeholder = if (oneCountry) Digits.localize(home.example, language) else null,
                contentDescription = brandString(R.string.auth_phone_label),
                flag = { CountryFlag(otp.country) },
                error = message,
                errorFrame = numberWrong,
                visualTransformation = PhoneVisualTransformation(otp.country, language),
                keyboardActions = androidx.compose.foundation.text.KeyboardActions(onDone = { steps.sendCode() }),
                fieldModifier = Modifier
                    .focusRequester(numberFocus)
                    .semantics { contentType = ContentType.PhoneNumberNational },
            )
            if (otp.sendError == SendError.Banned) ContactSupport(support)
        }
        if (alternative != null) {
            Gap(PhoneLayout.buttonTop)
            send()
            alternative()
        }
    }
    if (picking) {
        CountryPickerSheet(
            selected = otp.country,
            home = home,
            language = language,
            onPick = {
                steps.countryChanged(it)
                picking = false
            },
            onDismiss = { picking = false },
        )
    }
}

/** «یا» between two hairlines. */
@Composable
private fun OrLine() {
    val t = AppTheme.template
    Row(Modifier.fillMaxWidth().padding(vertical = PhoneLayout.orGap), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneLayout.orSpace)) {
        HorizontalDivider(Modifier.weight(1f), thickness = PhoneLayout.hairline, color = t.colors.line)
        Text(brandString(R.string.auth_or), style = t.type.bodySm, color = t.colors.text3)
        HorizontalDivider(Modifier.weight(1f), thickness = PhoneLayout.hairline, color = t.colors.line)
    }
}

/**
 * The country's flag in the pill: IR's three bands from the template's flag
 * tokens (the design draws it so), any other country's emoji flag.
 */
@Composable
internal fun CountryFlag(country: DialCountry) {
    val t = AppTheme.template
    if (country.iso == "IR") {
        BandFlag(t.colors.flagGreen, t.colors.flagWhite, t.colors.flagRed)
    } else {
        Text(country.flag, style = t.type.labelSm)
    }
}

private object PhoneLayout {
    val leadTop = 8.dp
    val fieldTop = 28.dp
    val buttonTop = 20.dp
    val orGap = 18.dp
    val orSpace = 12.dp
    val googleLogo = 22.dp
    val spinnerStroke = 2.dp
    val hairline = 1.dp
    val errorTop = 8.dp
}

// MARK: - Code

/**
 * The code: the title, one line saying where it went with «ویرایش» in it,
 * the cells, then one line under them: the wait before a new code can be
 * sent, or what went wrong, and one text button («یه کد تازه بفرست»;
 * «دوباره امتحان کن» when the check itself failed; «بهم زنگ بزن» once a
 * text was already sent again, or when texts cannot be delivered).
 */
@Composable
internal fun CodeStep(state: AuthUiState, model: AuthViewModel, language: AppLanguage, onHelp: (() -> Unit)? = null, support: SupportLink? = null) =
    CodePage(state.otp, model, language, success = state.success, opening = StepOpening(brandString(R.string.auth_code_kicker), R.drawable.signup_code), onHelp = onHelp, support = support)

/**
 * The code page of [CodeStep], for any [OtpSteps]; with [success] the cells
 * turn to a right code's colours one after the other. A number another
 * account holds ([CodeError.Taken]) closes the cells and offers another
 * number.
 */
@Composable
internal fun CodePage(
    otp: OtpState,
    steps: OtpSteps,
    language: AppLanguage,
    success: Boolean,
    hero: Boolean = true,
    opening: StepOpening? = null,
    onHelp: (() -> Unit)? = null,
    /** «تماس با پشتیبانی» in place of a new code when the number or phone is banned ([OtpState.banned]). */
    support: SupportLink? = null,
) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    // Going back clears the challenge before this page has slid out: it keeps drawing the last one.
    val last = remember { arrayOfNulls<ActiveChallenge>(1) }
    val challenge = otp.challenge?.also { last[0] = it } ?: last[0] ?: return
    val haptics = rememberHaptics()

    // The text message, read without the SMS permission where the build can (Play's SMS Retriever).
    LaunchedEffect(challenge.id) {
        graph.auth.smsCodes.codes(context.applicationContext, challenge.codeLength).collect { steps.codeReceived(it) }
    }
    LaunchedEffect(success) {
        if (success) haptics(Touch.Success)
    }

    val number = Digits.localize(PhoneNumbers.displayNational(challenge.e164), language)
    val codeError = otp.codeError ?: if (otp.expired) CodeError.Expired else null
    val taken = otp.codeError == CodeError.Taken
    val refused = otp.codeError is CodeError.Wrong || codeError == CodeError.Locked || codeError == CodeError.Expired || taken
    AuthPage(title = brandString(R.string.auth_code_title), onBack = { steps.back() }, hero = hero, opening = opening) {
        Gap(CodeLayout.subTop)
        // «به ۰۹۱۲ ۳۴۵ ۶۷۸۹ فرستادیم. ویرایش»
        LinkedLine(
            brandString(
                if (challenge.channel == OtpChannel.Call) R.string.auth_code_calling else R.string.auth_code_sent_to,
                "\u2066$number\u2069",
            ),
            LineLink(brandString(R.string.auth_code_edit)) { steps.back() },
        )
        Gap(CodeLayout.cellsTop)
        OtpCodeField(
            code = otp.code,
            length = challenge.codeLength,
            onCodeChange = steps::codeChanged,
            language = language,
            label = brandString(R.string.auth_code_label, challenge.codeLength),
            enabled = !otp.expired && !taken,
            // The keyboard stays while the code is checked: a wrong one is typed again at once, a right one leads on to the name.
            held = otp.verifying || success,
            isError = refused,
            isRight = success,
            errorKey = (otp.codeError as? CodeError.Wrong)?.let { otp.lastVerified to it } ?: otp.codeError.takeIf { refused },
            shown = if (otp.code.isEmpty() && otp.codeError is CodeError.Wrong) otp.lastVerified.orEmpty() else otp.code,
            onDone = steps::retryVerify,
        )
        val problem = codeError?.let { codeErrorText(it, otp) } ?: otp.sendError?.let { sendErrorText(it, otp) }
        // A text that cannot be delivered: the call is the way forward.
        val callInstead = challenge.channel != OtpChannel.Call && (otp.sendError == SendError.SmsUnavailable || (problem == null && challenge.resent))
        // What went wrong and its button make their room smoothly; the wait, the check and a right code take the same.
        Column(Modifier.fillMaxWidth().easesHeight()) {
            when {
                // The cells say it themselves; what was under them leaves its room, so nothing moves on the way out.
                success -> SilentLine(Modifier.padding(top = CodeLayout.lineTop))
                otp.verifying -> Box(Modifier.fillMaxWidth().padding(top = CodeLayout.lineTop), contentAlignment = Alignment.Center) {
                    SilentLine()
                    val checking = brandString(R.string.ui_loading)
                    CircularProgressIndicator(
                        Modifier.size(CodeLayout.spinner).semantics {
                            contentDescription = checking
                            liveRegion = LiveRegionMode.Polite
                        },
                        strokeWidth = CodeLayout.spinnerStroke,
                        color = AppTheme.template.colors.text3,
                    )
                }
                problem != null -> {
                    CenteredLine(problem, Modifier.padding(top = CodeLayout.errorTop), error = true)
                    Gap(CodeLayout.actionTop)
                    if (taken) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                            TextAction(brandString(R.string.phone_change_other), { steps.back() })
                        }
                    } else if (otp.banned && support != null) {
                        ContactSupport(support)
                    } else if (codeError == CodeError.Offline || codeError == CodeError.Failed) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                            TextAction(brandString(R.string.action_try_again), steps::retryVerify)
                        }
                    } else {
                        NextCode(otp, steps, call = callInstead, modifier = Modifier.padding(top = CodeLayout.buttonLift))
                    }
                }
                otp.resendInSeconds > 0 -> CenteredLine(resendIn(otp.resendInSeconds, language), Modifier.padding(top = CodeLayout.lineTop))
                else -> {
                    Gap(CodeLayout.lineTop - CodeLayout.buttonLift)
                    NextCode(otp, steps, call = callInstead)
                }
            }
        }
        // «مشکل در ورود؟»: the common questions (signing in among them), before the code has come.
        if (onHelp != null && !success) {
            Gap(CodeLayout.helpTop)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                TextAction(brandString(R.string.auth_trouble), onHelp, kind = TextActionKind.Neutral)
            }
        }
    }
}

/** The one text button under the cells: a new code by text, or a call; the wait while it runs ([modifier] places that line). */
@Composable
private fun NextCode(otp: OtpState, steps: OtpSteps, call: Boolean, modifier: Modifier = Modifier) {
    val language = screenLanguage()
    // The line over it has named the hour.
    if (otp.longWaitUntil != null) return
    if (otp.resendInSeconds > 0) {
        CenteredLine(resendIn(otp.resendInSeconds, language), modifier)
        return
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
        if (call) {
            TextAction(brandString(R.string.auth_call_me), { steps.resend(OtpChannel.Call) }, enabled = otp.canResend)
        } else {
            TextAction(brandString(R.string.auth_new_code), { steps.resend(OtpChannel.Sms) }, enabled = otp.canResend)
        }
    }
}

/**
 * A centred line under the cells. Only an [error] is announced as it comes
 * (a live region); the countdown changes every second and is read when the
 * person moves to it.
 */
@Composable
private fun CenteredLine(text: String, modifier: Modifier = Modifier, error: Boolean = false) {
    val t = AppTheme.template
    Text(
        text,
        style = t.type.bodySm,
        color = if (error) t.colors.error else t.colors.text3,
        textAlign = TextAlign.Center,
        modifier = modifier.fillMaxWidth().then(if (error) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier),
    )
}

/** The room of one [CenteredLine], at any text size, with nothing in it. */
@Composable
private fun SilentLine(modifier: Modifier = Modifier) = CenteredLine(" ", modifier.clearAndSetSemantics {})

private object CodeLayout {
    val subTop = 6.dp
    val cellsTop = 28.dp
    val lineTop = 18.dp
    val errorTop = 16.dp
    val actionTop = 6.dp
    val helpTop = 28.dp
    val spinner = 18.dp
    val spinnerStroke = 2.dp
    /** A 48 dp text button sits this much higher than a line, so its words stay where the line's were. */
    val buttonLift = 13.dp
}

// MARK: - Messages

/** «۰:۴۲» in the screen's digits. */
internal fun clock(seconds: Int, language: AppLanguage): String =
    Digits.localize("%d:%02d".format(java.util.Locale.ROOT, seconds / 60, seconds % 60), language)

@Composable
private fun resendIn(seconds: Int, language: AppLanguage): String = brandString(R.string.auth_resend_in, clock(seconds, language))

/** «ارسال دوباره تا ۰:۴۲» while a refusal's wait runs, else null. */
@Composable
internal fun SendError?.waitLabel(nowMillis: Long): String? {
    val until = (this as? SendError.RateLimited)?.untilMillis ?: return null
    val seconds = ((until - nowMillis + 999) / 1000).toInt()
    if (seconds <= 0) return null
    return resendIn(seconds, screenLanguage())
}

/** «فردا ساعت ۱۴:۳۰»: the end of a wait nobody counts down. */
@Composable
private fun OtpState.longWait(): String? = longWaitUntil?.let { whenAgain(Instant.ofEpochMilli(it), Instant.ofEpochMilli(nowMillis)) }

@Composable
internal fun sendErrorText(error: SendError, otp: OtpState): String = when (error) {
    SendError.Invalid -> brandString(R.string.auth_error_phone_invalid)
    SendError.NotAllowed -> brandString(if (LocalMarket.current.iran) R.string.auth_error_phone_iran else R.string.auth_error_phone_not_allowed)
    SendError.Banned -> brandString(R.string.auth_error_banned)
    // A short wait's time is on the button or the line under the cells, never twice.
    is SendError.RateLimited -> otp.longWait()?.let { brandString(R.string.auth_error_no_code_until, it) } ?: brandString(R.string.auth_error_rate_limited)
    SendError.SmsUnavailable -> brandString(R.string.auth_error_sms_unavailable)
    SendError.Offline -> brandString(R.string.error_offline)
    SendError.Maintenance -> brandString(R.string.maintenance_body)
    SendError.WrongBuild -> brandString(R.string.auth_error_wrong_build)
    SendError.Failed -> brandString(R.string.error_generic)
}

@Composable
internal fun codeErrorText(error: CodeError, otp: OtpState): String = when (error) {
    is CodeError.Wrong -> {
        val left = error.attemptsLeft
        if (left != null && left in 1..3) brandPlural(R.plurals.auth_code_wrong_left, left, left) else brandString(R.string.auth_code_wrong)
    }
    CodeError.Expired -> brandString(R.string.auth_code_expired)
    CodeError.Locked -> brandString(R.string.auth_code_locked)
    CodeError.Banned -> brandString(R.string.auth_error_banned)
    CodeError.Taken -> brandString(R.string.phone_change_taken)
    is CodeError.RateLimited -> otp.longWait()?.let { brandString(R.string.auth_error_no_check_until, it) } ?: brandString(R.string.auth_error_rate_limited)
    CodeError.Offline -> brandString(R.string.error_offline)
    CodeError.Failed -> brandString(R.string.error_generic)
}

@Composable
internal fun googleErrorText(error: GoogleError): String = brandString(
    when (error) {
        GoogleError.NoAccount -> R.string.auth_google_no_account
        GoogleError.Unavailable -> R.string.auth_google_unavailable
        GoogleError.Banned -> R.string.auth_error_banned
        GoogleError.Offline -> R.string.error_offline
        GoogleError.Failed -> R.string.auth_google_failed
    },
)
