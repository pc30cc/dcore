import { describe, expect, it } from 'vitest';
import { messageCautionSchema, messageSchema } from '../../src/api/common.js';
import { messageFlags } from '../../src/codes.js';
import { composeId } from '../../src/ids.js';
import {
  cautionOf,
  createPublicIds,
  encodeCallLineBody,
  encodeGifBody,
  encodeImageBody,
  encodeVoiceBody,
  FLAG,
  KIND,
  messageEntryFields,
  messageOf,
  parseMessageEntry,
  RISKY_PATTERNS,
  riskyCategories,
  riskyCategoryOf,
  riskyPattern,
  type StoredMessage,
} from '../../src/server/index.js';

const ids = createPublicIds(Buffer.alloc(32, 7).toString('base64url'), Buffer.alloc(32, 9).toString('base64url'));
const at = Date.UTC(2026, 11, 12, 10, 0, 0, 0);
const idAt = (ms: number, seq = 0) => composeId({ ms, generator: 3, sequence: seq }).toString();

/** The send path's four patterns before they were named, as one flat list (the flag's reference). */
const BEFORE = [
  /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]{2,}\.(com|net|org|ir|me|io|app|link|ly|to|gg)\b/i,
  /[^\s@]+@[^\s@]+\.[a-z]{2,}/i,
  /(?:[+۰-۹0-9][\s.-]?){9,}/,
  /\b(usdt|bitcoin|btc|crypto|wallet|iban|paypal|western union|gift ?card)\b/i,
];

const MONEY = ['send me usdt', 'BTC only', 'my Bitcoin', 'crypto?', 'wallet address', 'your IBAN', 'PayPal me', 'via western union', 'a gift card', 'a giftcard'];
const LINK = ['https://example.org/a', 'http://x', 'see www.site', 'go to example.com', 'my-site.ir please', 'bit.ly/abc', 'site.app', 'join foo.gg', '@gmail.com'];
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
  'x@gmail.com',
  'write to me@mail.example.com',
  'name.surname@uni.ac',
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
];
/** Phone numbers beside them, written as people write them; a card number or an IBAN still reads as one. */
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
  '6037 9912 3456 7890',
  'IR12 0170 0000 0012 3456 7890 01',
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
];

describe('risky patterns', () => {
  it('are named money, link and contact, in that order', () => {
    expect(riskyCategories).toEqual(['money', 'link', 'contact']);
    expect(Object.keys(RISKY_PATTERNS).sort()).toEqual(['contact', 'link', 'money']);
    for (const patterns of Object.values(RISKY_PATTERNS)) for (const pattern of patterns) expect(pattern.global || pattern.sticky).toBe(false);
  });

  it('name the category of a text', () => {
    for (const text of MONEY) expect(riskyCategoryOf(text), text).toBe('money');
    for (const text of LINK) expect(riskyCategoryOf(text), text).toBe('link');
    for (const text of CONTACT) expect(riskyCategoryOf(text), text).toBe('contact');
    for (const text of NONE) expect(riskyCategoryOf(text), text).toBeNull();
  });

  it('pick the first category in order: money, then link, then contact', () => {
    expect(riskyCategoryOf('usdt to foo.com or 09123456789')).toBe('money');
    expect(riskyCategoryOf('foo.com or 09123456789')).toBe('link');
    expect(riskyCategoryOf('09123456789 or x@gmail.com')).toBe('contact');
    // An e-mail address is contact; a domain beside it is still a link.
    expect(riskyCategoryOf('x@gmail.com')).toBe('contact');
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
  });

  it('flag exactly what the four unnamed patterns flagged, amounts in thousands groups aside', () => {
    // The amounts are what changed: those of nine digits or more after a dot or a space were phone numbers before.
    for (const text of [AMOUNTS[0]!, '1.000.000.000 TL', '100 000 000 toman', '12 500 000 000']) expect(BEFORE.some((pattern) => pattern.test(text)), text).toBe(true);
    const corpus = [
      ...MONEY,
      ...LINK,
      ...CONTACT,
      ...NONE,
      'x@www.1',
      'a@b.co',
      'mail a@bc.com',
      'a @gmail.com',
      '@@gmail.com',
      'x@@gmail.com',
      'x@y@gmail.com',
      'ab@cd.ef.gg',
      '۰۹۱۲۳۴۵۶',
      '+ + + + + + + + +',
      '1.2.3.4.5.6.7.8.9',
      'Wallet: x@gmail.com',
    ];
    for (const text of corpus) expect(riskyPattern(text), text).toBe(BEFORE.some((pattern) => pattern.test(text)));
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
      text(all, 'usdt', { kind: KIND.likeNote, refId: '557' }),
      text(all, '❤️', { kind: KIND.reaction, refId: '558' }),
      text(all, null, { kind: KIND.unsend, refId: '558' }),
      text(all, encodeCallLineBody({ kind: 'audio', outcome: 'completed', durationSeconds: 5, placedMs: at - 10_000 }), { kind: KIND.call, refId: '559' }),
    ];
    for (const m of others) {
      expect(cautionOf(m), String(m.kind)).toBeUndefined();
      expect(render(m), String(m.kind)).not.toHaveProperty('caution');
    }
  });

  it('keep flag 128 through a wb:msg entry', () => {
    const m = text(FLAG.risky | FLAG.harsh, 'you idiot');
    const flat = messageEntryFields(m);
    const fields: Record<string, string> = {};
    for (let i = 0; i < flat.length; i += 2) fields[flat[i]!] = flat[i + 1]!;
    expect(parseMessageEntry(fields)).toEqual(m);
  });
});
