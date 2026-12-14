package app.core.cache

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.Message
import app.core.model.MessageCaution
import app.core.model.MessageKind
import app.core.model.Wire
import app.core.sync.ChatMessage
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.time.Instant

/**
 * Version 3 of the cache: a database of version 2 (built from its exported
 * schema) keeps its outbox through [CacheDatabase.MIGRATION_2_3], and the
 * word of care travels from the wire to the row and back.
 */
@RunWith(AndroidJUnit4::class)
class CautionMigrationTest {

    private val context: Context = ApplicationProvider.getApplicationContext()

    private fun schema(version: Int): JsonObject =
        Json.parseToJsonElement(File("schemas/app.core.cache.CacheDatabase/$version.json").readText()).jsonObject.getValue("database").jsonObject

    /** Every statement that makes a database of [version], as Room exported it. */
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
    fun `a version 2 cache keeps its outbox when it becomes version 3`() = runTest {
        val name = "caution-migration.db"
        context.deleteDatabase(name)
        val file = context.getDatabasePath(name).apply { parentFile?.mkdirs() }
        SQLiteDatabase.openOrCreateDatabase(file, null).use { old ->
            statements(2).forEach(old::execSQL)
            old.execSQL(
                "INSERT INTO messages (account_id, local_id, conversation_id, server_id, client_id, sender_id, kind, body, at, sort_key, send_state, cached_at) " +
                    "VALUES ('me', 'l:c1', 'c1', NULL, 'c1', 'me', 'text', 'not sent yet', 1, ${MessageEntity.PENDING_SORT_FLOOR + 1}, ${SendState.PENDING.code}, 1)",
            )
            old.version = 2
        }

        val db = CacheDatabase.build(context, name)
        try {
            val kept = db.messages().get("me", "l:c1")
            assertNotNull("the outbox row survived the migration", kept)
            assertEquals("not sent yet", kept?.body)
            assertEquals(SendState.PENDING.code, kept?.sendState)
            assertNull(kept?.caution)

            // The new table is there and takes rows.
            db.cautionHidden().upsert(CautionHiddenEntity("me", 7L, 1L))
            assertEquals(1, count(db, "SELECT COUNT(*) FROM caution_hidden"))
        } finally {
            db.close()
            context.deleteDatabase(name)
        }
    }

    @Test
    fun `the migration makes exactly the tables version 3 names`() {
        val v3 = schema(3).getValue("entities").jsonArray.map { it.jsonObject }
        val hidden = v3.single { it.getValue("tableName").jsonPrimitive.content == "caution_hidden" }
        assertEquals(
            hidden.getValue("createSql").jsonPrimitive.content.replace("\${TABLE_NAME}", "caution_hidden"),
            CacheDatabase.MIGRATION_2_3_SQL[1],
        )
        val messages = v3.single { it.getValue("tableName").jsonPrimitive.content == "messages" }
        val caution = messages.getValue("fields").jsonArray.map { it.jsonObject }.single { it.getValue("columnName").jsonPrimitive.content == "caution" }
        assertEquals("TEXT", caution.getValue("affinity").jsonPrimitive.content)
        assertEquals("false", caution["notNull"]?.jsonPrimitive?.content ?: "false")
    }

    @Test
    fun `only the newest 500 put-away cautions are kept`() = runTest {
        val db = CacheDatabase.build(context, name = null)
        try {
            val dao = db.cautionHidden()
            for (i in 1..CautionHiddenDao.KEEP + 3) dao.upsert(CautionHiddenEntity("me", i.toLong(), i.toLong()))
            dao.upsert(CautionHiddenEntity("other", 1L, 1L))
            dao.trim("me")
            assertEquals(CautionHiddenDao.KEEP, count(db, "SELECT COUNT(*) FROM caution_hidden WHERE account_id = 'me'"))
            assertEquals(4, count(db, "SELECT MIN(server_id) FROM caution_hidden WHERE account_id = 'me'"))
            assertEquals(1, count(db, "SELECT COUNT(*) FROM caution_hidden WHERE account_id = 'other'"))
            dao.clearExcept("me")
            assertEquals(0, count(db, "SELECT COUNT(*) FROM caution_hidden WHERE account_id = 'other'"))
        } finally {
            db.close()
        }
    }

    @Test
    fun `the word of care goes from the wire to the row and to the thread`() {
        val wire = Wire.json.decodeFromString(
            Message.serializer(),
            """{"id":"9","conversationId":"c1","senderId":"zpeer0000001","kind":"text","body":"usdt?","at":"2026-12-12T10:00:00Z","caution":"money"}""",
        )
        assertEquals(MessageCaution.Money, wire.caution)
        val row = ChatMapping.message("me", wire, existingLocalId = null, now = 1L)
        assertEquals("money", row?.caution)
        assertEquals(MessageCaution.Money, row?.let { ChatMessage.of(it, "me") }?.caution)

        // A kind a newer server names is not kept: nothing is drawn for it.
        val newer = Wire.json.decodeFromString(
            Message.serializer(),
            """{"id":"10","conversationId":"c1","senderId":"zpeer0000001","kind":"text","body":"?","at":"2026-12-12T10:00:00Z","caution":"shouting"}""",
        )
        assertEquals(MessageCaution.Unknown, newer.caution)
        assertNull(ChatMapping.message("me", newer, existingLocalId = null, now = 1L)?.caution)
        assertNull(Wire.json.decodeFromString(Message.serializer(), """{"id":"11","conversationId":"c1","senderId":"z","kind":"text","at":"2026-12-12T10:00:00Z"}""").caution)
        assertEquals(MessageKind.Text, newer.kind)
        assertEquals(Instant.parse("2026-12-12T10:00:00Z"), newer.at)
    }
}
