package app.core.feature.card

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.model.ProfileLinks
import app.core.model.SpotifyKind
import app.core.ui.components.SectionLabel
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.theme.Space

/**
 * «لینک‌ها» on a profile opened from a conversation: Instagram and Spotify,
 * each opening its address in the browser or the installed app (no app is
 * named, so the phone picks). The server sends them only to the person's
 * conversations; [ProfileLinks] drops anything it would not keep.
 */
@Composable
internal fun ProfileLinksBlock(links: ProfileLinks) {
    val uri = LocalUriHandler.current
    val instagram = links.instagramUrl
    val spotify = links.spotifyUrl
    if (instagram == null && spotify == null) return
    Column(Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, top = LINKS_TOP).testTag(PROFILE_LINKS_TAG)) {
        SectionLabel(brandString(R.string.profile_links), Modifier.padding(bottom = LABEL_BOTTOM))
        SettingsGroup {
            if (instagram != null) {
                SettingsRow(
                    brandString(R.string.edit_link_instagram),
                    value = "@${links.instagram}",
                    ownWords = true,
                    onClick = { runCatching { uri.openUri(instagram) } },
                )
            }
            if (spotify != null) {
                SettingsRow(
                    brandString(R.string.edit_link_spotify),
                    value = links.spotifyKind?.let { brandString(spotifyKindText(it)) },
                    divider = instagram != null,
                    onClick = { runCatching { uri.openUri(spotify) } },
                )
            }
        }
    }
}

/** What a Spotify link is, in the reader's words. */
@StringRes
internal fun spotifyKindText(kind: SpotifyKind): Int = when (kind) {
    SpotifyKind.Track -> R.string.profile_spotify_track
    SpotifyKind.Artist -> R.string.profile_spotify_artist
    SpotifyKind.Album -> R.string.profile_spotify_album
    SpotifyKind.Playlist -> R.string.profile_spotify_playlist
    SpotifyKind.User -> R.string.profile_spotify_user
}

internal const val PROFILE_LINKS_TAG = "profile.links"
private val LINKS_TOP = 28.dp
private val LABEL_BOTTOM = 8.dp
