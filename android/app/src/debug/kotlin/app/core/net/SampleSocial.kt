package app.core.net

import app.core.model.LatLng
import app.core.model.ProfileCard
import app.core.model.SocialCard
import app.core.model.SocialConfig
import app.core.model.SocialMapCell
import app.core.model.SocialMapTiles
import app.core.model.SocialPurpose

/** The sample's social mode: its purposes, its cells around Tehran and what each sample person says. */
object SampleSocial {
    /** Real resolution-7 cells and their centres, so the map draws them where they are. */
    val cells: List<SocialMapCell> = listOf(
        SocialMapCell("872cf3016ffffff", 35.69368, 51.39104, 0),
        SocialMapCell("872cf3006ffffff", 35.75206, 51.40015, 0),
        SocialMapCell("872cf3036ffffff", 35.73190, 51.33335, 0),
        SocialMapCell("872cf300cffffff", 35.79435, 51.46139, 0),
        SocialMapCell("872cf30a1ffffff", 35.66349, 51.42269, 0),
        SocialMapCell("872cf301bffffff", 35.71980, 51.50429, 0),
        SocialMapCell("872cf3023ffffff", 35.79635, 51.38885, 0),
        SocialMapCell("872cf3189ffffff", 35.70173, 51.36503, 0),
    )

    /** The centre of the sample account's own resolution-5 cell. */
    val me = LatLng(35.76615, 51.42055)

    /**
     * Map tiles for the sample on a phone: none by default, so the debug app
     * fetches nothing from a tile host nobody chose; a tester sets one with
     * the `sample.socialTiles` system property (an https template).
     */
    private fun tiles(): SocialMapTiles? =
        System.getProperty(TILES_PROPERTY)?.takeIf { it.isNotBlank() }?.let {
            SocialMapTiles(it, System.getProperty(ATTRIBUTION_PROPERTY) ?: "©", 18)
        }

    fun config(locale: String): SocialConfig = SocialConfig(
        enabled = true,
        purposes = PURPOSES.map { (id, labels) -> SocialPurpose(id, labels[locale] ?: labels.getValue("en")) },
        map = tiles(),
        plans = true,
    )

    /** The cell each sample person is in: spread over the cells in turn. */
    fun cellOf(index: Int): SocialMapCell = cells[index % cells.size]

    fun purposesOf(index: Int): List<Int> = listOf(index % 6 + 1, (index + 3) % 6 + 1).distinct().take(if (index % 3 == 0) 1 else 2)

    fun card(person: ProfileCard, index: Int, locale: String, wavedAtYou: Boolean): SocialCard = SocialCard(
        id = person.id,
        name = person.name,
        age = person.age,
        verified = person.verified,
        photos = person.photos.take(3),
        city = person.city,
        traveling = person.traveling,
        distance = person.distance,
        purposes = purposesOf(index),
        line = LINES[index % LINES.size].let { it[locale] ?: it.getValue("en") }.takeIf { index % 4 != 3 },
        wavedAtYou = wavedAtYou,
    )

    const val TILES_PROPERTY = "sample.socialTiles"
    const val ATTRIBUTION_PROPERTY = "sample.socialAttribution"

    private val PURPOSES: List<Pair<Int, Map<String, String>>> = listOf(
        1 to mapOf("en" to "Sport", "fa" to "ورزش", "tr" to "Spor"),
        2 to mapOf("en" to "Networking", "fa" to "شبکه‌سازی", "tr" to "Ağ kurma"),
        3 to mapOf("en" to "City walks", "fa" to "گشت شهری", "tr" to "Şehir yürüyüşü"),
        4 to mapOf("en" to "Coffee", "fa" to "قهوه", "tr" to "Kahve"),
        5 to mapOf("en" to "Language exchange", "fa" to "تبادل زبان", "tr" to "Dil değişimi"),
        6 to mapOf("en" to "New in town", "fa" to "تازه‌وارد شهر", "tr" to "Şehirde yeni"),
    )

    private val LINES: List<Map<String, String>> = listOf(
        mapOf("en" to "Friday hikes in Darband, anyone?", "fa" to "جمعه‌ها دربند کوه، کی پایه‌ست؟", "tr" to "Cuma Darband yürüyüşü, var mı gelen?"),
        mapOf("en" to "Looking for a running partner, 5 km mornings.", "fa" to "دنبال هم‌پای دویدن صبح‌ها، ۵ کیلومتر.", "tr" to "Sabah 5 km koşu arkadaşı arıyorum."),
        mapOf("en" to "Practising English over coffee.", "fa" to "تمرین انگلیسی سر یه قهوه.", "tr" to "Kahve eşliğinde İngilizce pratiği."),
        mapOf("en" to "New here, show me your favourite cafés.", "fa" to "تازه اومدم، کافه‌های خوب رو نشونم بده.", "tr" to "Buralarda yeniyim, sevdiğin kafeleri göster."),
    )
}
