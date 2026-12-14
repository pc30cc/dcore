import type { AuditEntry } from '@app/shared';
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { page } from './moderationFixtures';
import { adminWith, fakeApi, renderPanel, resetPanel, signInAs } from './panel';

/** The audit log's content rows: their words, and a link to the page each target is edited on for a content reader. */

function entry(id: string, overrides: Partial<AuditEntry>): AuditEntry {
  return { id, at: '2026-11-28T09:30:00.000Z', admin: { id: '1', displayName: 'Leila Moradi' }, action: 'field.update', targetType: 'profile_field', targetRef: '4', user: undefined, ip: null, detail: null, ...overrides };
}

const ENTRIES = [
  entry('4', { action: 'app_text.set', targetType: 'i18n_string', targetRef: '581923749123456', detail: { locale: 'fa', key: 'app.bazaar.chat_list_browse', before: null, after: 'آدم‌های تازه را ببین' } }),
  entry('3', { action: 'prompt.create', targetType: 'prompt', targetRef: '7' }),
  entry('2', { action: 'field.update', targetType: 'profile_field', targetRef: '4' }),
  entry('1', { action: 'field.resync', targetType: 'none', targetRef: null }),
];

const api = () =>
  fakeApi({
    'GET /v1/admin/audit': () => page(ENTRIES),
    'GET /v1/admin/audit/admins': () => ({ items: [{ id: '1', displayName: 'Leila Moradi', disabled: false }] }),
  });

beforeEach(() => {
  resetPanel();
});

describe('content rows in the audit log', () => {
  it('words the actions and links each target to its page; a text is named by its key and its language’s name', async () => {
    signInAs(adminWith(['audit.read', 'content.read'], ['admin']));
    renderPanel('/system/audit', api());
    const rows = (await screen.findAllByRole('row')).slice(1);
    expect(within(rows[0]!).getByText('Text changed')).toBeTruthy();
    const text = within(rows[0]!).getByRole('link', { name: 'app.bazaar.chat_list_browse (فارسی)' });
    expect(text.getAttribute('href')).toBe('/content/i18n?locale=fa&q=app.chat_list_browse');
    expect(within(rows[1]!).getByText('Prompt added')).toBeTruthy();
    expect(within(rows[1]!).getByRole('link', { name: '7' }).getAttribute('href')).toBe('/content/prompts');
    expect(within(rows[2]!).getByText('Profile field changed')).toBeTruthy();
    expect(within(rows[2]!).getByRole('link', { name: '4' }).getAttribute('href')).toBe('/content/fields');
    expect(within(rows[3]!).getByText('Filters rebuilt')).toBeTruthy();
    // The target is worded as the page names texts.
    expect(within(rows[0]!).getByText('App text')).toBeTruthy();
  });

  it('words the help actions and links an article to its page, a deleted draft to the list', async () => {
    signInAs(adminWith(['audit.read', 'content.read'], ['admin']));
    const help = fakeApi({
      'GET /v1/admin/audit': () =>
        page([
          entry('6', { action: 'help.delete', targetType: 'help_article', targetRef: '13' }),
          entry('5', { action: 'help.publish', targetType: 'help_article', targetRef: '12', detail: { topic: 'safety', store: null, languages: ['en'] } }),
        ]),
      'GET /v1/admin/audit/admins': () => ({ items: [{ id: '1', displayName: 'Leila Moradi', disabled: false }] }),
    });
    renderPanel('/system/audit', help);
    const rows = (await screen.findAllByRole('row')).slice(1);
    expect(within(rows[0]!).getByText('Help article deleted')).toBeTruthy();
    expect(within(rows[0]!).getByRole('link', { name: '13' }).getAttribute('href')).toBe('/content/help');
    expect(within(rows[1]!).getByText('Help article published')).toBeTruthy();
    expect(within(rows[1]!).getByRole('link', { name: '12' }).getAttribute('href')).toBe('/content/help/12');
    expect(within(rows[1]!).getByText('Help article')).toBeTruthy();
  });

  it('links nothing for an auditor who may not read the content pages', async () => {
    signInAs(adminWith(['audit.read'], ['auditor']));
    renderPanel('/system/audit', api());
    const rows = (await screen.findAllByRole('row')).slice(1);
    expect(within(rows[0]!).queryByRole('link')).toBeNull();
    expect(within(rows[0]!).getByText('app.bazaar.chat_list_browse (فارسی)')).toBeTruthy();
  });
});
