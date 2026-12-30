import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as BrandModule from '@/lib/brand';
import { fakeApi, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { agent, replyOf, settingsOf } from './supportFixtures';

/**
 * The ready answers of an app of one language: its text is asked for once and
 * no other language is offered, while one that is kept in another stays as it
 * is. The other tests run with three languages.
 */

vi.mock('@/lib/brand', async (original) => {
  const { brand } = await original<typeof BrandModule>();
  return { brand: { ...brand, locales: ['fa'], defaultLocale: 'fa' } };
});

beforeEach(() => {
  resetPanel();
  signInAs(agent);
});

const api = (handlers: Record<string, Handler> = {}) =>
  fakeApi({
    'GET /v1/admin/support/settings': () => settingsOf(),
    'GET /v1/admin/support/replies': () => ({ items: [replyOf('501')] }),
    'GET /v1/admin/support/tags': () => ({ items: [] }),
    ...handlers,
  });

describe('ready answers in an app of one language', () => {
  it('are written once, with no other language offered', async () => {
    const user = userEvent.setup();
    renderPanel('/support/settings', api());
    await user.click(await screen.findByRole('button', { name: 'New answer' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New answer' }));
    expect(dialog.getByRole('textbox', { name: 'Text' }).getAttribute('lang')).toBe('fa');
    expect(dialog.queryByRole('button', { name: 'Write it in another language too' })).toBeNull();
    expect(dialog.queryByRole('tab')).toBeNull();
  });

  it('keep the text they have in another', async () => {
    const fake = api({ 'PATCH /v1/admin/support/replies/501': (call) => ({ reply: replyOf('501', call.body as object) }) });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    await user.click(await screen.findByRole('button', { name: /^Refund steps/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit answer' }));
    expect(dialog.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['فارسیWritten', 'EnglishWritten']);
    const text = dialog.getByRole('textbox', { name: 'Text in Persian' });
    await user.clear(text);
    await user.type(text, 'سلام');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/support/replies/501')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/support/replies/501')[0]!.body).toEqual({ body: { ...replyOf('501').body, fa: 'سلام' } });
  });
});
