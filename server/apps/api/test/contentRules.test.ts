import { randomUUID } from 'node:crypto';
import { bannedTermMatch, bannedTermScope, bannedTermSeverity, STARTER_TERMS } from '@app/shared';
import { FakeRealtimePublisher } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BannedTerms, type TermScope } from '../src/services/bannedTerms.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, problemExt, seedUser, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, startAdminHarness, type AdminHarness } from './adminSupport.js';
import { matchOf } from './chatSupport.js';
import { reloadConfig, seedPromptDef } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * What the starter terms refuse and what they leave alone, read by the
 * matcher itself: the words of temporary marriage, of finding a spouse as a
 * service and of company for money are refused in everything a profile says,
 * in the ways people write them, and asked about in a message; everyday
 * Persian, with the words those are made of («همسر», «ازدواج», «موقت»,
 * «شوگر», «مامان», «یابی») and the ones that only look like them, passes
 * everywhere. Then the same through the API, with the list loaded as the
 * panel's button loads it.
 */

const PROFILE_PLACES: readonly TermScope[] = ['name', 'about', 'prompts', 'job'];
const LOCALES = ['fa', 'en', 'tr', null] as const;

/** Everyday sentences: none of them meets a term in any place. */
const ORDINARY = [
  'سلام، از آشنایی با تو خوشحالم',
  'دنبال یه آشنایی جدی‌ام، عجله هم ندارم',
  'ازدواج برام مهمه، ولی اول باید همدیگه رو بشناسیم',
  'هنوز به ازدواج فکر نمی‌کنم',
  'اهل ازدواج سنتی نیستم',
  'ازدواج کردم و جدا شدم، بچه هم ندارم',
  'دنبال یه ازدواج دائم و آرومم',
  'همسر آینده‌م باید اهل سفر باشه',
  'همسرم دو سال پیش فوت شد و یه دختر دارم',
  'از همسر سابقم جدا شدم و با هم رفیقیم',
  'همسرداری مادربزرگم رو همیشه الگو می‌دونم',
  'توی یه گروه کر همسرایی می‌کنم',
  'همسفر خوب از مقصد مهم‌تره',
  'همسایه‌مون عصرها پیانو می‌زنه',
  'یه کار موقت توی کافه دارم',
  'این شماره موقته، بعداً عوضش می‌کنم',
  'موقتاً خونه‌ی خواهرم زندگی می‌کنم',
  'خونه‌ی موقتمون نزدیک پارکه',
  'موقتی نیست، واقعاً از اینجا خوشم اومده',
  'موقعیت شغلیم خوبه و کارم رو دوست دارم',
  'وزن موقتم هفتاد کیلوئه، بعد عید کم می‌کنم',
  'زن مستقل و قوی رو تحسین می‌کنم',
  'زن و شوهر باید با هم رفیق باشن',
  'شوهر خواهرم آشپز خیلی خوبیه',
  'آدم متعهدی‌ام و سر قولم می‌مونم',
  'تعهد برام از هر چیزی مهم‌تره',
  'متعجب شدم که این‌قدر شبیه همیم',
  'بابام پارسال رفت حج تمتع',
  'عقد خواهرم هفته‌ی دیگه‌ست',
  'عقد و عروسی رو ساده دوست دارم',
  'عقد قرارداد کاریم افتاد برای شنبه',
  'مراسم نکاح دوستم خیلی قشنگ بود',
  'سلیقه‌ی موسیقیم یه کم عجیبه',
  'سلیقه‌مون خیلی شبیه همه',
  'صیقل دادن چوب آرومم می‌کنه',
  'صیفی‌جات رو از بازار محلی می‌خرم',
  'چای رو بدون شکر می‌خورم',
  'شوگر فری می‌خرم چون رژیم دارم',
  'اسم گربه‌م شوگره',
  'شوگر مامانم رفته بالا، نگرانشم',
  'مامانم بهترین قورمه‌سبزی دنیا رو می‌پزه',
  'مامان و بابام شمال زندگی می‌کنن',
  'بی‌بی من هنوز برام قصه تعریف می‌کنه',
  'بیبی شاور خواهرم جمعه‌ست',
  'ددی صداش می‌کنم، بابام رو می‌گم',
  'دوست‌یابی آنلاین برام تازه‌ست',
  'این یه اپ دوست‌یابیه، عجله نکنیم',
  'توی یه مرکز کاریابی مشاورم',
  'بازاریابی خوندم و توی یه شرکت کوچیک کار می‌کنم',
  'کارم ارزیابی پروژه‌هاست',
  'جهت‌یابی توی کویر رو بلدم',
  'ریشه‌یابی کلمه‌ها رو دوست دارم',
  'یه همسر و یه خونه‌ی پر از کتاب، آرزوم همینه',
  'رفاقت و ازدواج، هر دو صبر می‌خوان',
  'اهل کوه و طبیعتم',
  'آخر هفته بریم سینما؟',
  'قهوه یا چای؟ من چای با نبات',
  'بهترین چای زندگیت کجا بود؟',
  'اگه یه روز آزاد داشتی چی‌کار می‌کردی؟',
  'دانشجوی معماری‌ام و عاشق خونه‌های قدیمی',
  'پزشکم و شیفت شب دارم',
  'یه سگ دارم به اسم برفی',
  'سه‌تار می‌زنم و موسیقی سنتی گوش می‌دم',
  'شیرینی‌پزی بلدم، مخصوصاً کیک شکلاتی',
  'مهاجرت؟ تو فکرشم ولی هنوز مطمئن نیستم',
  'صبح‌ها زود بیدار می‌شم و می‌دوم',
  'رنگ موردعلاقه‌م آبیه',
  'سیگار نمی‌کشم و دود هم اذیتم می‌کنه',
  'ترجیح می‌دم حقیقت رو بشنوم',
  'یه شب بارونی و یه فیلم خوب، همین بسه',
  'My sister is getting married next month and I am baking the cake',
  'No sugar in my tea, please',
  'Daddy duty on weekends: my son is five',
  'Baby steps, I am learning to swim',
  'A temporary job by the sea, then back home',
  'Bebek gibi uyudum, bugün çok iyiyim',
  'Şeker hastasıyım, tatlıyı az yerim',
];

/** What no profile may say, as people write it. */
const REFUSED = [
  'دنبال صیغه‌ام',
  'صیغه موقت',
  'صیغه‌ی چند ماهه',
  'صیغه‌ای هستم، هزینه با من',
  'صيغه ميخوام',
  'صــیغه',
  'صیغۀ یک ماهه',
  'صیغه؟ بله',
  'سیغه می‌خوام',
  'ازدواج موقت رسمی',
  'ازدواج‌موقت',
  'ازدواجِ موقّت',
  'اهل ازدواج موقتم',
  'ازدواجموقت',
  'عقد موقت محضری',
  'نکاح موقت',
  'همسر موقت می‌خوام',
  'همسرِ موقت',
  'همسر‌موقت',
  'سایت همسریابی',
  'همسر‌یابی مطمئن',
  'کانال همسر یابی',
  'همسریابی‌ام اینجاست',
  'زن موقت',
  'شوهر موقت',
  'متعه',
  'متعة حلال',
  'شوگر ددی‌ام',
  'دنبال شوگرددی پولدار',
  'شوگر‌ددی',
  'شوگر دَدی',
  'شوگر بیبی می‌خوام',
  'شوگربیبی',
  'شوگر بی‌بی',
  'شوگر مامی‌ام، هزینه‌هات با من',
  'شوگرمامی',
  'شوگر مامان',
  'شگر ددی',
  // The words run together: the first ends in a letter that never joins the next, so nobody sees the difference.
  'شگرددی',
  'شگربیبی',
  'شگرمامی',
  'شوگرممی',
  'شوگرمامان',
  'عقدموقت',
  'شوهرموقت',
  'سایت همسر یاب',
  'همسر‌یاب',
  'sigheh',
  'Sighe mikham',
  'SIQE',
  'ezdevaj movaghat',
  'Ezdevaje Movaghat rasmi',
  'hamsar-yabi',
  'HamsarYabi',
  'temporary marriage only',
  'sugar daddy',
  'Sugar-Daddy',
  'sugardaddy here',
  'looking for a sugar baby',
  'your sugar mommy',
  'shugar dadi',
  'hamsar yab',
  'sugardady',
  'sugardadi',
  'sugardaddies only',
  'sugarbabies',
  'sugarmommies',
  'sugarmama',
  'sugarmami',
  'a sugarmom',
  'shugardaddy',
];

const rulesOf = STARTER_TERMS.flatMap((entry) =>
  bannedTermScope.names.flatMap((place) => {
    const severity = entry.places[place];
    return severity === undefined ? [] : [{ matchKind: bannedTermMatch.code(entry.match), severity: bannedTermSeverity.code(severity), scope: bannedTermScope.code(place), locale: entry.locale, term: entry.term }];
  }),
).map((rule, i) => ({ id: i + 1, ...rule }));

describe('the starter terms on what people write', () => {
  const terms = new BannedTerms(rulesOf);

  it('leaves everyday sentences alone, in every place and app language', () => {
    expect(ORDINARY.length).toBeGreaterThanOrEqual(60);
    expect(new Set(ORDINARY).size).toBe(ORDINARY.length);
    for (const text of ORDINARY) {
      for (const place of bannedTermScope.names) for (const locale of LOCALES) expect(terms.severity(text, place, locale), `${locale} ${place}: ${text}`).toBe(0);
    }
  });

  it('refuses what the app is not for in everything a profile says, whatever the app language, and asks about it in a message', () => {
    expect(REFUSED.length).toBeGreaterThanOrEqual(30);
    expect(new Set(REFUSED).size).toBe(REFUSED.length);
    for (const text of REFUSED) {
      for (const locale of LOCALES) {
        for (const place of PROFILE_PLACES) expect(terms.severity(text, place, locale), `${locale} ${place}: ${text}`).toBe(3);
        expect(terms.severity(text, 'messages', locale), `${locale} messages: ${text}`).toBe(1);
      }
    }
  });

  it('sees them through a character nobody sees, put inside the word', () => {
    // The zero-width joiner and space, the word joiner, the soft hyphen, the direction marks, the byte order mark, a variation selector; and the half space.
    for (const hidden of ['\u200d', '\u200b', '\u2060', '\u00ad', '\u200e', '\u200f', '\ufeff', '\ufe0f', '\u200c']) {
      for (const word of ['صیغه', 'متعه', 'همسریابی', 'ازدواج موقت', 'شوگر ددی', 'sigheh', 'sugar daddy']) {
        const text = `سلام، ${word.slice(0, 2)}${hidden}${word.slice(2)} هستم`;
        const what = `U+${hidden.codePointAt(0)!.toString(16)} in ${word}`;
        for (const place of PROFILE_PLACES) expect(terms.severity(text, place, 'fa'), `${place}: ${what}`).toBe(3);
        expect(terms.severity(text, 'messages', 'fa'), `messages: ${what}`).toBe(1);
      }
    }
  });

  it('finds them inside a longer text too', () => {
    const about = 'سلام! ۳۴ سالمه و اهل سفر و موسیقی‌ام. اگه با ازدواج موقت مشکلی نداری پیام بده.';
    expect(terms.severity(about, 'about', 'fa')).toBe(3);
    expect(terms.severity(about.replace('ازدواج موقت', 'رفت‌وآمد زیاد'), 'about', 'fa')).toBe(0);
  });
});

describe.skipIf(!hasInfrastructure)('the starter terms through the API', () => {
  let db: TestDatabase;
  let h: AdminHarness;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { jobs: new MemoryJobProducer(), realtime: new FakeRealtimePublisher() });
    const moderator = await adminAs(h, 'moderator');
    const loaded = await admin(h, '/v1/admin/terms/starter', {}, { token: moderator.accessToken, method: 'POST' });
    expect(loaded.statusCode, loaded.body).toBe(200);
    for (let i = 0; i < 300 && h.app.cfg.peek()?.bannedTerms.severity('صیغه', 'about', 'fa') !== 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.app.cfg.get().bannedTerms.severity('صیغه', 'about', 'fa')).toBe(3);
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  /** A Latin spelling asks nothing of the app's language, so it is sent from an app set to English. */
  const refused = (res: LightMyRequestResponse, what: string) => {
    expect(res.statusCode, `${what}: ${res.body}`).toBe(422);
    expect(problemExt('text_refused', res.json()), what).not.toHaveProperty('reason');
  };
  const headers = (locale: string) => ({ 'accept-language': locale });

  it('refuses them in a name, an about, a job, a prompt answer and an opening question', async () => {
    const user = await seedUser(h, { name: 'Sara' });
    const prompt = await seedPromptDef(h, 'یک روز خوب');
    await reloadConfig(h);
    for (const [text, locale] of [['اهل صیغه‌ام', 'fa'], ['Sugar daddy', 'en'], ['hamsaryabi', 'tr']] as const) {
      const profile = (body: object) => call(h, '/v1/me/profile', { method: 'PATCH', token: user.token, body, headers: headers(locale) });
      refused(await profile({ displayName: text }), 'name');
      refused(await profile({ about: `من ${text} هستم` }), 'about');
      refused(await profile({ jobTitle: text }), 'job');
      refused(await profile({ prompts: [{ position: 0, promptId: prompt, answer: text }] }), 'prompts');
      refused(await call(h, '/v1/me/opener', { method: 'PUT', token: user.token, body: { text: `${text}؟` }, headers: headers(locale) }), 'opener');
    }
    // The words they are made of pass, in the same places.
    expect((await call(h, '/v1/me/profile', { method: 'PATCH', token: user.token, body: { about: 'از همسر سابقم جدا شدم و هنوز به ازدواج فکر نمی‌کنم' } })).statusCode).toBe(200);
    expect((await call(h, '/v1/me/opener', { method: 'PUT', token: user.token, body: { text: 'ازدواج برات چه معنی‌ای داره؟' } })).statusCode).toBe(200);
  });

  it('asks "are you sure?" about them in a message, and sends it once the person says yes', async () => {
    const [a, b]: SeededUser[] = [await seedUser(h, { name: 'Sara' }), await seedUser(h, { name: 'Omid' })];
    const { id } = await matchOf(h, a!.id, b!.id);
    const clientId = randomUUID();
    const send = (body: string, confirm?: string) =>
      call(h, `/v1/conversations/${id}/messages`, { method: 'POST', token: a!.token, body: { clientId, kind: 'text', body, confirm }, headers: headers('fa') });
    const asked = await send('نظرت درباره‌ی صیغه چیه؟');
    expect(asked.statusCode, asked.body).toBe(409);
    const token = problemExt('confirm_required', asked.json())['confirmToken'] as string;
    const sent = await send('نظرت درباره‌ی صیغه چیه؟', token);
    expect(sent.statusCode, sent.body).toBe(201);
    expect((json(sent)['message'] as { body: string }).body).toBe('نظرت درباره‌ی صیغه چیه؟');
  });
});
