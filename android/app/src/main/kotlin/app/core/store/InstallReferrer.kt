package app.core.store

/**
 * The referrer the store installed the app with (Play's install referrer:
 * the `referrer` parameter of the store link that was followed), read once
 * after a fresh install. Stores without one answer null.
 */
interface InstallReferrer {
    suspend fun read(): String?

    object None : InstallReferrer {
        override suspend fun read(): String? = null
    }
}
