package app.core.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.R
import app.core.feature.auth.thisPhone
import app.core.feature.card.isolate
import app.core.i18n.brandString
import app.core.model.Id
import app.core.model.ProblemCodes
import app.core.model.SignedInDevice
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.FailedState
import app.core.ui.components.IconTile
import app.core.ui.components.QuietAction
import app.core.ui.components.SheetBody
import app.core.ui.components.SkeletonSwap
import app.core.ui.components.rowLine
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What went wrong with the list or a sign-out. */
enum class DevicesProblem { Offline, ReadFailed, EndFailed }

data class DevicesUi(
    /** The devices, this one first; null until read. */
    val devices: List<SignedInDevice>? = null,
    val loading: Boolean = false,
    /** The device being signed out. */
    val ending: Id? = null,
    /** The device a sign-out is asked about. */
    val asking: SignedInDevice? = null,
    val problem: DevicesProblem? = null,
)

/** Settings → «حساب» → «دستگاه‌ها»: where the account is signed in, and signing one of the others out. */
class DevicesModel(private val api: ServerApi) : ViewModel() {

    private val _state = MutableStateFlow(DevicesUi())
    val state: StateFlow<DevicesUi> = _state.asStateFlow()

    /** Reads the list (the sheet opened, or «دوباره»). */
    fun read() {
        if (_state.value.loading) return
        _state.update { it.copy(loading = true, problem = null) }
        viewModelScope.launch {
            try {
                val devices = api.signedInDevices().items.sortedByDescending { it.current }
                _state.update { it.copy(devices = devices, loading = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _state.update { it.copy(loading = false, problem = if (e is ApiError.Network) DevicesProblem.Offline else DevicesProblem.ReadFailed) }
            }
        }
    }

    fun ask(device: SignedInDevice) {
        if (device.current || _state.value.ending != null) return
        _state.update { it.copy(asking = device, problem = null) }
    }

    fun keep() = _state.update { it.copy(asking = null) }

    fun signOut() {
        val device = _state.value.asking ?: return
        _state.update { it.copy(asking = null, ending = device.id) }
        viewModelScope.launch {
            val problem = try {
                api.signOutDevice(device.id)
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                when {
                    e is ApiError.Network -> DevicesProblem.Offline
                    // It had signed out meanwhile: what was asked for.
                    e is ApiError.Http && e.code == ProblemCodes.NOT_FOUND -> null
                    else -> DevicesProblem.EndFailed
                }
            }
            _state.update { s ->
                s.copy(ending = null, problem = problem, devices = if (problem == null) s.devices?.filterNot { it.id == device.id } else s.devices)
            }
        }
    }
}

/** «دستگاه‌ها»: this phone first, then the others with when each was last used ([lastUsed] writes it) and «خارج کن». */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DevicesSheet(
    state: DevicesUi,
    lastUsed: @Composable (Instant) -> String,
    onDismiss: () -> Unit,
    onRetry: () -> Unit,
    onSignOut: (SignedInDevice) -> Unit,
) {
    val t = AppTheme.template
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.devices_title), body = brandString(R.string.devices_body)) {
            val devices = state.devices
            SkeletonSwap(loading = devices == null && state.problem == null, skeleton = { WaitingDevices() }) {
                if (devices == null) {
                    FailedState(offline = state.problem == DevicesProblem.Offline, onRetry = onRetry)
                } else {
                    Column {
                        devices.forEachIndexed { index, device ->
                            key(device.id) {
                                DeviceRow(device, lastUsed, busy = state.ending == device.id, enabled = state.ending == null, divider = index > 0, onSignOut = { onSignOut(device) })
                            }
                        }
                        if (state.problem != null) {
                            Text(
                                brandString(if (state.problem == DevicesProblem.Offline) R.string.error_offline else R.string.devices_end_failed),
                                style = t.type.bodySm,
                                color = t.colors.error,
                                modifier = Modifier.padding(vertical = Space.sm).semantics { liveRegion = LiveRegionMode.Polite },
                            )
                        }
                    }
                }
            }
        }
    }
}

/** A phone: this one in the app's colour, with a word that it is; any other with when it was last used, and the way out of it. */
@Composable
private fun DeviceRow(
    device: SignedInDevice,
    lastUsed: @Composable (Instant) -> String,
    busy: Boolean,
    enabled: Boolean,
    divider: Boolean,
    onSignOut: () -> Unit,
) {
    val t = AppTheme.template
    Row(
        Modifier
            .fillMaxWidth()
            .then(if (divider) Modifier.rowLine(t.colors.line, DevicesLayout.tile + Space.md) else Modifier)
            .heightIn(min = DevicesLayout.row)
            .padding(vertical = Space.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        IconTile(PageIcons.Phone, if (device.current) t.tints.violet else t.tints.sky, size = DevicesLayout.tile)
        Column(Modifier.weight(1f)) {
            Text(deviceName(device), style = t.type.bodyStrong, color = t.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                if (device.current) brandString(R.string.devices_this) else brandString(R.string.devices_last_used, lastUsed(device.lastUsedAt)),
                style = t.type.bodySm,
                color = if (device.current) t.colors.primary else t.colors.text3,
            )
        }
        when {
            device.current -> Icon(AppIcons.CheckBold, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(DevicesLayout.mark))
            busy -> CircularProgressIndicator(color = t.colors.text3, strokeWidth = 2.dp, modifier = Modifier.padding(horizontal = Space.md).size(DevicesLayout.mark))
            else -> QuietAction(brandString(R.string.devices_sign_out), onSignOut, enabled = enabled)
        }
    }
}

/** The list before it is read: two phones. */
@Composable
private fun WaitingDevices() {
    val waiting = brandString(R.string.devices_title)
    Column(Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = waiting }) {
        repeat(2) {
            Row(
                Modifier.fillMaxWidth().height(DevicesLayout.row),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.md),
            ) {
                Box(Modifier.size(DevicesLayout.tile).skeleton(CircleShape))
                Column(verticalArrangement = Arrangement.spacedBy(Space.sm)) {
                    Box(Modifier.size(140.dp, 14.dp).skeleton(CircleShape))
                    Box(Modifier.size(96.dp, 12.dp).skeleton(CircleShape))
                }
            }
        }
    }
}

/** The sheet on the design's phone (dp). */
private object DevicesLayout {
    val row = 72.dp
    val tile = 44.dp
    val mark = 20.dp
}

/** The phone as it names itself, its first letter upper case ("samsung SM-S921B"), or «یه گوشی دیگه». */
@Composable
internal fun deviceName(device: SignedInDevice): String =
    // A session from before the server kept names has none; this phone knows its own.
    (device.model?.takeIf { it.isNotBlank() } ?: thisPhone().takeIf { device.current && it.isNotBlank() })?.let { isolate(it.replaceFirstChar(Char::uppercaseChar)) } ?: brandString(R.string.devices_unknown)
