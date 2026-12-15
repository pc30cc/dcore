import { describe, expect, it } from 'vitest';
import { messageCautionSchema, messageSchema } from '../../src/api/common.js';
import { messageFlags } from '../../src/codes.js';
import { composeId } from '../../src/ids.js';
import {
  cautionOf,
  confirmablePatterns,
  confirmCategoryOf,
  createPublicIds,
  encodeCallLineBody,
  encodeGifBody,
  encodeImageBody,
  encodeVoiceBody,
  FLAG,
  holdsContactDetails,
  KIND,
  messageEntryFields,
  messageOf,
  normalisePatternText,
  parseMessageEntry,
  preparePatternText,
  textCautionOf,
  unaskedFlagsOf,
  riskyCategories,
  riskyCategoriesOf,
  riskyCategoryOf,
  riskyPattern,
  type StoredMessage,
} from '../../src/server/index.js';

const ids = createPublicIds(Buffer.alloc(32, 7).toString('base64url'), Buffer.alloc(32, 9).toString('base64url'));
const at = Date.UTC(2026, 11, 12, 10, 0, 0, 0);
const idAt = (ms: number, seq = 0) => composeId({ ms, generator: 3, sequence: seq }).toString();

const MONEY = [
  'send me usdt',
  'BTC only',
  'my Bitcoin',
  'two bitcoins',
  'crypto?',
  'my cryptocurrency',
  'send ethereum',
  'usdt trc20',
  'an ERC-20 address',
  'on binance',
  'tether only',
  'wallet address',
  'your IBAN',
  'PayPal me',
  'via western union',
  'a gift card',
  'a giftcard',
  'a wire transfer',
  'bank transfer please',
  // Persian (with the Arabic yeh and kaf too), and Turkish.
  'تتر داری؟',
  'بیت\u200cکوین',
  'بیت کوین',
  'اتریوم',
  'ارز دیجیتال',
  'رمزارز',
  'رمز ارز',
  'کیف پولت',
  '\u0643\u064a\u0641 پول',
  'کارت به کارت کن',
  'شماره کارتت رو بده',
  'شماره حساب',
  'شماره شبا',
  'کد شبا',
  'واریز کن',
  'kripto var mı',
  'KRİPTO',
  'havaleyle gönder',
  'EFT yap',
  'cüzdan adresini ver',
  'cuzdan adresi',
  'para gönder',
  'para gonderir misin',
  'hediye kartı',
  'IBAN numaran',
  // Asking for money.
  'پول قرض بده',
  'قرض بده',
  'پول بریز',
  'پولو بفرست',
  'send me 50 dollars',
  'can you send me $100',
  'lend me some money',
  'borç ver',
  'havale yap',
  'para at',
  'para atar mısın',
];
/** Payment details: money for a caution and the question, contact details for a profile and early links. */
const ACCOUNTS = [
  // Card numbers that pass the Luhn check, with up to three separators of any kind between the groups.
  '6037 9975 9988 6745',
  '6037-9975-9988-6745',
  '6037997599886745',
  '6037 - 9975 - 9988 - 6745',
  '6037  9975  9988  6745',
  '6037\u20139975\u20139988\u20136745',
  '۶۰۳۷ ۹۹۷۵ ۹۹۸۸ ۶۷۴۵',
  'IR12 0170 0000 0012 3456 7890 01',
  'IR120170000000123456789001',
  'ir120170000000123456789001',
  'TR33 0006 1005 1978 6457 8413 26',
  'tr33 0006 1005 1978 6457 8413 26',
  'DE89 3704 0044 0532 0130 00',
  'GB29 NWBK 6016 1331 9268 19',
  // 24 digits right after the word.
  'شبا ۱۲۰۱۷۰۰۰۰۰۰۰۱۲۳۴۵۶۷۸۹۰۰۱',
  'sheba: 120170000000123456789001',
  'IBAN 120170000000123456789001',
  // Wallet addresses.
  '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
  'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
  'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
];
const LINK = [
  'https://example.org/a',
  'http://x',
  'see www.site',
  '\uff57\uff57\uff57\uff0eexample',
  'go to example.com',
  'my-site.ir please',
  'bit.ly/abc',
  'site.app',
  'join foo.gg',
  '@gmail.com',
  't.me/kim',
  'wa.me/989123456789',
  'telegram.me/kim',
  'see kimsplace.me',
  'kimsplace.me/about',
  'go to site.to.',
  // Messenger hosts written apart or with the dot in brackets.
  't. me/john',
  't[.]me/john',
  't .me/john',
  't.me /john',
  't(.)me/kim',
  'telegram[.]me/kim',
];
const CONTACT = [
  '0912 345 6789',
  '+98 912 345 6789',
  '09123456789',
  '0912-345-6789',
  // Persian digits, alone and mixed with Latin ones.
  '۰۹۱۲۳۴۵۶۷۸۹',
  '۰۹۱۲ ۳۴۵ ۶۷۸۹',
  '۰۹۱۲-۳۴۵-۶۷۸۹',
  '+۹۸ ۹۱۲ 345 6789',
  'شماره‌ام ۰۹۱۲۳۴۵۶۷۸۹',
  // Up to three separators of any kind between the groups, zero-width marks, full-width digits.
  '0912  345  6789',
  '0912 - 345 - 6789',
  '(0912) 345 6789',
  '0912/345/6789',
  '0912,345,6789',
  '۰۹۱۲،۳۴۵،۶۷۸۹',
  '0912\u200c345\u200c6789',
  '۰۹۱۲\u200c۳۴۵\u200c۶۷۸۹',
  '0912\u200e345\u200e6789',
  '\uff10\uff19\uff11\uff12\uff13\uff14\uff15\uff16\uff17\uff18\uff19',
  // Without the trunk zero, after a country code with or without its plus, landlines.
  '912 345 6789',
  '+90 532 123 45 67',
  '0098 912 345 6789',
  '98 912 345 6789',
  '021 8877 6655',
  '0212 123 45 67',
  'x@gmail.com',
  'x\uff20gmail.com',
  'write to me@mail.example.com',
  'name.surname@uni.ac',
  // Dashes of every kind and the middle dot between the groups.
  '0912\u2013345\u20136789',
  '0912\u2014345\u20146789',
  '0912\u2212345\u22126789',
  '0912\u00b7345\u00b76789',
  // Shaped like a date but not one.
  '0912-34-56-789',
  '0912.34.56.789',
  // Single-digit groups, and a country code without its plus or any separator.
  '0912 345 6 7 8 9',
  '09 1 2 345 6789',
  '0 9 1 2 3 4 5 6 7 8 9',
  '989123456789',
  // Handles, alone or after a messenger's name.
  '@john_k',
  'ig: john_k',
  'insta - kim.k',
  'telegram id john_k',
  'discord=kim_k',
  'آیدی تلگرامم john_k',
  'اینستام: kim_k',
  'واتس\u200cاپ: kim_k',
];
/** Amounts written in thousands groups, in Latin, Persian and Arabic-Indic digits: never a phone number. */
const AMOUNTS = [
  '\u06f1\u06f0\u06f0.\u06f0\u06f0\u06f0.\u06f0\u06f0\u06f0 \u062a\u0648\u0645\u0627\u0646',
  '1.000.000.000 TL',
  '100 000 000 toman',
  '1,000,000,000',
  '125.000.000,00 TL',
  '12 500 000 000',
  '\u06f1\u06f0\u06f0\u066c\u06f0\u06f0\u06f0\u066c\u06f0\u06f0\u06f0',
  '\u06f5\u06f0 \u06f0\u06f0\u06f0 \u06f0\u06f0\u06f0',
  '\u0662\u0660\u0660\u066c\u0660\u0660\u0660\u066c\u0660\u0660\u0660',
  '\u0661\u0660\u0660.\u0660\u0660\u0660.\u0660\u0660\u0660',
  'between 2.500.000 and 3.000.000.000',
  '950,000,000.5',
  '100 000 000 000 000',
  '2 050 000 000 000 000',
  '9500000000 تومان',
];
/** Phone numbers beside them, written as people write them. */
const PHONES = [
  '09121234567',
  '+98 912 123 4567',
  '0912 123 4567',
  '+90 532 123 45 67',
  '0 532 123 45 67',
  '90 532 123 45 67',
  '+34 612 345 678',
  '\u06f0\u06f9\u06f1\u06f2\u06f1\u06f2\u06f3\u06f4\u06f5\u06f6\u06f7',
  '\u0660\u0669\u0661\u0662\u0661\u0662\u0663\u0664\u0665\u0666\u0667',
  '100.000.000 09121234567',
];
const NONE = [
  'hello',
  'سلام',
  '12345678',
  '۱۲۳۴۵۶۷۸',
  'a.b',
  'example.c',
  'example.community',
  'foo@bar',
  'wallets',
  'btcx',
  'giftcards',
  '1 2 3',
  'left',
  'پول',
  'پول ندارم',
  'شبا',
  'شبانه',
  'AB12 CDEF GHIJ KLMN',
  // Dates, times, years, ages, sizes and an income are not phone numbers.
  '12.05.2024 10:30',
  '2024-05-12 10:30',
  '۱۴۰۳.۰۵.۱۲ ۱۰:۳۰',
  '05.06.2024 09:30',
  '1403/05/12 09:30',
  '2019 2020 2021',
  'ages 25 26 27 28 29',
  'درآمد ماهانه ۱۵۰۰۰۰۰۰۰ تومان',
  'I am 1.80 and 75 kg',
  '180 cm, born 1370',
  '0 1 2 3 4 5 6 7 8 9',
  '1.2.3.4.5.6.7.8.9',
  '+ + + + + + + + +',
  '1234 5678 9012 3456 7890',
  // Year lists, score lists, opening hours and sixteen digits that fail the Luhn check.
  '2019 2020 2021 2022',
  '۱۳۹۹ ۱۴۰۰ ۱۴۰۱ ۱۴۰۲',
  'open 0800 1200 1600 2000',
  '6037 9912 3456 7890',
  '90, 55, 70, 80, 65, 75',
  '۹۸، ۹۹، ۱۴۰۰، ۱۴۰۱',
  '98, 92, 87, 75, 66, 54',
  '95 80 70 65 90',
  // Amounts with a currency word and its endings, and round amounts after a plus.
  'خونه ۹۵۰۰۰۰۰۰۰۰ تومنه',
  'وام ۵۰۰۰۰۰۰۰۰۰ ریالی',
  '9500000000 تومانی',
  '9500000000 ریاله',
  "5321234567 TL'ye",
  "5321234567 TL'lik",
  '5321234567 liralık',
  '5321234567 لیره',
  '+10000000 views',
  '+100 200 300 400',
  // A messenger's name without a handle, a money word alone, and an at sign before a number.
  'تلگرام دارم',
  'واتساپ بده',
  'do you have insta?',
  'بله: john_k',
  'بده',
  'send me a pic',
  'see you @ 5',
  'usually @home on sundays',
  'busy @work till 6',
  'Gym @night',
  // Words that end in `.me` or `.to`, and technology names, are not links.
  'salam.to chetori?',
  'merci.to chi?',
  'nice to meet you.me too',
  'ASP.NET developer',
  'vb.net and ado.net',
  'socket.io fan',
  'node.js',
  'ASP.NET/C# developer',
  'VB.NET/ASP.NET dev',
  'Socket.IO/Node dev',
  'socket.io/docs',
  'merci.to?',
  'khobam merci.to?',
  'is it you.to?',
  'it. me/you',
];

describe('risky patterns', () => {
  it('are named money, link and contact, in that order', () => {
    expect(riskyCategories).toEqual(['money', 'link', 'contact']);
  });

  it('name the category of a text', () => {
    for (const text of [...MONEY, ...ACCOUNTS]) expect(riskyCategoryOf(text), text).toBe('money');
    for (const text of LINK) expect(riskyCategoryOf(text), text).toBe('link');
    for (const text of CONTACT) expect(riskyCategoryOf(text), text).toBe('contact');
    for (const text of NONE) expect(riskyCategoryOf(text), text).toBeNull();
  });

  it('keep no state between calls', () => {
    for (const text of [...MONEY, ...ACCOUNTS, ...LINK, ...CONTACT, ...PHONES, ...NONE]) {
      const first = riskyCategoriesOf(text);
      expect(riskyCategoriesOf(text), text).toEqual(first);
      expect(riskyCategoriesOf(text), text).toEqual(first);
    }
  });

  it('pick the first category in order: money, then link, then contact', () => {
    expect(riskyCategoryOf('usdt to foo.com or 09123456789')).toBe('money');
    expect(riskyCategoryOf('foo.com or 09123456789')).toBe('link');
    expect(riskyCategoryOf('09123456789 or x@gmail.com')).toBe('contact');
    // An e-mail address is contact; a domain beside it is still a link.
    expect(riskyCategoryOf('x@gmail.com')).toBe('contact');
    expect(riskyCategoryOf('x@kimsplace.me')).toBe('contact');
    expect(riskyCategoryOf('x@gmail.com or foo.com')).toBe('link');
    expect(riskyCategoryOf('https://user@host.example/x')).toBe('link');
  });

  it('never take an amount in thousands groups for a phone number, and still take phone numbers', () => {
    for (const text of AMOUNTS) {
      expect(riskyCategoryOf(text), text).toBeNull();
      expect(riskyPattern(text), text).toBe(false);
    }
    for (const text of PHONES) expect(riskyCategoryOf(text), text).toBe('contact');
    // Beside money words the text is money; beside a phone number, a contact.
    expect(riskyCategoryOf('1.000.000.000 TL to my wallet')).toBe('money');
    expect(riskyCategoryOf('100 000 000 toman, call 0912 123 4567')).toBe('contact');
    expect(riskyCategoryOf('call 0912 345 6789 100 toman')).toBe('contact');
  });

  it('read a card number or an IBAN as money, never as a contact', () => {
    for (const text of ACCOUNTS) expect(riskyCategoriesOf(text), text).toEqual(['money']);
    expect(riskyCategoriesOf('card 6037 9975 9988 6745, call 0912 345 6789')).toEqual(['money', 'contact']);
    expect(riskyCategoriesOf('sheba IR120170000000123456789001 or x@gmail.com')).toEqual(['money', 'contact']);
    expect(riskyCategoriesOf('0x71C7656EC7ab88b098defB751B7401B5f6d8976F or @john_k')).toEqual(['money', 'contact']);
  });

  it('list every category a text matches, in order', () => {
    expect(riskyCategoriesOf('usdt to foo.com or 09123456789')).toEqual(['money', 'link', 'contact']);
    expect(riskyCategoriesOf('foo.com or x@gmail.com')).toEqual(['link', 'contact']);
    expect(riskyCategoriesOf('my wallet')).toEqual(['money']);
    expect(riskyCategoriesOf('کیف پولت رو بفرست به t.me/kim')).toEqual(['money', 'link']);
    expect(riskyCategoriesOf('wa.me/989123456789')).toEqual(['link', 'contact']);
    expect(riskyCategoriesOf('0912 345 6789')).toEqual(['contact']);
    expect(riskyCategoriesOf('hello')).toEqual([]);
    expect(riskyCategoriesOf('nice to meet you.me too')).toEqual([]);
  });

  it('tell contact details (a link, a contact, a card number or an IBAN) from money words alone', () => {
    for (const text of [...LINK, ...CONTACT, ...PHONES, ...ACCOUNTS, 'usdt at foo.com', 'usdt to 6037 9975 9988 6745']) expect(holdsContactDetails(text), text).toBe(true);
    for (const text of [...MONEY, ...AMOUNTS, ...NONE]) expect(holdsContactDetails(text), text).toBe(false);
  });

  it('read a normalised copy of the text', () => {
    expect(normalisePatternText('\uff10\uff19\uff11\uff12')).toBe('0912');
    expect(normalisePatternText('۰۹۱۲ ٣٤٥')).toBe('0912 345');
    expect(normalisePatternText('0912\u200c345\u200e6789')).toBe('09123456789');
    expect(normalisePatternText('a\u200cb 1\u200c x')).toBe('a\u200cb 1\u200c x');
    expect(normalisePatternText('\u0643\u064a\u0641 \u0649')).toBe('\u06a9\u06cc\u0641 \u06cc');
    expect(normalisePatternText('KR\u0130PTO kart\u0131')).toBe('KRiPTO karti');
    expect(normalisePatternText('0912\u2013345\u20146789\u2212x\u00b7y')).toBe('0912-345-6789-x-y');
  });

  it('give the same answers for a text prepared once as for the string', () => {
    for (const text of [...MONEY, ...ACCOUNTS, ...LINK, ...CONTACT, ...AMOUNTS, ...PHONES, ...NONE]) {
      const prepared = preparePatternText(text);
      expect(riskyCategoriesOf(prepared), text).toEqual(riskyCategoriesOf(text));
      expect(riskyCategoryOf(prepared), text).toBe(riskyCategoryOf(text));
      expect(riskyPattern(prepared), text).toBe(riskyPattern(text));
      expect(holdsContactDetails(prepared), text).toBe(holdsContactDetails(text));
      // Asking twice gives the same answer.
      expect(riskyCategoriesOf(prepared), text).toEqual(riskyCategoriesOf(text));
    }
  });
});

describe('the patterns that ask before a send', () => {
  it('ask money in any conversation, a link or a contact only while it is early, in order', () => {
    expect(confirmablePatterns(['money', 'link', 'contact'], true)).toEqual(['money', 'link', 'contact']);
    expect(confirmablePatterns(['money', 'link', 'contact'], false)).toEqual(['money']);
    expect(confirmablePatterns(['link', 'contact'], false)).toEqual([]);
    expect(confirmablePatterns(['contact'], true)).toEqual(['contact']);
    expect(confirmablePatterns([], true)).toEqual([]);
  });

  it('name each with the app\'s word', () => {
    expect(confirmCategoryOf.money).toBe('money');
    expect(confirmCategoryOf.link).toBe('links');
    expect(confirmCategoryOf.contact).toBe('contact');
    expect(Object.keys(confirmCategoryOf).sort()).toEqual(['contact', 'link', 'money']);
  });
});

describe('message cautions', () => {
  const sender = '123456789';
  const text = (flags: number, body: string | null, more: Partial<StoredMessage> = {}): StoredMessage => ({
    id: idAt(at),
    matchId: '77',
    senderId: sender,
    refId: null,
    kind: KIND.text,
    flags,
    body,
    ...more,
  });
  const render = (m: StoredMessage) => messageOf({ publicIds: ids }, m);

  it('use flag 128 for a term let through', () => {
    expect(messageFlags.code('harsh')).toBe(128);
    expect(FLAG.harsh).toBe(128);
    expect(messageFlags.name(128)).toBe('harsh');
  });

  it('say harsh for flag 4 or 128, whatever the body matches', () => {
    expect(render(text(FLAG.risky | FLAG.harsh, 'you idiot')).caution).toBe('harsh');
    expect(render(text(FLAG.risky | FLAG.warned, 'you idiot')).caution).toBe('harsh');
    expect(render(text(FLAG.harsh, 'you idiot')).caution).toBe('harsh');
    expect(render(text(FLAG.warned, 'you idiot')).caution).toBe('harsh');
    expect(render(text(FLAG.risky | FLAG.harsh, 'send usdt to foo.com')).caution).toBe('harsh');
  });

  it('name the first category the body matches for a risky message only', () => {
    expect(render(text(FLAG.risky, 'send usdt please')).caution).toBe('money');
    expect(render(text(FLAG.risky, 'see example.com')).caution).toBe('link');
    expect(render(text(FLAG.risky, 'call 0912 345 6789')).caution).toBe('contact');
    expect(render(text(FLAG.risky, '۰۹۱۲۳۴۵۶۷۸۹')).caution).toBe('contact');
    expect(render(text(FLAG.risky, 'x@gmail.com')).caution).toBe('contact');
    // An amount is not a phone number: money talk gives money (or no caution at all), never contact.
    expect(render(text(FLAG.risky, 'send 1.000.000.000 TL to my wallet')).caution).toBe('money');
    for (const amount of AMOUNTS) expect(render(text(FLAG.risky, amount)), amount).not.toHaveProperty('caution');
    expect(render(text(FLAG.risky, '+90 532 123 45 67')).caution).toBe('contact');
    // A stored message is read with the patterns of the day: a card number is money, a word ending in `.me` nothing.
    expect(render(text(FLAG.risky, 'card 6037 9975 9988 6745')).caution).toBe('money');
    expect(render(text(FLAG.risky, 'IR12 0170 0000 0012 3456 7890 01')).caution).toBe('money');
    expect(render(text(FLAG.risky, 'nice to meet you.me too'))).not.toHaveProperty('caution');
    expect(render(text(FLAG.risky, '1.2.3.4.5.6.7.8.9'))).not.toHaveProperty('caution');
    // Risky without a match in the body (a rule changed since), and a match without the flag: none.
    expect(render(text(FLAG.risky, 'hello'))).not.toHaveProperty('caution');
    expect(render(text(0, 'see example.com'))).not.toHaveProperty('caution');
    expect(render(text(0, 'hello'))).not.toHaveProperty('caution');
    // Another bit alone gives none.
    expect(render(text(FLAG.viewOnce, 'send usdt'))).not.toHaveProperty('caution');
  });

  it('carry it on the wire with the body, as the schema allows', () => {
    const wire = messageOf({ publicIds: ids }, text(FLAG.risky | FLAG.harsh, 'Answer me now.'), { clientId: 'c-1' });
    expect(wire).toEqual({
      id: idAt(at),
      conversationId: '77',
      senderId: ids.user.encode(sender),
      clientId: 'c-1',
      kind: 'text',
      body: 'Answer me now.',
      caution: 'harsh',
      at: '2026-12-12T10:00:00.000Z',
    });
    expect(messageSchema.parse(wire)).toEqual(wire);
    expect(messageCautionSchema.options).toEqual(['harsh', 'money', 'link', 'contact']);
    expect(messageSchema.safeParse({ ...wire, caution: 'other' }).success).toBe(false);
  });

  it('give none to a hidden message, a removed or taken-back body, or an empty one', () => {
    for (const flags of [FLAG.hidden | FLAG.risky, FLAG.hidden | FLAG.risky | FLAG.harsh, FLAG.hidden | FLAG.warned]) {
      const wire = render(text(flags, 'send usdt'));
      expect(wire).not.toHaveProperty('caution');
      expect(wire).not.toHaveProperty('body');
    }
    expect(render(text(FLAG.bodyRemoved | FLAG.risky | FLAG.harsh, null))).not.toHaveProperty('caution');
    expect(render(text(FLAG.bodyRemoved | FLAG.risky, 'send usdt'))).not.toHaveProperty('caution');
    // A history page gives a body its sender took back as null before the clear job runs.
    expect(render(text(FLAG.risky | FLAG.harsh, null))).not.toHaveProperty('caution');
    expect(render(text(FLAG.risky | FLAG.harsh, ''))).not.toHaveProperty('caution');
  });

  it('never give one to another kind, whatever its flags', () => {
    const all = FLAG.risky | FLAG.warned | FLAG.harsh;
    const others: StoredMessage[] = [
      text(all, encodeImageBody({ mime: 'image/webp', width: 800, height: 600, blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj' }), { kind: KIND.image, refId: '555' }),
      text(all, encodeVoiceBody({ mime: 'audio/mp4', durationMs: 2_000 }), { kind: KIND.voice, refId: '556' }),
      text(all, encodeGifBody('gp:abc', 200, 100), { kind: KIND.gif }),
      text(all, '❤️', { kind: KIND.reaction, refId: '558' }),
      text(all, null, { kind: KIND.unsend, refId: '558' }),
      text(all, encodeCallLineBody({ kind: 'audio', outcome: 'completed', durationSeconds: 5, placedMs: at - 10_000 }), { kind: KIND.call, refId: '559' }),
    ];
    for (const m of others) {
      expect(cautionOf(m), String(m.kind)).toBeUndefined();
      expect(render(m), String(m.kind)).not.toHaveProperty('caution');
    }
  });

  it('give a like note the caution of its body, worked out on read when no bit is stored', () => {
    const note = (flags: number, body: string | null) => text(flags, body, { kind: KIND.likeNote, refId: '557' });
    const harsh = (body: string) => body.includes('idiot');
    // Written without a flag (the writer has no banned terms): its patterns, and a banned term when the reader's check is given.
    expect(render(note(0, 'send usdt please')).caution).toBe('money');
    expect(render(note(0, 'see example.com')).caution).toBe('link');
    expect(render(note(0, 'call 0912 345 6789')).caution).toBe('contact');
    expect(render(note(0, 'you idiot'))).not.toHaveProperty('caution');
    expect(messageOf({ publicIds: ids, harsh }, note(0, 'you idiot')).caution).toBe('harsh');
    expect(messageOf({ publicIds: ids, harsh }, note(0, 'idiot, send usdt')).caution).toBe('harsh');
    expect(messageOf({ publicIds: ids, harsh }, note(0, 'That view!'))).not.toHaveProperty('caution');
    expect(render(note(0, 'That view!'))).not.toHaveProperty('caution');
    // Stored bits win, as on a text message.
    expect(render(note(FLAG.risky | FLAG.harsh, 'hello')).caution).toBe('harsh');
    expect(render(note(FLAG.warned, 'hello')).caution).toBe('harsh');
    expect(render(note(FLAG.risky, 'see example.com')).caution).toBe('link');
    expect(render(note(FLAG.risky, 'hello'))).not.toHaveProperty('caution');
    // Hidden or taken back: none.
    expect(render(note(FLAG.hidden, 'send usdt'))).not.toHaveProperty('caution');
    expect(render(note(FLAG.bodyRemoved, null))).not.toHaveProperty('caution');
    expect(render(note(0, ''))).not.toHaveProperty('caution');
    const wire = messageOf({ publicIds: ids, harsh }, note(0, 'you idiot'));
    expect(wire).toMatchObject({ kind: 'like_note', body: 'you idiot', caution: 'harsh', refId: '557' });
    expect(messageSchema.parse(wire)).toEqual(wire);
    // A text message never uses the check: its bits say it.
    expect(messageOf({ publicIds: ids, harsh }, text(0, 'you idiot'))).not.toHaveProperty('caution');
  });

  it('keep flag 128 through a wb:msg entry', () => {
    const m = text(FLAG.risky | FLAG.harsh, 'you idiot');
    const flat = messageEntryFields(m);
    const fields: Record<string, string> = {};
    for (let i = 0; i < flat.length; i += 2) fields[flat[i]!] = flat[i + 1]!;
    expect(parseMessageEntry(fields)).toEqual(m);
  });
});

describe('a text screened without a question', () => {
  it('is risky and harsh for a term of severity 1 or 2, risky for a pattern, never warned', () => {
    expect(unaskedFlagsOf(0, 'hello')).toBe(0);
    expect(unaskedFlagsOf(0, 'send usdt please')).toBe(FLAG.risky);
    expect(unaskedFlagsOf(0, preparePatternText('see example.com'))).toBe(FLAG.risky);
    expect(unaskedFlagsOf(1, 'you idiot')).toBe(FLAG.risky | FLAG.harsh);
    expect(unaskedFlagsOf(2, 'guaranteed profit at example.com')).toBe(FLAG.risky | FLAG.harsh);
    for (const severity of [0, 1, 2]) expect(unaskedFlagsOf(severity, 'send usdt') & FLAG.warned, String(severity)).toBe(0);
    // The flags read back as the caution the recipient sees.
    expect(cautionOf({ kind: KIND.text, flags: unaskedFlagsOf(1, 'you idiot'), body: 'you idiot' })).toBe('harsh');
    for (const [body, caution] of [
      ['send usdt please', 'money'],
      ['see example.com', 'link'],
      ['call 0912 345 6789', 'contact'],
    ] as const) {
      expect(cautionOf({ kind: KIND.text, flags: unaskedFlagsOf(0, body), body }), body).toBe(caution);
    }
    expect(cautionOf({ kind: KIND.text, flags: unaskedFlagsOf(0, 'hello'), body: 'hello' })).toBeUndefined();
  });

  it('has the caution of its body when no flag is stored (a like\'s comment)', () => {
    expect(textCautionOf('send usdt please')).toBe('money');
    expect(textCautionOf('see example.com')).toBe('link');
    expect(textCautionOf('call 0912 345 6789')).toBe('contact');
    expect(textCautionOf('That view!')).toBeUndefined();
    expect(textCautionOf('')).toBeUndefined();
    expect(textCautionOf('you idiot')).toBeUndefined();
    expect(textCautionOf('you idiot', (t) => t.includes('idiot'))).toBe('harsh');
    expect(textCautionOf('send usdt, idiot', (t) => t.includes('idiot'))).toBe('harsh');
    expect(textCautionOf('send usdt', () => false)).toBe('money');
  });
});
