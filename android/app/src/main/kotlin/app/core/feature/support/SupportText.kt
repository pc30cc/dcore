package app.core.feature.support

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import app.core.R
import app.core.i18n.brandString
import app.core.model.CatalogEntry
import app.core.model.TicketStatus

/**
 * The topics a request can be about, as the server's code table names them,
 * in its order: what the app offers when the configuration lists none.
 */
internal val SUPPORT_CATEGORY_KEYS = listOf("account", "billing", "safety", "bug", "privacy", "feedback", "other")

/** The topic that suggests reporting the person instead. */
internal const val SAFETY_CATEGORY = "safety"

/** The app's own words for a topic, when the configuration has none for it. */
@StringRes
internal fun supportCategoryRes(key: String): Int? = when (key) {
    "account" -> R.string.support_category_account
    "billing" -> R.string.support_category_billing
    "safety" -> R.string.support_category_safety
    "bug" -> R.string.support_category_bug
    "privacy" -> R.string.support_category_privacy
    "feedback" -> R.string.support_category_feedback
    "other" -> R.string.support_category_other
    else -> null
}

/**
 * The topics to offer, in order: the configuration's (`catalog.supportCategories`,
 * labels in the app's language, editable in the panel), else the app's own.
 */
@Composable
internal fun supportCategories(catalog: List<CatalogEntry>): List<CatalogEntry> =
    catalog.takeIf { it.isNotEmpty() }
        ?: SUPPORT_CATEGORY_KEYS.map { key -> CatalogEntry(key, brandString(supportCategoryRes(key)!!)) }

/** A topic's name: the configuration's label, else the app's own, else "Something else". */
@Composable
internal fun supportCategoryLabel(key: String, catalog: List<CatalogEntry>): String =
    catalog.firstOrNull { it.key == key }?.label?.takeIf { it.isNotBlank() }
        ?: brandString(supportCategoryRes(key) ?: R.string.support_category_other)

/** Where a request stands, as the person reads it. */
@Composable
internal fun supportStatusText(status: TicketStatus): String = brandString(
    when (status) {
        TicketStatus.Answered -> R.string.support_status_answered
        TicketStatus.Closed -> R.string.support_status_closed
        TicketStatus.Open, TicketStatus.Unknown -> R.string.support_status_open
    },
)
