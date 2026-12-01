package app.core.feature.settings

import app.core.common.runCatchingUnlessCancelled
import app.core.model.ConsentKind
import app.core.net.ServerApi
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The Offers switch's consent writes (`PUT /v1/me/consents/marketing_push`),
 * run in [scope], which outlives Settings (the app's scope): a write that is
 * out when Settings closes (Back, a notification tap) still reaches the
 * server, so turning Offers off is never dropped with the screen. Writes go
 * out one at a time in the order of the taps; a tap that a later one
 * overtook before its turn sends nothing.
 */
class OffersConsent(private val api: ServerApi, private val scope: CoroutineScope) {
    private val writes = Mutex()
    private val asked = AtomicInteger()

    /**
     * Asks the server for [on]. [answered] gets whether the consent is in
     * effect after the write (or the failure), and whether this tap is still
     * the last one asked for.
     */
    fun set(on: Boolean, answered: suspend (result: Result<Boolean>, last: Boolean) -> Unit): Job {
        val ask = asked.incrementAndGet()
        return scope.launch {
            writes.withLock {
                // A later tap is waiting behind this one: only its value goes out.
                if (ask != asked.get()) return@withLock
                val result = runCatchingUnlessCancelled { api.setConsent(ConsentKind.MarketingPush, MARKETING_CONSENT_VERSION, on) }
                    .map { consents -> consents.any { it.kind == ConsentKind.MarketingPush && it.withdrawnAt == null } }
                answered(result, ask == asked.get())
            }
        }
    }
}
