import type { AdminFieldCreate } from './api/adminContent.js';

/**
 * The starter list of the field and prompt catalogues
 * (`POST /v1/admin/fields/starter`): every field as the panel's create body,
 * so the route runs it through the same rules as a field typed in by hand,
 * and the prompts with their kind. Option ids are 1..n in the order listed,
 * as the panel numbers a new field's options. Every text is written in fa,
 * en and tr, short enough for a chip.
 */

/** A text in the three languages the starter list is written in. */
export interface StarterTexts {
  fa: string;
  en: string;
  tr: string;
}

export type StarterField = Omit<AdminFieldCreate, 'labels' | 'options'> & { labels: StarterTexts; options?: { labels: StarterTexts }[] };

export interface StarterPrompt {
  kind: 'text' | 'voice';
  texts: StarterTexts;
}

const texts = (fa: string, en: string, tr: string): StarterTexts => ({ fa, en, tr });
const options = (...rows: [fa: string, en: string, tr: string][]) => rows.map(([fa, en, tr]) => ({ labels: texts(fa, en, tr) }));

/** The key the height filter's starter field has; it is also left out while another field holds the height column. */
export const STARTER_HEIGHT_KEY = 'height';

/** The starter fields, in the order they are added (after the fields that exist). */
export const STARTER_FIELDS: readonly StarterField[] = [
  {
    key: 'education',
    kind: 'single',
    labels: texts('تحصیلات', 'Education', 'Eğitim'),
    options: options(
      ['دیپلم', 'High school', 'Lise'],
      ['کاردانی', 'Vocational', 'Ön lisans'],
      ['کارشناسی', 'Bachelor’s', 'Lisans'],
      ['کارشناسی ارشد', 'Master’s', 'Yüksek lisans'],
      ['دکتری', 'Doctorate', 'Doktora'],
      ['در حال تحصیل', 'Studying now', 'Öğrenciyim'],
    ),
    filterable: true,
    premiumFilter: true,
  },
  // One of Iran's provinces or cities (`places.ts`), chosen from the same list as the place somebody lives.
  { key: 'origin', kind: 'place', labels: texts('اصالتاً اهل', 'Originally from', 'Aslen') },
  {
    key: 'languages',
    kind: 'multi',
    labels: texts('زبان\u200cها', 'Languages', 'Diller'),
    options: options(
      ['فارسی', 'Persian', 'Farsça'],
      ['انگلیسی', 'English', 'İngilizce'],
      ['ترکی استانبولی', 'Turkish', 'Türkçe'],
      ['ترکی آذربایجانی', 'Azerbaijani', 'Azerbaycan Türkçesi'],
      ['کردی', 'Kurdish', 'Kürtçe'],
      ['عربی', 'Arabic', 'Arapça'],
      ['ارمنی', 'Armenian', 'Ermenice'],
      ['آلمانی', 'German', 'Almanca'],
      ['فرانسوی', 'French', 'Fransızca'],
      ['اسپانیایی', 'Spanish', 'İspanyolca'],
      ['روسی', 'Russian', 'Rusça'],
      ['ایتالیایی', 'Italian', 'İtalyanca'],
      ['چینی', 'Chinese', 'Çince'],
      ['هندی', 'Hindi', 'Hintçe'],
      ['اردو', 'Urdu', 'Urduca'],
      ['سایر', 'Other', 'Diğer'],
    ),
    maxChoices: 5,
    filterable: true,
    premiumFilter: false,
  },
  {
    key: 'religion',
    kind: 'single',
    labels: texts('دین', 'Religion', 'Din'),
    options: options(
      ['مسلمان', 'Muslim', 'Müslüman'],
      ['مسیحی', 'Christian', 'Hristiyan'],
      ['یهودی', 'Jewish', 'Yahudi'],
      ['زرتشتی', 'Zoroastrian', 'Zerdüşt'],
      ['بودایی', 'Buddhist', 'Budist'],
      ['هندو', 'Hindu', 'Hindu'],
      ['معنوی', 'Spiritual', 'Spiritüel'],
      ['ندانم\u200cگرا', 'Agnostic', 'Agnostik'],
      ['خداناباور', 'Atheist', 'Ateist'],
      ['سایر', 'Other', 'Diğer'],
    ),
    sensitive: true,
    filterable: true,
    premiumFilter: true,
  },
  {
    key: STARTER_HEIGHT_KEY,
    kind: 'number',
    labels: texts('قد', 'Height', 'Boy'),
    min: 120,
    max: 230,
    unit: 'cm',
    heightFilter: true,
    filterable: true,
    premiumFilter: true,
  },
  {
    key: 'marital_status',
    kind: 'single',
    labels: texts('وضعیت تأهل', 'Marital status', 'Medeni durum'),
    options: options(['مجرد', 'Single', 'Bekâr'], ['جدا شده', 'Divorced', 'Boşanmış'], ['همسرم فوت شده', 'Widowed', 'Eşim vefat etti']),
    filterable: true,
    premiumFilter: true,
  },
  {
    key: 'kids',
    kind: 'single',
    labels: texts('بچه', 'Kids', 'Çocuk'),
    options: options(['بچه ندارم', 'No kids', 'Çocuğum yok'], ['بچه دارم', 'Have kids', 'Çocuğum var']),
    filterable: true,
    premiumFilter: true,
  },
  {
    key: 'family_plans',
    kind: 'single',
    labels: texts('برنامه\u200cی خانواده', 'Family plans', 'Aile planı'),
    options: options(
      ['بچه می\u200cخواهم', 'Want kids', 'Çocuk istiyorum'],
      ['بچه نمی\u200cخواهم', 'Don’t want kids', 'Çocuk istemiyorum'],
      ['پذیرا هستم', 'Open to kids', 'Olabilir'],
      ['مطمئن نیستم', 'Not sure', 'Emin değilim'],
    ),
    filterable: true,
    premiumFilter: true,
  },
  {
    key: 'migration_plan',
    kind: 'single',
    labels: texts('قصد مهاجرت', 'Moving abroad', 'Yurt dışı planı'),
    options: options(
      ['می\u200cمونم', 'Staying', 'Kalıyorum'],
      ['تو فکرشم', 'Thinking about it', 'Düşünüyorum'],
      ['دارم می\u200cرم', 'On my way', 'Gidiyorum'],
      ['خارج از ایرانم', 'Already abroad', 'Yurt dışındayım'],
    ),
    filterable: true,
    premiumFilter: true,
  },
  {
    key: 'personality',
    kind: 'single',
    labels: texts('شخصیت', 'Personality', 'Kişilik'),
    options: options(['درون\u200cگرا', 'Introvert', 'İçe dönük'], ['برون\u200cگرا', 'Extrovert', 'Dışa dönük'], ['بینابین', 'In between', 'İkisinin arası']),
  },
  {
    key: 'style',
    kind: 'single',
    labels: texts('تیپ مورد علاقه', 'Style', 'Tarz'),
    options: options(
      ['راحت', 'Casual', 'Rahat'],
      ['اسپرت', 'Sporty', 'Sportif'],
      ['کلاسیک', 'Classic', 'Klasik'],
      ['رسمی', 'Formal', 'Resmi'],
      ['هنری', 'Artsy', 'Sanatsal'],
      ['خیابانی', 'Street', 'Sokak stili'],
    ),
  },
  {
    key: 'love_language',
    kind: 'single',
    labels: texts('زبان عشق', 'Love language', 'Sevgi dili'),
    options: options(
      ['کلمات محبت\u200cآمیز', 'Kind words', 'Güzel sözler'],
      ['کمک کردن', 'Acts of service', 'Hizmet eylemleri'],
      ['هدیه دادن', 'Gifts', 'Hediyeler'],
      ['زمان باکیفیت', 'Quality time', 'Kaliteli zaman'],
      ['لمس', 'Physical touch', 'Fiziksel temas'],
    ),
  },
  {
    key: 'food',
    kind: 'multi',
    labels: texts('غذای محبوب', 'Food', 'Yemek'),
    options: options(
      ['ایرانی', 'Persian', 'İran mutfağı'],
      ['ترکی', 'Turkish', 'Türk mutfağı'],
      ['ایتالیایی', 'Italian', 'İtalyan mutfağı'],
      ['آسیایی', 'Asian', 'Uzak Doğu'],
      ['فست\u200cفود', 'Fast food', 'Fast food'],
      ['گیاهی', 'Vegetarian', 'Vejetaryen'],
      ['غذای دریایی', 'Seafood', 'Deniz ürünleri'],
      ['شیرینی و دسر', 'Sweets', 'Tatlılar'],
    ),
    maxChoices: 3,
  },
  {
    key: 'interests',
    kind: 'multi',
    labels: texts('علاقه\u200cمندی\u200cها', 'Interests', 'İlgi alanları'),
    options: options(
      ['سفر', 'Travel', 'Seyahat'],
      ['موسیقی', 'Music', 'Müzik'],
      ['فیلم', 'Films', 'Film'],
      ['کتاب', 'Books', 'Kitap'],
      ['آشپزی', 'Cooking', 'Yemek yapmak'],
      ['عکاسی', 'Photography', 'Fotoğrafçılık'],
      ['هنر', 'Art', 'Sanat'],
      ['طبیعت', 'Nature', 'Doğa'],
      ['قهوه', 'Coffee', 'Kahve'],
      ['بازی', 'Games', 'Oyunlar'],
      ['تکنولوژی', 'Tech', 'Teknoloji'],
      ['مد', 'Fashion', 'Moda'],
      ['رقص', 'Dancing', 'Dans'],
      ['تئاتر', 'Theatre', 'Tiyatro'],
      ['پادکست', 'Podcasts', 'Podcast'],
      ['کار داوطلبانه', 'Volunteering', 'Gönüllülük'],
      ['باغبانی', 'Gardening', 'Bahçecilik'],
      ['ماشین', 'Cars', 'Arabalar'],
      ['تاریخ', 'History', 'Tarih'],
      ['یادگیری زبان', 'Learning languages', 'Dil öğrenmek'],
      ['شعر', 'Poetry', 'Şiir'],
      ['بازی\u200cهای رومیزی', 'Board games', 'Kutu oyunları'],
      ['کنسرت', 'Concerts', 'Konserler'],
      ['موزه', 'Museums', 'Müzeler'],
      ['کمپینگ', 'Camping', 'Kamp'],
      ['مدیتیشن', 'Meditation', 'Meditasyon'],
      ['نویسندگی', 'Writing', 'Yazmak'],
      ['طراحی', 'Design', 'Tasarım'],
      ['حیوانات', 'Animals', 'Hayvanlar'],
      ['استارتاپ', 'Startups', 'Girişimcilik'],
    ),
    maxChoices: 10,
  },
  {
    key: 'sports',
    kind: 'multi',
    labels: texts('ورزش', 'Sports', 'Spor'),
    options: options(
      ['فوتبال', 'Football', 'Futbol'],
      ['والیبال', 'Volleyball', 'Voleybol'],
      ['بسکتبال', 'Basketball', 'Basketbol'],
      ['شنا', 'Swimming', 'Yüzme'],
      ['دویدن', 'Running', 'Koşu'],
      ['بدنسازی', 'Gym', 'Spor salonu'],
      ['یوگا', 'Yoga', 'Yoga'],
      ['طبیعت\u200cگردی', 'Hiking', 'Doğa yürüyüşü'],
      ['کوهنوردی', 'Mountaineering', 'Dağcılık'],
      ['دوچرخه\u200cسواری', 'Cycling', 'Bisiklet'],
      ['تنیس', 'Tennis', 'Tenis'],
      ['هنرهای رزمی', 'Martial arts', 'Dövüş sanatları'],
      ['اسکی', 'Skiing', 'Kayak'],
      ['رقص', 'Dance', 'Dans'],
      ['هیچ\u200cکدام', 'None', 'Hiçbiri'],
    ),
    maxChoices: 5,
  },
  {
    key: 'pets',
    kind: 'multi',
    labels: texts('حیوان خانگی', 'Pets', 'Evcil hayvan'),
    options: options(
      ['سگ', 'Dog', 'Köpek'],
      ['گربه', 'Cat', 'Kedi'],
      ['پرنده', 'Bird', 'Kuş'],
      ['ماهی', 'Fish', 'Balık'],
      ['سایر', 'Other', 'Diğer'],
      ['ندارم', 'None', 'Yok'],
      ['دوست دارم داشته باشم', 'Would like one', 'Bir tane isterim'],
    ),
    maxChoices: 3,
  },
  {
    key: 'birth_month',
    kind: 'single',
    labels: texts('ماه تولد', 'Star sign', 'Burç'),
    options: options(
      ['فروردین', 'Aries', 'Koç'],
      ['اردیبهشت', 'Taurus', 'Boğa'],
      ['خرداد', 'Gemini', 'İkizler'],
      ['تیر', 'Cancer', 'Yengeç'],
      ['مرداد', 'Leo', 'Aslan'],
      ['شهریور', 'Virgo', 'Başak'],
      ['مهر', 'Libra', 'Terazi'],
      ['آبان', 'Scorpio', 'Akrep'],
      ['آذر', 'Sagittarius', 'Yay'],
      ['دی', 'Capricorn', 'Oğlak'],
      ['بهمن', 'Aquarius', 'Kova'],
      ['اسفند', 'Pisces', 'Balık'],
    ),
  },
];

/** The starter prompts, in their order; added only to a prompt catalogue that holds none. */
export const STARTER_PROMPTS: readonly StarterPrompt[] = [
  { kind: 'text', texts: texts('بهترین سفر من…', 'My best trip…', 'En güzel seyahatim…') },
  { kind: 'text', texts: texts('یک روز خوب برای من یعنی…', 'A good day for me is…', 'Benim için güzel bir gün…') },
  { kind: 'text', texts: texts('در یک رابطه دنبال این هستم…', 'In a relationship I’m looking for…', 'Bir ilişkide aradığım şey…') },
  { kind: 'text', texts: texts('ساده\u200cترین چیزی که خوشحالم می\u200cکند…', 'The simplest thing that makes me happy…', 'Beni mutlu eden en basit şey…') },
  { kind: 'text', texts: texts('آخر هفته\u200cی ایده\u200cآل من…', 'My ideal weekend…', 'İdeal hafta sonum…') },
  { kind: 'text', texts: texts('اولین قرار ایده\u200cآل من…', 'My ideal first date…', 'İdeal ilk buluşmam…') },
  { kind: 'text', texts: texts('غذایی که هیچ\u200cوقت از آن خسته نمی\u200cشوم…', 'A food I never get tired of…', 'Asla bıkmadığım yemek…') },
  { kind: 'text', texts: texts('کتاب یا فیلمی که رویم اثر گذاشت…', 'A book or film that stayed with me…', 'Beni etkileyen bir kitap ya da film…') },
  { kind: 'text', texts: texts('چیزی که درباره\u200cی من نمی\u200cدانی…', 'Something you don’t know about me…', 'Hakkımda bilmediğin bir şey…') },
  { kind: 'text', texts: texts('عادت عجیب من…', 'My strangest habit…', 'En tuhaf alışkanlığım…') },
  { kind: 'text', texts: texts('بزرگ\u200cترین آرزوی من…', 'My biggest dream…', 'En büyük hayalim…') },
  { kind: 'text', texts: texts('با هم کنار می\u200cآییم اگر…', 'We’ll get along if…', 'Anlaşırız, eğer…') },
  { kind: 'text', texts: texts('مهارتی که دوست دارم یاد بگیرم…', 'A skill I’d love to learn…', 'Öğrenmek istediğim bir beceri…') },
  { kind: 'text', texts: texts('بهترین توصیه\u200cای که شنیده\u200cام…', 'The best advice I’ve had…', 'Aldığım en iyi tavsiye…') },
  { kind: 'text', texts: texts('چیزی که در دوستانم دوست دارم…', 'What I love in my friends…', 'Arkadaşlarımda sevdiğim şey…') },
  { kind: 'voice', texts: texts('یک سلام با صدای خودم', 'A hello in my own voice', 'Kendi sesimle bir merhaba') },
  { kind: 'voice', texts: texts('داستانی که دوست دارم تعریف کنم…', 'A story I love to tell…', 'Anlatmayı sevdiğim bir hikâye…') },
  { kind: 'voice', texts: texts('ترانه\u200cای که همیشه با آن می\u200cخوانم…', 'A song I always sing along to…', 'Hep eşlik ettiğim şarkı…') },
];
