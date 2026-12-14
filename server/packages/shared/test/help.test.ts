import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HELP_LIMITS,
  adminHelpCreateSchema,
  adminHelpOrderSchema,
  adminHelpUpdateSchema,
  auditTarget,
  helpArticleStatus,
  helpDocumentSchema,
  helpIdFits,
  helpLanguages,
  helpQuerySchema,
  helpTextNamesStore,
  helpTextsSchema,
  helpTopic,
  helpTopicOrder,
  responseSchemas,
} from '../src/index.js';

/**
 * The help page's shared contract: the public query and document (and its
 * fixture), the topics' codes and order, the panel's text rules (one-line
 * questions, no control or invisible format characters but ZWNJ and ZWJ, no
 * store named outside a store's subscriptions article) and the audit target.
 */

const fixture = JSON.parse(readFileSync(new URL('../fixtures/v1/help.json', import.meta.url), 'utf8')) as unknown;

describe('the public help document', () => {
  it('is asked for by store and language only', () => {
    expect(helpQuerySchema.parse({ store: 'bazaar', locale: 'fa' })).toEqual({ store: 'bazaar', locale: 'fa' });
    expect(helpQuerySchema.safeParse({ store: 'app_store', locale: 'fa' }).success).toBe(false);
    expect(helpQuerySchema.safeParse({ store: 'play', locale: 'de' }).success).toBe(false);
    expect(helpQuerySchema.safeParse({ store: 'play' }).success).toBe(false);
  });

  it('is exactly {v, topics: [{topic, articles: [{id, question, answer}]}]}, as its fixture', () => {
    expect(responseSchemas.help).toBe(helpDocumentSchema);
    const doc = helpDocumentSchema.parse(fixture);
    expect(Object.keys(doc).sort()).toEqual(['topics', 'v']);
    expect(doc.topics.length).toBeGreaterThan(0);
    for (const topic of doc.topics) {
      expect(Object.keys(topic).sort()).toEqual(['articles', 'topic']);
      for (const article of topic.articles) expect(Object.keys(article).sort()).toEqual(['answer', 'id', 'question']);
    }
    expect(helpDocumentSchema.safeParse({ v: 1, topics: [{ topic: 'billing', articles: [] }] }).success).toBe(false);
    expect(helpDocumentSchema.safeParse({ v: 1, topics: [{ topic: 'account', articles: [{ id: '1', question: 'q', answer: 'a' }] }] }).success).toBe(false);
  });

  it('names its topics with fixed codes, in the app’s order', () => {
    expect(helpTopicOrder).toEqual(['account', 'profile', 'matching', 'chat_calls', 'safety', 'subscriptions', 'privacy', 'sign_in']);
    expect(helpTopicOrder.map((topic) => helpTopic.code(topic))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([helpArticleStatus.code('draft'), helpArticleStatus.code('published')]).toEqual([1, 2]);
    expect(auditTarget.code('help_article')).toBe(25);
  });
});

describe('the panel’s help texts', () => {
  const texts = (question: string, answer = 'An answer.') => helpTextsSchema.safeParse({ en: { question, answer } });

  it('trims, and keeps each part within its length', () => {
    expect(helpTextsSchema.parse({ fa: { question: '  چطور؟ ', answer: ' این‌طور.\n' } })).toEqual({ fa: { question: 'چطور؟', answer: 'این‌طور.' } });
    expect(texts('q'.repeat(HELP_LIMITS.questionMax)).success).toBe(true);
    expect(texts('q'.repeat(HELP_LIMITS.questionMax + 1)).success).toBe(false);
    expect(texts('q', 'a'.repeat(HELP_LIMITS.answerMax + 1)).success).toBe(false);
    expect(helpTextsSchema.safeParse({ en: { question: 'q', answer: 'a', link: 'x' } }).success).toBe(false);
    expect(helpTextsSchema.safeParse({ de: { question: 'q', answer: 'a' } }).success).toBe(false);
  });

  it('takes a question on one line, an answer on several, and no control or invisible format character but ZWNJ and ZWJ', () => {
    expect(texts('Two\nlines').success).toBe(false);
    expect(texts('Tab\there').success).toBe(false);
    expect(texts('One line', 'First\nsecond').success).toBe(true);
    expect(texts('One line', 'Bell\u0007').success).toBe(false);
    for (const mark of ['\u200e', '\u200f', '\u202a', '\u202e', '\u2066', '\u2069', '\ufeff']) {
      expect(texts(`Mark${mark}here`).success, JSON.stringify(mark)).toBe(false);
      expect(texts('q', `Mark${mark}here`).success, JSON.stringify(mark)).toBe(false);
    }
    expect(texts('می‌خواهم', 'می‌شود\u200d').success).toBe(true);
  });

  it('names no store but in a subscriptions article made for that store', () => {
    expect(helpTextNamesStore('Pay in Google Play.', 'account', null)).toBe(true);
    expect(helpTextNamesStore('Pay in Google Play.', 'subscriptions', null)).toBe(true);
    expect(helpTextNamesStore('Pay in Google Play.', 'subscriptions', 'play')).toBe(false);
    expect(helpTextNamesStore('از کافه‌بازار بخرید.', 'subscriptions', 'play')).toBe(true);
    expect(helpTextNamesStore('از کافه‌بازار بخرید.', 'subscriptions', 'bazaar')).toBe(false);
    expect(helpTextNamesStore('Get it on Myket.', 'subscriptions', 'bazaar')).toBe(true);
    expect(helpTextNamesStore('Open Settings.', 'account', null)).toBe(false);
  });

  it('reads the written languages, and the panel’s bodies', () => {
    expect(helpLanguages({ tr: { question: 'S', answer: 'Y' }, en: { question: 'Q', answer: ' ' } })).toEqual(['tr']);
    expect(adminHelpCreateSchema.parse({ topic: 'safety', store: null, texts: {} })).toEqual({ topic: 'safety', store: null, texts: {} });
    expect(adminHelpCreateSchema.safeParse({ topic: 'safety', store: 'app_store', texts: {} }).success).toBe(false);
    expect(adminHelpUpdateSchema.safeParse({ store: 'play' }).success).toBe(false);
    expect(adminHelpUpdateSchema.parse({ baseRev: 2, store: 'play' })).toEqual({ baseRev: 2, store: 'play' });
    expect(adminHelpOrderSchema.safeParse({ topic: 'account', ids: ['1', '1'] }).success).toBe(false);
    expect(adminHelpOrderSchema.safeParse({ topic: 'account', ids: ['0'] }).success).toBe(false);
    expect(adminHelpOrderSchema.safeParse({ topic: 'account', ids: [] }).success).toBe(false);
    expect(helpIdFits('2147483647')).toBe(true);
    expect(helpIdFits('2147483648')).toBe(false);
    expect(helpIdFits('01x')).toBe(false);
  });
});
