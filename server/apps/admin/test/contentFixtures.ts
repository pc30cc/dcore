import type { AdminAppText, AdminField, AdminPrompt } from '@app/shared';

/** Catalogue rows and texts as the content routes answer them. */

export function field(id: number, overrides: Partial<AdminField> = {}): AdminField {
  return {
    id,
    key: `field_${id}`,
    kind: 'single',
    labels: { fa: 'تحصیلات', en: 'Education', tr: 'Eğitim' },
    options: [
      { id: 1, labels: { fa: 'دیپلم', en: 'High school', tr: 'Lise' }, active: true },
      { id: 2, labels: { fa: 'کارشناسی', en: 'Bachelor’s degree', tr: 'Lisans' }, active: true },
      { id: 3, labels: { fa: 'دکترا', en: 'Doctorate' }, active: false },
    ],
    maxChoices: null,
    min: null,
    max: null,
    unit: null,
    heightFilter: false,
    required: false,
    public: true,
    filterable: true,
    premiumFilter: true,
    sensitive: false,
    purging: false,
    active: true,
    sort: id,
    rev: 3,
    updatedAt: '2026-11-28T09:00:00.000Z',
    updatedBy: { id: '1', displayName: 'Leila Moradi' },
    ...overrides,
  };
}

export const height = (id = 2) =>
  field(id, {
    key: 'height',
    kind: 'number',
    labels: { fa: 'قد', en: 'Height', tr: 'Boy' },
    options: [],
    min: 140,
    max: 220,
    unit: 'cm',
    heightFilter: true,
    filterable: true,
    premiumFilter: false,
  });

export const job = (id = 3) => field(id, { key: 'job', kind: 'text', labels: { fa: 'شغل', en: 'Job' }, options: [], public: false, filterable: false, premiumFilter: false });

export function prompt(id: number, overrides: Partial<AdminPrompt> = {}): AdminPrompt {
  return {
    id,
    kind: 'text',
    texts: { fa: 'یک روز تعطیل خوب برای من یعنی…', en: 'My ideal day off is…', tr: 'İdeal izin günüm…' },
    active: true,
    sort: id,
    rev: 1,
    updatedAt: '2026-11-28T09:00:00.000Z',
    updatedBy: { id: '1', displayName: 'Leila Moradi' },
    ...overrides,
  };
}

export function text(key: string, overrides: Partial<AdminAppText> = {}): AdminAppText {
  return {
    key,
    group: 'chat',
    source: 'app',
    flavor: null,
    default: 'Block %1$s?',
    storeDefaults: {},
    override: null,
    storeOverrides: {},
    placeholders: ['%1$s'],
    max: 1000,
    locked: false,
    count: null,
    ...overrides,
  };
}

export const override = (value: string, updatedAt = '2026-11-28T09:00:00.000Z') => ({ value, updatedAt, updatedBy: { id: '1', displayName: 'Leila Moradi' } });
