package app.core.feature.auth

import app.core.model.OtpChannel

/** For a test that draws sign-in's pages from a state of its own: nothing they ask of their model happens. */
internal object NoOtpSteps : OtpSteps {
    override fun phoneChanged(input: String) = Unit
    override fun countryChanged(country: DialCountry) = Unit
    override fun sendCode(channel: OtpChannel?) = Unit
    override fun resend(channel: OtpChannel?) = Unit
    override fun codeChanged(input: String) = Unit
    override fun codeReceived(code: String) = Unit
    override fun retryVerify() = Unit
    override fun back(): Boolean = true
}
