package app.core.feature.auth

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.core.net.toUri
import app.core.R
import app.core.brand.AppBrand
import app.core.i18n.brandString
import app.core.model.Config
import app.core.ui.components.TextAction
import app.core.ui.theme.AppTheme

/** Where «تماس با پشتیبانی» goes: the website's support page, else a mail to the team. */
sealed interface SupportLink {
    /** [email]: the support address, for a phone with no browser to open [url]. */
    data class Page(val url: String, val email: String? = null) : SupportLink

    data class Mail(val address: String) : SupportLink

    fun intent(): Intent = when (this) {
        is Page -> Intent(Intent.ACTION_VIEW, url.toUri())
        is Mail -> Intent(Intent.ACTION_SENDTO, "mailto:$address".toUri())
    }

    companion object {
        /**
         * The brand's support page ([pageUrl], https only); without one, the
         * support address the server's config names, else the brand's
         * ([brandEmail]); null when there is neither. A page carries that
         * address too.
         */
        fun of(
            config: Config?,
            pageUrl: String = AppBrand.Legal.supportUrl,
            brandEmail: String = AppBrand.Legal.supportEmail,
        ): SupportLink? {
            val email = config?.legal?.supportEmail?.trim()?.takeIf { it.isNotEmpty() } ?: brandEmail.trim().takeIf { it.isNotEmpty() }
            pageUrl.trim().takeIf { it.startsWith("https://") }?.let { return Page(it, email) }
            return email?.let(::Mail)
        }
    }
}

/**
 * Opens [link]. A page with no browser to open it writes to its address
 * instead; with no app to write a mail either, the address is copied (the
 * page's own address when it has no other) and [onCopied] says which. False
 * when nothing could open it.
 */
fun openSupport(context: Context, link: SupportLink, onCopied: (String) -> Unit = {}): Boolean {
    fun open(target: SupportLink) = runCatching { context.startActivity(target.intent().addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
    if (open(link)) return true
    val address = when (link) {
        is SupportLink.Page -> link.email
        is SupportLink.Mail -> link.address
    }
    if (link is SupportLink.Page && address != null && open(SupportLink.Mail(address))) return true
    val copied = address ?: (link as SupportLink.Page).url
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(copied, copied))
    onCopied(copied)
    return false
}

/**
 * «تماس با پشتیبانی» under a refusal that only the team can lift (a banned
 * number or phone), centred; nothing without a [link].
 */
@Composable
internal fun ContactSupport(link: SupportLink?, modifier: Modifier = Modifier) {
    if (link == null) return
    val t = AppTheme.template
    val context = LocalContext.current
    var copied by rememberSaveable(link) { mutableStateOf<String?>(null) }
    val copiedText = copied?.let {
        brandString(if (link is SupportLink.Page && it == link.url) R.string.auth_support_page_copied else R.string.help_email_copied, it)
    }
    Column(modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
            TextAction(
                brandString(R.string.auth_contact_support),
                { openSupport(context, link) { address -> copied = address } },
                modifier = Modifier.testTag(CONTACT_SUPPORT_TAG),
            )
        }
        if (copiedText != null) {
            Text(
                copiedText,
                style = t.type.bodySm,
                color = t.colors.text3,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
    }
}

/** The support link from the config the app holds now, for the sign-in pages. */
@Composable
internal fun rememberSupportLink(config: Config?): SupportLink? = remember(config) { SupportLink.of(config) }

const val CONTACT_SUPPORT_TAG = "auth.contactSupport"
