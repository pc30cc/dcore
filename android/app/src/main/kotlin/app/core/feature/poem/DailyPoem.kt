package app.core.feature.poem

import androidx.compose.runtime.Immutable
import app.core.storage.Preferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.LocalDate

/**
 * Today's ghazal, for Home's card and its own page: which one it is, and
 * whether it has been opened. It changes with the phone's own day. Nothing
 * of it leaves the phone.
 */
class DailyPoem(
    private val book: PoemBook,
    private val preferences: Preferences,
    private val today: () -> LocalDate = LocalDate::now,
) {
    @Immutable
    data class Today(val day: Long, val ghazal: Ghazal, val opened: Boolean)

    private val _state = MutableStateFlow<Today?>(null)

    /** Null until [refresh] has read it. */
    val state: StateFlow<Today?> = _state.asStateFlow()

    private val reading = Mutex()

    /** Reads today's when the day has changed since; asked for whenever Home or the page comes into view. */
    suspend fun refresh() = reading.withLock {
        val day = today().toEpochDay()
        if (_state.value?.day == day) return@withLock
        val number = PoemOfDay.number(preferences.installId(), day)
        val ghazal = book.ghazal(number) ?: return@withLock
        _state.value = Today(day, ghazal, opened = preferences.poemOpened() == day)
    }

    /** The wish was made: today's stays open until the day is over. */
    suspend fun open() {
        val shown = _state.value ?: return
        _state.update { it?.copy(opened = true) }
        preferences.setPoemOpened(shown.day)
    }
}
