package app.core.feature.announce

import app.core.common.Clock
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.model.Announcement
import app.core.model.AnnouncementKind
import app.core.model.AnnouncementPlace
import app.core.model.AnnouncementPlans
import app.core.model.Config
import app.core.net.ServerApi
import app.core.storage.SecretStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Which of the configuration's announcements this phone shows now: the
 * window against the phone's clock (start included, end excluded), the
 * build's version code within the bounds, and the plan (`free`: no paid
 * plan, `paid`: any paid plan; while the plan is unknown only `any` shows).
 * The newest start wins; a tie goes to the newer announcement.
 */
object AnnouncementPicker {
    fun eligible(item: Announcement, now: Instant, versionCode: Int, paid: Boolean?): Boolean {
        val starts = item.startsAt ?: return false
        val ends = item.endsAt ?: return false
        if (item.id <= 0 || item.title.isBlank() || item.body.isBlank()) return false
        if (now.isBefore(starts) || !now.isBefore(ends)) return false
        item.minVersion?.let { if (versionCode < it) return false }
        item.maxVersion?.let { if (versionCode > it) return false }
        return when (item.plans) {
            AnnouncementPlans.Any -> true
            AnnouncementPlans.Free -> paid == false
            AnnouncementPlans.Paid -> paid == true
            AnnouncementPlans.Unknown -> false
        }
    }

    /** The banner for the head of [place]: the newest eligible one that stands there and was not closed on this phone, on whatever page. */
    fun banner(items: List<Announcement>, place: AnnouncementPlace, now: Instant, versionCode: Int, paid: Boolean?, dismissed: Set<Long>): Announcement? =
        newest(items.filter { it.kind == AnnouncementKind.Banner && it.standsOn(place) && it.id !in dismissed && eligible(it, now, versionCode, paid) })

    /** The dialog for this launch: the newest eligible one never shown on this phone. */
    fun dialog(items: List<Announcement>, now: Instant, versionCode: Int, paid: Boolean?, shown: Set<Long>): Announcement? =
        newest(items.filter { it.kind == AnnouncementKind.Dialog && it.id !in shown && eligible(it, now, versionCode, paid) })

    private fun newest(items: List<Announcement>): Announcement? =
        items.maxWithOrNull(compareBy<Announcement>({ it.startsAt }, { it.id }))
}

/**
 * The announcements this phone has shown (dialogs) and closed (banners), as
 * plain values under fixed neutral names: never sent anywhere. Each list
 * keeps only the ids the configuration still names ([prune]) and at most
 * [MAX_IDS], so it never grows past what the panel can publish at once.
 */
class AnnouncementMarks(private val store: SecretStore) {
    private val lock = Mutex()

    suspend fun shown(): Set<Long> = lock.withLock { read(SHOWN) }

    suspend fun dismissed(): Set<Long> = lock.withLock { read(DISMISSED) }

    suspend fun markShown(id: Long) = lock.withLock { add(SHOWN, id) }

    suspend fun markDismissed(id: Long) = lock.withLock { add(DISMISSED, id) }

    /** Forgets every id [live] no longer names (an ended or deleted announcement never comes back). */
    suspend fun prune(live: Set<Long>) = lock.withLock {
        for (name in listOf(SHOWN, DISMISSED)) {
            val kept = read(name)
            val left = kept.filterTo(LinkedHashSet()) { it in live }
            if (left.size != kept.size) write(name, left)
        }
    }

    private suspend fun read(name: String): Set<Long> =
        store.read(name).orEmpty().split(',').mapNotNullTo(LinkedHashSet()) { it.trim().toLongOrNull()?.takeIf { id -> id > 0 } }

    private suspend fun add(name: String, id: Long) {
        val ids = read(name)
        if (id in ids) return
        write(name, (ids + id).toList().takeLast(MAX_IDS))
    }

    private suspend fun write(name: String, ids: Collection<Long>) {
        if (ids.isEmpty()) store.remove(name) else store.write(name, ids.joinToString(","))
    }

    companion object {
        private const val SHOWN = "announce.shown"
        private const val DISMISSED = "announce.dismissed"
        const val MAX_IDS = 50
    }
}

/** What is counted of an announcement (`POST /v1/announcements/:id/events`). */
enum class AnnouncementEvent(val wire: String) {
    Shown("shown"),
    Tapped("tapped"),
    Dismissed("dismissed"),
}

/**
 * The announcements of the signed-in app: at most one dialog per launch (the
 * newest eligible one this phone never showed, marked shown when it is
 * handed out, whatever the button), each page's banner, and the counts.
 *
 * Counts are sent on [scope], once per announcement and event in this
 * process, never retried and never shown: the panel's numbers are
 * approximate people, so a lost one costs nothing.
 */
class Announcements(
    private val marks: AnnouncementMarks,
    private val api: ServerApi,
    private val scope: CoroutineScope,
    private val clock: Clock,
    private val diag: Diag,
    private val versionCode: Int,
) {
    private val _dismissed = MutableStateFlow<Set<Long>?>(null)

    /** The banners closed on this phone; null until read. */
    val dismissed: StateFlow<Set<Long>?> = _dismissed.asStateFlow()

    private val dialogTaken = AtomicBoolean(false)
    private val counted = ConcurrentHashMap.newKeySet<String>()
    private val loadLock = Mutex()

    /** Reads what this phone closed (once), and forgets the ids [config] no longer names. */
    suspend fun load(config: Config?) {
        loadLock.withLock {
            if (_dismissed.value == null) _dismissed.value = marks.dismissed()
        }
        if (config != null) {
            val live = config.announcements.mapTo(HashSet()) { it.id }
            marks.prune(live)
            // A close still on its way to the store stays closed.
            _dismissed.value = marks.dismissed() + _dismissed.value.orEmpty().filter { it in live }
        }
    }

    /** The banner for [place] now, or null (also while the closed ones are not read yet). */
    fun banner(config: Config?, place: AnnouncementPlace, paid: Boolean?, dismissed: Set<Long>?): Announcement? {
        if (config == null || dismissed == null) return null
        return AnnouncementPicker.banner(config.announcements, place, clock.now(), versionCode, paid, dismissed)
    }

    /**
     * The dialog to show now, at most one per launch: null once one was
     * handed out in this process, or when none is due. Marked shown here, so
     * a crash or a closed app does not show it again.
     */
    suspend fun takeDialog(config: Config, paid: Boolean?): Announcement? {
        if (dialogTaken.get()) return null
        val shown = marks.shown()
        val pick = AnnouncementPicker.dialog(config.announcements, clock.now(), versionCode, paid, shown) ?: return null
        if (!dialogTaken.compareAndSet(false, true)) return null
        marks.markShown(pick.id)
        count(pick.id, AnnouncementEvent.Shown)
        return pick
    }

    /** The banner [id] was on screen. */
    fun bannerShown(id: Long) = count(id, AnnouncementEvent.Shown)

    /** The banner's or the dialog's action was taken (or the banner tapped). */
    fun tapped(id: Long) = count(id, AnnouncementEvent.Tapped)

    /** A banner closed for good on this phone, or a dialog closed without its action. */
    fun closed(id: Long, banner: Boolean) {
        if (banner) {
            _dismissed.value = _dismissed.value.orEmpty() + id
            scope.launch { marks.markDismissed(id) }
        }
        count(id, AnnouncementEvent.Dismissed)
    }

    private fun count(id: Long, event: AnnouncementEvent) {
        if (id <= 0 || !counted.add("$id:${event.wire}")) return
        scope.launch {
            runCatchingUnlessCancelled { api.announcementEvent(id, event.wire) }
                .onFailure { diag.info(AREA, "announcement ${event.wire} not counted (${it.javaClass.simpleName})") }
        }
    }

    private companion object {
        const val AREA = "Announce"
    }
}
