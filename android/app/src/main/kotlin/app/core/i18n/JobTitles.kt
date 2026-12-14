package app.core.i18n

/**
 * Common job titles in each app language, offered while someone types their
 * job (the profile's Work sheet). The lists are bundled: suggesting costs no
 * request. Each runs roughly from the most to the least common, so the first
 * matches are the likeliest. A suggestion only fills the field; what is saved
 * is the text, checked by the server like any typed job.
 */
object JobTitles {

    /** At most this many suggestions show at once. */
    const val SHOWN = 5

    /** Suggestions start from this many letters. */
    const val MIN_QUERY = 2

    /**
     * Up to [limit] titles for [query]. The list follows the query's script:
     * Persian letters search the Persian titles, Latin letters the app
     * language's (English for a Persian app). A title matches when every word
     * typed starts one of its words, or when it holds the query with spaces
     * and joiners dropped (a Persian title typed without its zero-width
     * non-joiner, or with a space for it, still matches). The title the query
     * spells comes first, then those that begin with it, each in list order.
     * Nothing for a short query; a title typed out exactly is not offered
     * again, its longer forms still are ("Engineer" offers "Civil Engineer"),
     * and one typed without its accents or capitals is ("muhendis" offers
     * "Mühendis").
     */
    fun suggest(query: String, language: AppLanguage, limit: Int = SHOWN): List<String> {
        val q = fold(query).trim()
        if (q.length < MIN_QUERY) return emptyList()
        val words = q.split(' ').filter { it.isNotEmpty() }
        val compact = q.replace(" ", "")
        val typed = query.trim()
        return keyed(q, language).asSequence()
            .filter { it.first != typed }
            .mapNotNull { (title, key) ->
                val keyCompact = key.replace(" ", "")
                val keyWords = key.split(' ')
                when {
                    key == q -> 0 to title
                    keyCompact.startsWith(compact) -> 1 to title
                    words.all { w -> keyWords.any { it.startsWith(w) } } || keyCompact.contains(compact) -> 2 to title
                    else -> null
                }
            }
            .sortedBy { it.first }
            .take(limit)
            .map { it.second }
            .toList()
    }

    /** [text] for matching ([searchFold]: a joiner splits a Persian word). */
    internal fun fold(text: String): String = searchFold(text)

    /** Every title offered in [language]. */
    internal fun titles(language: AppLanguage): List<String> = when (language) {
        AppLanguage.EN -> EN
        AppLanguage.TR -> TR
        AppLanguage.FA -> FA
    }

    /** The titles of the query's script, each with its folded form. */
    private fun keyed(query: String, language: AppLanguage): List<Pair<String, String>> = when {
        query.any { it in '\u0600'..'\u06FF' } -> faKeys
        language == AppLanguage.TR -> trKeys
        else -> enKeys
    }

    private val enKeys by lazy { EN.map { it to fold(it).trim() } }
    private val trKeys by lazy { TR.map { it to fold(it).trim() } }
    private val faKeys by lazy { FA.map { it to fold(it).trim() } }

    private val EN = listOf(
        "Teacher", "Student", "Software Engineer", "Engineer", "Doctor", "Nurse", "Designer", "Graphic Designer",
        "Manager", "Accountant", "Lawyer", "Architect", "Software Developer", "Web Developer", "Data Scientist",
        "Data Analyst", "Marketing Manager", "Sales Manager", "Sales Representative", "Entrepreneur",
        "Business Owner", "Founder", "Co-founder", "Consultant", "Project Manager", "Product Manager",
        "Product Designer", "UX Designer", "Photographer", "Writer", "Journalist", "Editor", "Translator", "Artist",
        "Painter", "Musician", "Singer", "Actor", "Chef", "Cook", "Barista", "Waiter", "Pharmacist", "Dentist",
        "Psychologist", "Therapist", "Physiotherapist", "Dietitian", "Veterinarian", "Surgeon",
        "General Practitioner", "Midwife", "Paramedic", "Researcher", "Scientist", "Professor", "Lecturer",
        "Civil Engineer", "Mechanical Engineer", "Electrical Engineer", "Computer Engineer", "Chemical Engineer",
        "Industrial Engineer", "Mining Engineer", "Pilot", "Flight Attendant", "Police Officer", "Firefighter",
        "Soldier", "Electrician", "Plumber", "Carpenter", "Mechanic", "Driver", "Hairdresser", "Barber",
        "Makeup Artist", "Beautician", "Fashion Designer", "Interior Designer", "Real Estate Agent", "Banker",
        "Financial Analyst", "Finance Manager", "Economist", "Investor", "Trader", "Merchant", "Contractor",
        "Shop Owner", "Salesperson", "Cashier", "Receptionist", "Secretary", "Office Worker", "Civil Servant",
        "HR Manager", "Recruiter", "Customer Service Representative", "Social Media Manager", "Content Creator",
        "Video Editor", "Filmmaker", "Film Director", "Game Developer", "Network Engineer", "System Administrator",
        "DevOps Engineer", "Security Specialist", "IT Specialist", "Technician", "Lab Technician", "Librarian",
        "Coach", "Personal Trainer", "Athlete", "Yoga Instructor", "Dancer", "Farmer", "Tailor", "Jeweller", "Baker",
        "Pastry Chef", "Tour Guide", "Hotel Manager", "Event Planner", "Judge", "Notary", "Diplomat", "Social Worker",
        "Nanny", "Caregiver", "Optometrist", "Radiologist", "Biologist", "Chemist", "Physicist", "Mathematician",
        "Geologist", "Insurance Agent", "Chief Executive Officer", "Chief Technology Officer", "Freelancer",
        "Self-employed", "Retired", "Homemaker",
    )

    private val TR = listOf(
        "Öğretmen", "Öğrenci", "Yazılım Mühendisi", "Mühendis", "Doktor", "Hemşire", "Tasarımcı", "Grafik Tasarımcı",
        "Yönetici", "Muhasebeci", "Avukat", "Mimar", "Yazılımcı", "Web Geliştirici", "Veri Bilimci", "Veri Analisti",
        "Pazarlama Müdürü", "Satış Müdürü", "Satış Temsilcisi", "Girişimci", "İşletme Sahibi", "Kurucu",
        "Kurucu Ortak", "Danışman", "Proje Yöneticisi", "Ürün Yöneticisi", "Ürün Tasarımcısı", "UX Tasarımcısı",
        "Fotoğrafçı", "Yazar", "Gazeteci", "Editör", "Çevirmen", "Sanatçı", "Ressam", "Müzisyen", "Şarkıcı", "Oyuncu",
        "Aşçı", "Şef", "Barista", "Garson", "Eczacı", "Diş Hekimi", "Psikolog", "Terapist", "Fizyoterapist",
        "Diyetisyen", "Veteriner", "Cerrah", "Pratisyen Hekim", "Ebe", "Paramedik", "Araştırmacı", "Bilim İnsanı",
        "Profesör", "Öğretim Görevlisi", "İnşaat Mühendisi", "Makine Mühendisi", "Elektrik Mühendisi",
        "Bilgisayar Mühendisi", "Kimya Mühendisi", "Endüstri Mühendisi", "Maden Mühendisi", "Pilot", "Kabin Memuru",
        "Polis", "İtfaiyeci", "Asker", "Elektrikçi", "Tesisatçı", "Marangoz", "Oto Tamircisi", "Şoför", "Kuaför",
        "Berber", "Makyaj Sanatçısı", "Güzellik Uzmanı", "Moda Tasarımcısı", "İç Mimar", "Emlak Danışmanı", "Bankacı",
        "Finans Analisti", "Finans Müdürü", "Ekonomist", "Yatırımcı", "Borsacı", "Tüccar", "Müteahhit", "Esnaf",
        "Satış Danışmanı", "Kasiyer", "Resepsiyonist", "Sekreter", "Ofis Çalışanı", "Memur",
        "İnsan Kaynakları Uzmanı", "İşe Alım Uzmanı", "Müşteri Temsilcisi", "Sosyal Medya Uzmanı", "İçerik Üreticisi",
        "Video Editörü", "Film Yapımcısı", "Yönetmen", "Oyun Geliştirici", "Ağ Mühendisi", "Sistem Yöneticisi",
        "DevOps Mühendisi", "Siber Güvenlik Uzmanı", "Bilgi İşlem Uzmanı", "Teknisyen", "Laborant", "Kütüphaneci",
        "Antrenör", "Kişisel Antrenör", "Sporcu", "Yoga Eğitmeni", "Dansçı", "Çiftçi", "Terzi", "Kuyumcu", "Fırıncı",
        "Pastacı", "Tur Rehberi", "Otel Müdürü", "Etkinlik Planlamacısı", "Hakim", "Noter", "Diplomat",
        "Sosyal Hizmet Uzmanı", "Bebek Bakıcısı", "Hasta Bakıcı", "Optisyen", "Radyolog", "Biyolog", "Kimyager",
        "Fizikçi", "Matematikçi", "Jeolog", "Sigorta Acentesi", "Genel Müdür", "Teknoloji Direktörü",
        "Serbest Çalışan", "Emekli", "Ev İşleriyle İlgileniyor",
    )

    private val FA = listOf(
        "معلم", "دانشجو", "مهندس نرم‌افزار", "مهندس", "پزشک", "پرستار", "طراح", "طراح گرافیک", "مدیر", "حسابدار",
        "وکیل", "معمار", "برنامه‌نویس", "توسعه‌دهنده وب", "دانشمند داده", "تحلیلگر داده", "مدیر بازاریابی",
        "مدیر فروش", "کارشناس فروش", "کارآفرین", "صاحب کسب‌وکار", "بنیان‌گذار", "هم‌بنیان‌گذار", "مشاور",
        "مدیر پروژه", "مدیر محصول", "طراح محصول", "طراح تجربه کاربری", "عکاس", "نویسنده", "روزنامه‌نگار", "ویراستار",
        "مترجم", "هنرمند", "نقاش", "نوازنده", "خواننده", "بازیگر", "آشپز", "سرآشپز", "باریستا", "گارسون", "داروساز",
        "دندان‌پزشک", "روان‌شناس", "روان‌درمانگر", "فیزیوتراپیست", "کارشناس تغذیه", "دامپزشک", "جراح", "پزشک عمومی",
        "ماما", "تکنسین فوریت‌های پزشکی", "پژوهشگر", "دانشمند", "استاد دانشگاه", "مدرس", "مهندس عمران",
        "مهندس مکانیک", "مهندس برق", "مهندس کامپیوتر", "مهندس شیمی", "مهندس صنایع", "مهندس معدن", "خلبان",
        "مهماندار هواپیما", "پلیس", "آتش‌نشان", "نظامی", "برقکار", "لوله‌کش", "نجار", "مکانیک", "راننده", "آرایشگر",
        "پیرایشگر", "گریمور", "کارشناس زیبایی", "طراح لباس", "طراح داخلی", "مشاور املاک", "کارمند بانک",
        "تحلیلگر مالی", "مدیر مالی", "اقتصاددان", "سرمایه‌گذار", "معامله‌گر", "بازرگان", "پیمانکار", "مغازه‌دار",
        "فروشنده", "صندوقدار", "مسئول پذیرش", "منشی", "کارمند", "کارمند دولت", "مدیر منابع انسانی",
        "کارشناس جذب و استخدام", "کارشناس پشتیبانی مشتریان", "مدیر شبکه‌های اجتماعی", "تولیدکننده محتوا", "تدوینگر",
        "فیلمساز", "کارگردان", "توسعه‌دهنده بازی", "مهندس شبکه", "مدیر سیستم", "مهندس دواپس", "کارشناس امنیت",
        "کارشناس فناوری اطلاعات", "تکنسین", "کارشناس آزمایشگاه", "کتابدار", "مربی", "مربی بدنسازی", "ورزشکار",
        "مربی یوگا", "کشاورز", "خیاط", "طلافروش", "نانوا", "قناد", "راهنمای تور", "مدیر هتل", "برگزارکننده رویداد",
        "قاضی", "سردفتر", "دیپلمات", "مددکار اجتماعی", "پرستار کودک", "مراقب سالمند", "بینایی‌سنج", "رادیولوژیست",
        "زیست‌شناس", "شیمیدان", "فیزیکدان", "ریاضیدان", "زمین‌شناس", "کارشناس بیمه", "مدیرعامل", "مدیر فنی",
        "فریلنسر", "شغل آزاد", "بازنشسته", "خانه‌دار",
    )
}
