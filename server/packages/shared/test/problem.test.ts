import { describe, expect, it } from 'vitest';
import { chatMediaFlags, errorCodeStatus, errorCodes, pausedParts, planFlagDefaults, planFlagKeys, problem, problemSchema, problemSchemaFor, problemType, toJsonPointer } from '../src/index.js';

describe('problem documents', () => {
  it('builds a valid document for every known code', () => {
    for (const code of errorCodes) {
      const doc = problem(code, { requestId: 'req-1' });
      expect(problemSchema.parse(doc)).toEqual(doc);
      expect(doc.status).toBe(errorCodeStatus[code]);
      expect(doc.type).toBe(problemType(code));
      expect(doc.type).toMatch(/^urn:problem-type:[a-z-]+$/);
    }
  });

  it('names the chat media a plan refuses, with exactly its members', () => {
    const doc = problem('chat_media_not_allowed', { extensions: { kind: 'gif', reason: 'plan' } });
    expect(doc).toMatchObject({ status: 403, title: 'Not in your plan', code: 'chat_media_not_allowed', kind: 'gif', reason: 'plan' });
    const schema = problemSchemaFor('chat_media_not_allowed');
    expect(schema.parse(doc)).toEqual(doc);
    for (const kind of Object.keys(chatMediaFlags)) expect(schema.safeParse({ ...doc, kind }).success, kind).toBe(true);
    expect(schema.safeParse({ ...doc, kind: 'image' }).success).toBe(false);
    expect(schema.safeParse({ ...doc, reason: 'disabled' }).success).toBe(false);
    expect(schema.safeParse({ ...doc, feature: 'chat_gifs' }).success).toBe(false);
    // Each kind is a plan switch that is on unless a plan turns it off.
    for (const flag of Object.values(chatMediaFlags)) {
      expect(planFlagKeys).toContain(flag);
      expect(planFlagDefaults[flag]).toBe(true);
    }
  });

  it('names the part that is closed for a while, and when it opens again where somebody said so', () => {
    const schema = problemSchemaFor('paused');
    for (const part of pausedParts) {
      const doc = problem('paused', { detail: 'A little later.', extensions: { part, until: '2026-12-30T12:30:00.000Z' } });
      expect(doc).toMatchObject({ status: 403, code: 'paused', part, until: '2026-12-30T12:30:00.000Z' });
      expect(schema.parse(doc)).toEqual(doc);
    }
    const open = problem('paused', { extensions: { part: 'sales' } });
    expect(schema.parse(open)).toEqual(open);
    expect(schema.safeParse({ ...open, part: 'campaigns' }).success).toBe(false);
    expect(problemSchemaFor('maintenance').safeParse(problem('maintenance', { extensions: { until: '2026-12-30T12:30:00.000Z' } })).success).toBe(true);
  });

  it('omits fields that were not given', () => {
    expect(Object.keys(problem('not_found'))).toEqual(['type', 'title', 'status', 'code']);
  });

  it('accepts codes a client does not know yet', () => {
    const parsed = problemSchema.parse({ type: 'urn:problem-type:new', title: 'New', status: 422, code: 'brand_new' });
    expect(parsed.code).toBe('brand_new');
  });

  it('escapes JSON Pointer segments', () => {
    expect(toJsonPointer(['photos', 0, 'id'])).toBe('/photos/0/id');
    expect(toJsonPointer(['a/b', 'c~d'])).toBe('/a~1b/c~0d');
    expect(toJsonPointer([])).toBe('');
  });
});
