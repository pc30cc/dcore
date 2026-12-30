import {
  adminBannedTermStarterLoad,
  contentStarterLoad,
  type AdminBannedTermRow,
  type BannedTermInput,
  type ContentFieldRow,
  type ContentPromptRow,
  type PoolClient,
} from '@app/db';
import { bannedTermMatch, FIELDS_MAX, fieldType, promptKind, STARTER_FIELDS, STARTER_PROMPTS, STARTER_TERMS } from '@app/shared';
import type { AuditTrail } from './audit.js';
import { checkFieldRules, createdFieldState, fieldWriteOf, needsSlot } from './fieldRules.js';
import { checkedTerm, rulesOf } from './termRules.js';

/**
 * The starter lists of a new service: what a profile asks, and the banned
 * terms. The panel's two buttons and the command (`scripts/starter-load.ts`)
 * add them here, in their own transaction with an audit row of counts, and
 * only what is missing: a second time adds nothing and records nothing.
 *
 * Both lists are written as the create paths write one entry, checked by the
 * same rules; an entry that broke one is a 422 before anything is written.
 */

function starterFields() {
  return STARTER_FIELDS.map((body) => {
    const state = createdFieldState(body);
    checkFieldRules(state);
    return { key: body.key, type: fieldType.code(body.kind), write: fieldWriteOf(state, false), assignSlot: needsSlot(state) };
  });
}

function starterPrompts() {
  return STARTER_PROMPTS.map((prompt) => ({ kind: promptKind.code(prompt.kind), i18n: { ...prompt.texts } }));
}

function starterTerms(): Omit<BannedTermInput, 'active'>[] {
  return STARTER_TERMS.map((entry, i) => {
    const matchKind = bannedTermMatch.code(entry.match);
    checkedTerm(entry.term, matchKind, `/${i}/term`);
    return { term: entry.term, matchKind, locale: entry.locale, rules: rulesOf(entry.places) };
  });
}

export interface StarterCatalogue {
  fields: ContentFieldRow[];
  prompts: ContentPromptRow[];
  /** The keys of the fields left out, and how many prompts were. */
  skipped: { fields: string[]; prompts: number };
}

/** Adds the fields and prompts that are missing. */
export async function addStarterCatalogue(tx: PoolClient, trail: AuditTrail, adminId: number | null): Promise<StarterCatalogue> {
  const fields = starterFields();
  const prompts = starterPrompts();
  const loaded = await contentStarterLoad(tx, { fields, prompts, adminId, maxFields: FIELDS_MAX });
  const keys = new Set(loaded.fields.map((field) => field.key));
  const skipped = { fields: fields.filter((field) => !keys.has(field.key)).map((field) => field.key), prompts: prompts.length - loaded.prompts.length };
  if (loaded.fields.length === 0 && loaded.prompts.length === 0) {
    trail.unchanged();
  } else {
    trail.record({
      action: 'content.starter_load',
      target: 'none',
      detail: { fields: loaded.fields.length, prompts: loaded.prompts.length, skipped: { fields: skipped.fields.length, prompts: skipped.prompts } },
    });
  }
  return { ...loaded, skipped };
}

/** Adds the banned terms that are missing; how many were there already. */
export async function addStarterTerms(tx: PoolClient, trail: AuditTrail, adminId: number | null): Promise<{ terms: AdminBannedTermRow[]; skipped: number }> {
  const given = starterTerms();
  const terms = await adminBannedTermStarterLoad(tx, { terms: given, adminId });
  const skipped = given.length - terms.length;
  if (terms.length === 0) trail.unchanged();
  else trail.record({ action: 'safety.terms_starter_load', target: 'none', detail: { added: terms.length, skipped } });
  return { terms, skipped };
}
