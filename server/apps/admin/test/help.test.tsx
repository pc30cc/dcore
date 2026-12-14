import type { AdminHelpArticle, AdminHelpSummary } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';

/**
 * `/content/help` and an article's page: the list by status and topic, the
 * editor with the three languages side by side (a save sends only what
 * changed, with the revision read; a refusal lands at its field), the
 * preview with its English fallback, publishing and unpublishing behind a
 * confirmation, and deleting a draft.
 */

const writer = adminWith(['content.read', 'content.write'], ['admin']);
const reader = adminWith(['content.read'], ['marketing']);
const LEILA = { id: '1', displayName: 'Leila Moradi' };

function article(id: string, overrides: Partial<AdminHelpArticle> = {}): AdminHelpArticle {
  return {
    id,
    rev: 3,
    topic: 'account',
    position: 0,
    store: null,
    status: 'draft',
    texts: { en: { question: 'How do I change my number?', answer: 'Open Settings, then Account.' } },
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-02T09:00:00.000Z',
    createdBy: LEILA,
    updatedBy: LEILA,
    ...overrides,
  };
}

function summary(id: string, overrides: Partial<AdminHelpSummary> = {}): AdminHelpSummary {
  return { id, rev: 1, topic: 'account', position: 0, store: null, status: 'draft', questions: { en: `Question ${id}` }, updatedAt: '2026-12-02T09:00:00.000Z', ...overrides };
}

const LIST = [
  summary('4', { status: 'published', questions: { fa: 'چطور شماره‌ام را عوض کنم؟', en: 'How do I change my number?' } }),
  summary('9', { position: 1, store: 'bazaar', topic: 'account', questions: { en: 'Paying through Cafe Bazaar' } }),
];

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/help': () => ({ items: LIST, published: 1, publishedMax: 300 }),
    'GET /v1/admin/help/7': () => ({ article: article('7') }),
    ...handlers,
  });
}

const alertDialog = () => within(screen.getByRole('alertdialog'));
const preview = () => document.querySelector<HTMLElement>('[data-slot="help-preview"]');

beforeEach(() => {
  resetPanel();
  signInAs(writer);
});

describe('the help list', () => {
  it('lists the articles with their status, store and languages, each opening its page, and the published count', async () => {
    renderPanel('/content/help', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Help' })).toBeTruthy();
    const link = await screen.findByRole('link', { name: 'How do I change my number?' });
    expect(link.getAttribute('href')).toBe('/content/help/4');
    const row = link.closest('tr')!;
    expect(within(row).getByText('Published')).toBeTruthy();
    expect(within(row).getByText('Account')).toBeTruthy();
    const bazaar = screen.getByRole('link', { name: 'Paying through Cafe Bazaar' }).closest('tr')!;
    expect(within(bazaar).getByText('Draft')).toBeTruthy();
    expect(within(bazaar).getByText('Cafe Bazaar')).toBeTruthy();
    expect(screen.getByText('Published: 1 of 300')).toBeTruthy();
  });

  it('filters by status and topic in the address and asks the API for them', async () => {
    const fake = api();
    const user = userEvent.setup();
    const { router } = renderPanel('/content/help', fake);
    await screen.findByRole('link', { name: 'How do I change my number?' });
    expect(fake.of('GET /v1/admin/help')[0]!.query).toEqual({});
    await user.click(screen.getByRole('tab', { name: 'Published' }));
    expect(router.state.location.search).toBe('?status=published');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Topic' }), 'safety');
    expect(router.state.location.search).toBe('?topic=safety&status=published');
    await waitFor(() => expect(fake.of('GET /v1/admin/help').at(-1)!.query).toEqual({ topic: 'safety', status: 'published' }));
  });

  it('orders a topic’s articles, sending every id of it', async () => {
    const fake = api({ 'POST /v1/admin/help/order': () => ({ items: [], sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/content/help?topic=account', fake);
    await screen.findByRole('link', { name: 'How do I change my number?' });
    await user.click(screen.getByRole('button', { name: 'Change order' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Move Paying through Cafe Bazaar up' }));
    await user.click(dialog.getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/help/order')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/help/order')[0]!.body).toEqual({ topic: 'account', ids: ['9', '4'] });
  });

  it('offers a first article when there is none, and gives a reader no new one', async () => {
    renderPanel('/content/help', api({ 'GET /v1/admin/help': () => ({ items: [], published: 0, publishedMax: 300 }) }));
    expect(await screen.findByText('No help articles yet. The app’s help page stays empty until one is published.')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'New article' })).toHaveLength(2);
    resetPanel();
    signInAs(reader);
    renderPanel('/content/help', api());
    await screen.findAllByRole('link', { name: 'How do I change my number?' });
    expect(screen.queryByRole('link', { name: 'New article' })).toBeNull();
  });
});

describe('a new article', () => {
  it('shows the three languages side by side, saves the written ones with the topic from the address, then opens the draft', async () => {
    const fake = api({ 'POST /v1/admin/help': (call) => [201, { article: article('31', { ...(call.body as object), rev: 1 }), sideEffects: 'done' }] });
    const user = userEvent.setup();
    const { router } = renderPanel('/content/help/new?topic=safety', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'New help article' })).toBeTruthy();
    // One column per language, each in its own direction.
    const sections = ['فارسی', 'English', 'Türkçe'].map((name) => screen.getByRole('region', { name: new RegExp(name) }));
    expect(sections.map((section) => section.getAttribute('lang'))).toEqual(['fa', 'en', 'tr']);
    expect(screen.getByRole('textbox', { name: 'Question (فارسی)' }).getAttribute('dir')).toBe('rtl');
    expect(screen.getByRole('textbox', { name: 'Answer (English)' }).getAttribute('dir')).toBe('ltr');
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Topic' }).value).toBe('safety');

    await user.type(screen.getByRole('textbox', { name: 'Question (English)' }), '  How do I report someone?  ');
    await user.type(screen.getByRole('textbox', { name: 'Answer (English)' }), 'Open their profile{Enter}and choose Report.');
    await user.click(screen.getByRole('radio', { name: 'Google Play' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/help')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/help')[0]!.body).toEqual({
      topic: 'safety',
      store: 'play',
      texts: { en: { question: 'How do I report someone?', answer: 'Open their profile\nand choose Report.' } },
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/content/help/31'));
    expect(await screen.findByText('Draft saved.')).toBeTruthy();
  });

  it('marks a question without its answer and sends nothing', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/content/help/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Question (Türkçe)' }), 'Hesabımı nasıl silerim?');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Write both the question and the answer in this language, or neither.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Answer (Türkçe)' }).getAttribute('aria-invalid')).toBe('true');
    expect(fake.of('POST /v1/admin/help')).toHaveLength(0);
  });

  it('marks a store named outside a store’s subscriptions article, as the server would', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/content/help/new?topic=account', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Question (English)' }), 'Where do I pay?');
    await user.type(screen.getByRole('textbox', { name: 'Answer (English)' }), 'Pay in Google Play.');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Do not name an app store here. Only a subscriptions article for one store may name it.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Answer (English)' }).getAttribute('aria-invalid')).toBe('true');
    expect(fake.of('POST /v1/admin/help')).toHaveLength(0);
  });

  it('publishes a new one: saved as a draft first, then published, then its page', async () => {
    const fake = api({
      'POST /v1/admin/help': (call) => [201, { article: article('32', { ...(call.body as object), rev: 1 }), sideEffects: 'done' }],
      'POST /v1/admin/help/32/publish': () => ({ article: article('32', { rev: 2, status: 'published' }), sideEffects: 'done' }),
      'GET /v1/admin/help/32': () => ({ article: article('32', { rev: 2, status: 'published' }) }),
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/content/help/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Question (English)' }), 'Is it free?');
    await user.type(screen.getByRole('textbox', { name: 'Answer (English)' }), 'Yes.');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    await user.click(alertDialog().getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/help/32/publish')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/help/32/publish')[0]!.body).toEqual({ baseRev: 1 });
    await waitFor(() => expect(router.state.location.pathname).toBe('/content/help/32'));
    expect(await screen.findByText('Published. The app shows it within an hour.')).toBeTruthy();
  });

  it('will not publish an article with no language written', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/content/help/new', fake);
    await user.click(await screen.findByRole('button', { name: 'Publish' }));
    await user.click(alertDialog().getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Write the article in at least one language before publishing it.')).toBeTruthy();
    expect(fake.of('POST /v1/admin/help')).toHaveLength(0);
  });
});

describe('a saved article', () => {
  it('sends only what changed, with the revision read', async () => {
    const fake = api({ 'PATCH /v1/admin/help/7': (call) => ({ article: article('7', { rev: 4, ...(call.body as object) }), sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/content/help/7', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'How do I change my number?' })).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: 'Question (فارسی)' }), 'شماره‌ام را چطور عوض کنم؟');
    await user.type(screen.getByRole('textbox', { name: 'Answer (فارسی)' }), 'به تنظیمات و بعد حساب بروید.');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/help/7')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/help/7')[0]!.body).toEqual({
      baseRev: 3,
      texts: {
        fa: { question: 'شماره‌ام را چطور عوض کنم؟', answer: 'به تنظیمات و بعد حساب بروید.' },
        en: { question: 'How do I change my number?', answer: 'Open Settings, then Account.' },
      },
    });
    expect(await screen.findByText('Draft saved.')).toBeTruthy();
  });

  it('places a refusal at its field, and reloads on a change meanwhile', async () => {
    let refusal: [number, unknown] = problem(422, 'field_invalid', { errors: [{ pointer: '/texts/en/answer', code: 'store_named', message: 'names a store' }] });
    const fake = api({ 'PATCH /v1/admin/help/7': () => refusal });
    const user = userEvent.setup();
    renderPanel('/content/help/7', fake);
    const answer = await screen.findByRole('textbox', { name: 'Answer (English)' });
    await user.type(answer, ' Or ask us.');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Do not name an app store here. Only a subscriptions article for one store may name it.')).toBeTruthy();
    expect(answer.getAttribute('aria-invalid')).toBe('true');

    refusal = problem(409, 'conflict', { reason: 'stale' });
    await user.type(answer, '!');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Another admin changed this article. It was loaded again.')).toBeTruthy();
    await waitFor(() => expect(fake.of('GET /v1/admin/help/7').length).toBeGreaterThan(1));
  });

  it('says the cap when publishing would pass it', async () => {
    const fake = api({ 'POST /v1/admin/help/7/publish': () => problem(409, 'conflict', { reason: 'too_many' }) });
    const user = userEvent.setup();
    renderPanel('/content/help/7', fake);
    await user.click(await screen.findByRole('button', { name: 'Publish' }));
    await user.click(alertDialog().getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('At most 300 articles can be published. Unpublish one first.')).toBeTruthy();
    expect(fake.of('POST /v1/admin/help/7/publish')[0]!.body).toEqual({ baseRev: 3 });
  });

  it('unpublishes a published one, and deletes only a draft', async () => {
    const fake = api({
      'GET /v1/admin/help/7': () => ({ article: article('7', { status: 'published' }) }),
      'POST /v1/admin/help/7/unpublish': () => ({ article: article('7', { rev: 4 }), sideEffects: 'done' }),
      'DELETE /v1/admin/help/7': () => undefined,
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/content/help/7', fake);
    await user.click(await screen.findByRole('button', { name: 'Unpublish' }));
    expect(screen.queryByRole('button', { name: 'Delete draft' })).toBeNull();
    await user.click(alertDialog().getByRole('button', { name: 'Unpublish' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/help/7/unpublish')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/help/7/unpublish')[0]!.body).toEqual({ baseRev: 3 });
    expect(await screen.findByText('Back to draft.')).toBeTruthy();

    await user.click(await screen.findByRole('button', { name: 'Delete draft' }));
    await user.click(alertDialog().getByRole('button', { name: 'Delete draft' }));
    await waitFor(() => expect(fake.of('DELETE /v1/admin/help/7')).toHaveLength(1));
    await waitFor(() => expect(router.state.location.pathname).toBe('/content/help'));
    expect(await screen.findByText('Draft deleted.')).toBeTruthy();
  });

  it('previews a language as the app shows it, English where it is not written', async () => {
    const user = userEvent.setup();
    renderPanel('/content/help/7', api());
    await screen.findByRole('heading', { level: 1, name: 'How do I change my number?' });
    await user.click(screen.getByRole('radio', { name: 'English' }));
    expect(within(preview()!).getByText('How do I change my number?')).toBeTruthy();
    expect(within(preview()!).getByText('Open Settings, then Account.')).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Türkçe' }));
    expect(screen.getByText('No Türkçe text: the app shows the English one.')).toBeTruthy();
    expect(preview()!.getAttribute('lang')).toBe('en');
    await user.type(screen.getByRole('textbox', { name: 'Question (Türkçe)' }), 'Numaramı nasıl değiştiririm?');
    await user.type(screen.getByRole('textbox', { name: 'Answer (Türkçe)' }), 'Ayarlar, sonra Hesap.');
    expect(within(preview()!).getByText('Numaramı nasıl değiştiririm?')).toBeTruthy();
    expect(preview()!.getAttribute('lang')).toBe('tr');
  });

  it('reads only for a reader', async () => {
    signInAs(reader);
    renderPanel('/content/help/7', api());
    await screen.findByRole('heading', { level: 1, name: 'How do I change my number?' });
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Question (English)' }).matches(':disabled')).toBe(true);
  });
});
