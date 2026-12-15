package app.core.cache

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * Version 4 of the cache: `caution_hidden_keys` (words of care put away
 * outside a thread) comes through [CacheDatabase.MIGRATION_3_4] and keeps
 * what version 3 held.
 */
@RunWith(AndroidJUnit4::class)
class CautionKeysMigrationTest {

    private val context: Context = ApplicationProvider.getApplicationContext()

    private fun schema(version: Int): JsonObject =
        Json.parseToJsonElement(File("schemas/app.core.cache.CacheDatabase/$version.json").readText()).jsonObject.getValue("database").jsonObject

    private fun statements(version: Int): List<String> {
        val db = schema(version)
        val out = ArrayList<String>()
        for (entity in db.getValue("entities").jsonArray) {
            val e = entity.jsonObject
            val table = e.getValue("tableName").jsonPrimitive.content
            out += e.getValue("createSql").jsonPrimitive.content.replace("\${TABLE_NAME}", table)
            e["indices"]?.jsonArray?.forEach { index ->
                out += index.jsonObject.getValue("createSql").jsonPrimitive.content.replace("\${TABLE_NAME}", table)
            }
        }
        db.getValue("setupQueries").jsonArray.forEach { out += it.jsonPrimitive.content }
        return out
    }

    private fun count(db: CacheDatabase, sql: String): Int =
        db.openHelper.readableDatabase.query(sql).use { c -> if (c.moveToFirst()) c.getInt(0) else -1 }

    @Test
    fun `a version 3 cache keeps its outbox and put-away cautions when it becomes version 4`() = runTest {
        val name = "caution-keys-migration.db"
        context.deleteDatabase(name)
        val file = context.getDatabasePath(name).apply { parentFile?.mkdirs() }
        SQLiteDatabase.openOrCreateDatabase(file, null).use { old ->
            statements(3).forEach(old::execSQL)
            old.execSQL(
                "INSERT INTO messages (account_id, local_id, conversation_id, server_id, client_id, sender_id, kind, body, at, sort_key, send_state, cached_at) " +
                    "VALUES ('me', 'l:c1', 'c1', NULL, 'c1', 'me', 'text', 'not sent yet', 1, ${MessageEntity.PENDING_SORT_FLOOR + 1}, ${SendState.PENDING.code}, 1)",
            )
            old.execSQL("INSERT INTO caution_hidden (account_id, server_id, hidden_at) VALUES ('me', 7, 1)")
            old.version = 3
        }

        val db = CacheDatabase.build(context, name)
        try {
            val kept = db.messages().get("me", "l:c1")
            assertNotNull("the outbox row survived the migration", kept)
            assertEquals(SendState.PENDING.code, kept?.sendState)
            assertEquals(1, count(db, "SELECT COUNT(*) FROM caution_hidden"))

            db.cautionHiddenKeys().upsert(CautionHiddenKeyEntity("me", "request:r1", 1L))
            db.cautionHiddenKeys().upsert(CautionHiddenKeyEntity("me", "request:r1", 2L))
            assertEquals(listOf("request:r1"), db.cautionHiddenKeys().observe("me").first())
        } finally {
            db.close()
            context.deleteDatabase(name)
        }
    }

    @Test
    fun `the migration makes exactly the table version 4 names`() {
        val v4 = schema(4)
        assertEquals(CacheDatabase.VERSION, v4.getValue("version").jsonPrimitive.content.toInt())
        val keys = v4.getValue("entities").jsonArray.map { it.jsonObject }.single { it.getValue("tableName").jsonPrimitive.content == "caution_hidden_keys" }
        assertEquals(
            keys.getValue("createSql").jsonPrimitive.content.replace("\${TABLE_NAME}", "caution_hidden_keys"),
            CacheDatabase.MIGRATION_3_4_SQL.single(),
        )
    }

    @Test
    fun `only the newest 500 put-away keys are kept, and another account's go at sign-in`() = runTest {
        val db = CacheDatabase.build(context, name = null)
        try {
            val dao = db.cautionHiddenKeys()
            for (i in 1..CautionHiddenKeyDao.KEEP + 3) dao.upsert(CautionHiddenKeyEntity("me", "like:z$i", i.toLong()))
            dao.upsert(CautionHiddenKeyEntity("other", "request:r1", 1L))
            dao.trim("me")
            assertEquals(CautionHiddenKeyDao.KEEP, count(db, "SELECT COUNT(*) FROM caution_hidden_keys WHERE account_id = 'me'"))
            assertEquals(4, count(db, "SELECT MIN(hidden_at) FROM caution_hidden_keys WHERE account_id = 'me'"))
            assertEquals(1, count(db, "SELECT COUNT(*) FROM caution_hidden_keys WHERE account_id = 'other'"))
            dao.clearExcept("me")
            assertEquals(0, count(db, "SELECT COUNT(*) FROM caution_hidden_keys WHERE account_id = 'other'"))
            dao.clearAll()
            assertEquals(0, count(db, "SELECT COUNT(*) FROM caution_hidden_keys"))
        } finally {
            db.close()
        }
    }
}
