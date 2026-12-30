import { describe, expect, it } from 'vitest';
import {
  adminConfigKeys,
  appConfigFallbacks,
  appConfigSchemas,
  configSchema,
  locales,
  OPENER_IDEAS_COUNT,
  OPENER_IDEAS_DEFAULT,
  OPENER_MAX,
  openerIdeasSchema,
  openerLine,
  openerRequestSchema,
} from '../src/index.js';

/** The opening question: what is stored of what a person types, and the questions the app offers to start from. */
describe('the opening question', () => {
  it('is one line, whatever white space it was typed with', () => {
    expect(openerLine('  بهترین چای\n\n زندگیت\tکجا بود؟ ')).toBe('بهترین چای زندگیت کجا بود؟');
    // The half space is part of a Persian word, not white space.
    expect(openerLine('کجا می\u200cرفتی؟')).toBe('کجا می\u200cرفتی؟');
  });

  it('takes up to 120 characters after that, needs a letter, and refuses control characters', () => {
    const parse = (text: string) => openerRequestSchema.safeParse({ text });
    expect(parse(`  ${'چ'.repeat(OPENER_MAX)}  `).data).toEqual({ text: 'چ'.repeat(OPENER_MAX) });
    // Counted as the database counts them: an emoji outside the BMP is one character.
    expect(parse(`چ${'🧿'.repeat(OPENER_MAX - 1)}`).success).toBe(true);
    for (const text of ['چ'.repeat(OPENER_MAX + 1), '', ' \n ', '\u200c', '؟!', '🧿🧿', 'یک\u0000دو']) expect(parse(text).success, JSON.stringify(text)).toBe(false);
  });

  it('is on by default, with three to six suggested questions written in every language', () => {
    expect(appConfigFallbacks['profile.opener']).toEqual({ enabled: true });
    expect(appConfigSchemas['profile.opener'].safeParse({ enabled: 'yes' }).success).toBe(false);
    expect(openerIdeasSchema.parse([...OPENER_IDEAS_DEFAULT])).toEqual(OPENER_IDEAS_DEFAULT);
    expect(appConfigFallbacks['profile.opener_ideas']).toEqual(OPENER_IDEAS_DEFAULT);
    for (const idea of OPENER_IDEAS_DEFAULT) {
      expect(Object.keys(idea).sort()).toEqual([...locales].sort());
      for (const text of Object.values(idea)) expect(text).toMatch(/[?؟]$/);
      // Each is a question a person could save as it is.
      for (const text of Object.values(idea)) expect(openerRequestSchema.parse({ text })).toEqual({ text });
    }
  });

  it('is edited by whoever edits the content, and off for an app that reads an older server', () => {
    for (const key of ['profile.opener', 'profile.opener_ideas'] as const) expect(adminConfigKeys[key]).toEqual({ write: 'content.write' });
    expect(configSchema.shape.opener.parse(undefined)).toEqual({ enabled: false, maxLength: OPENER_MAX, ideas: [] });
  });

  it('keeps the suggestions between three and six, each with a Persian or an English text', () => {
    const idea = { fa: 'یک؟' };
    expect(openerIdeasSchema.safeParse(Array(OPENER_IDEAS_COUNT.min - 1).fill(idea)).success).toBe(false);
    expect(openerIdeasSchema.safeParse(Array(OPENER_IDEAS_COUNT.max).fill(idea)).success).toBe(true);
    expect(openerIdeasSchema.safeParse(Array(OPENER_IDEAS_COUNT.max + 1).fill(idea)).success).toBe(false);
    expect(openerIdeasSchema.safeParse([idea, idea, { tr: 'Üç?' }]).success).toBe(false);
    expect(openerIdeasSchema.safeParse([idea, idea, { en: 'x'.repeat(OPENER_MAX + 1) }]).success).toBe(false);
  });
});
