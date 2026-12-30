package app.core.net

import app.core.model.HelpArticle
import app.core.model.HelpTopic
import app.core.model.HelpTopicKind

/** The sample help document's questions, in [locale] (English for any other), as the panel would publish them. */
internal fun SampleData.help(locale: String): List<HelpTopic> {
    fun t(fa: String, en: String, tr: String) = when (locale) { "fa" -> fa; "tr" -> tr; else -> en }
    fun article(id: Int, question: Triple<String, String, String>, answer: Triple<String, String, String>) =
        HelpArticle(id, t(question.first, question.second, question.third), t(answer.first, answer.second, answer.third))
    return listOf(
        HelpTopic(
            HelpTopicKind.Account,
            listOf(
                article(
                    1,
                    Triple("شماره‌م رو چطور عوض کنم؟", "How do I change my phone number?", "Telefon numaramı nasıl değiştiririm?"),
                    Triple(
                        "تنظیمات ← حساب ← شماره تلفن. یه کد به شماره‌ی جدید می‌فرستیم؛ بعد از تأیید، ورود فقط با شماره‌ی جدیده.",
                        "Settings → Account → Phone number. We send a code to the new number; once it’s confirmed, you sign in with the new one.",
                        "Ayarlar → Hesap → Telefon numarası. Yeni numaraya bir kod göndeririz; onaylandıktan sonra yeni numarayla giriş yaparsın.",
                    ),
                ),
                article(
                    2,
                    Triple("حسابم رو چطور حذف کنم؟", "How do I delete my account?", "Hesabımı nasıl silerim?"),
                    Triple(
                        "تنظیمات ← حساب ← حذف حساب. پروفایلت همون لحظه پنهان می‌شه و بعد از ۳۰ روز همه‌چیز پاک می‌شه؛ اگه قبلش دوباره وارد بشی، برمی‌گرده.",
                        "Settings → Account → Delete account. Your profile is hidden at once and everything is deleted after 30 days; sign in again before then and it comes back.",
                        "Ayarlar → Hesap → Hesabı sil. Profilin hemen gizlenir ve 30 gün sonra her şey silinir; o zamana kadar tekrar giriş yaparsan geri gelir.",
                    ),
                ),
            ),
        ),
        HelpTopic(
            HelpTopicKind.Matching,
            listOf(
                article(
                    3,
                    Triple("چرا آدم‌ها تموم می‌شن؟", "Why am I running out of people?", "Neden kişiler bitiyor?"),
                    Triple(
                        "شاید فیلترهات محدودن. فاصله یا بازه‌ی سنی رو توی فیلترها بیشتر کن، یا سفر رو روشن کن تا یه شهر دیگه رو ببینی.",
                        "Your filters may be narrow. Widen the distance or the age range in the filters, or turn on Travel to see another city.",
                        "Filtrelerin dar olabilir. Filtrelerde mesafeyi veya yaş aralığını genişlet ya da başka bir şehri görmek için Seyahat’i aç.",
                    ),
                ),
            ),
        ),
        HelpTopic(
            HelpTopicKind.Safety,
            listOf(
                article(
                    4,
                    Triple("وقتی کسی رو گزارش می‌دم چی می‌شه؟", "What happens when I report someone?", "Birini bildirdiğimde ne olur?"),
                    Triple(
                        "تیم ما همه‌ی گزارش‌ها رو بررسی می‌کنه. به اون آدم گفته نمی‌شه کی گزارشش داده. بعد از بررسی خبرت می‌کنیم.",
                        "Our team reviews every report. The person isn’t told who reported them. We let you know once we’ve looked at it.",
                        "Ekibimiz her bildirimi inceler. Kişiye onu kimin bildirdiği söylenmez. İnceledikten sonra sana haber veririz.",
                    ),
                ),
                article(
                    5,
                    Triple("چطور کسی رو مسدود کنم؟", "How do I block someone?", "Birini nasıl engellerim?"),
                    Triple(
                        "پروفایلش یا گفتگوتون رو باز کن و «مسدودش کن» رو بزن. دیگه همدیگه رو هیچ‌جا نمی‌بینید. از تنظیمات ← حریم خصوصی و ایمنی ← مسدودشده‌ها می‌تونی برش گردونی.",
                        "Open their profile or your chat and choose Block. You won’t see each other anywhere. You can unblock in Settings → Privacy and safety → Blocked.",
                        "Profilini veya sohbetinizi aç ve Engelle’yi seç. Birbirinizi hiçbir yerde görmezsiniz. Engeli Ayarlar → Gizlilik ve güvenlik → Engellenenler’den kaldırabilirsin.",
                    ),
                ),
            ),
        ),
        HelpTopic(
            HelpTopicKind.Subscriptions,
            listOf(
                article(
                    6,
                    Triple("اشتراکم رو چطور لغو کنم؟", "How do I cancel my subscription?", "Aboneliğimi nasıl iptal ederim?"),
                    Triple(
                        "اشتراک‌ها رو فروشگاهی که ازش خریدی مدیریت می‌کنه: صفحه‌ی اشتراک‌های همون فروشگاه رو باز کن. پلنت تا آخر دوره‌ای که پرداخت کردی می‌مونه.",
                        "Subscriptions are managed by the store you bought from: open that store’s subscriptions page. Your plan stays until the end of the period you paid for.",
                        "Abonelikleri satın aldığın mağaza yönetir: o mağazanın abonelikler sayfasını aç. Planın ödediğin dönemin sonuna kadar devam eder.",
                    ),
                ),
            ),
        ),
        HelpTopic(
            HelpTopicKind.SignIn,
            listOf(
                article(
                    7,
                    Triple("کد بهم نرسید", "I didn’t get the code", "Kod gelmedi"),
                    Triple(
                        "شماره رو چک کن و یه دقیقه صبر کن؛ بعد کد جدید یا تماس بخواه. اگه باز هم نرسید، بهمون پیام بده.",
                        "Check the number and wait a minute, then ask for a new code or a call. If it still doesn’t arrive, write to us.",
                        "Numarayı kontrol et ve bir dakika bekle, sonra yeni bir kod veya arama iste. Yine gelmezse bize yaz.",
                    ),
                ),
            ),
        ),
    )
}
