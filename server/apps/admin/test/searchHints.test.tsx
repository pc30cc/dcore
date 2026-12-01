import { locales, type Locale } from '@app/shared';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { messages } from '../src/i18n/messages';
import { SEARCH_HINTS, useSearchHint, type SearchList } from '../src/lib/searchHints';
import { page } from './moderationFixtures';
import { adminWith, fakeApi, renderPanel, resetPanel, signInAs } from './panel';
import { financeAdmin, listItemOf, summaryOf as purchaseOf } from './revenueFixtures';
import { agent, summaryOf, TAGS } from './supportFixtures';
import { moderatorAdmin, summary } from './userFixtures';

/**
 * Every list's search field shows a short hint below the `sm` breakpoint
 * (each list's own key, in every language) and the full one from `sm` up,
 * so a phone never cuts a hint inside a word; the full hint stays the
 * field's accessible name, or its description where the name is a label.
 */

const realMatchMedia = window.matchMedia;

/** A phone (below `sm`) or a wider window. */
function screenWidth(wide: boolean) {
  window.matchMedia = ((query: string) => ({ matches: wide && query.includes('min-width'), media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false }));
}

beforeEach(() => {
  resetPanel();
  screenWidth(false);
});

afterEach(() => {
  window.matchMedia = realMatchMedia;
});

const lists = Object.keys(SEARCH_HINTS) as SearchList[];

function Field({ list }: { list: SearchList }) {
  const hint = useSearchHint(list);
  return <input aria-label={hint.full} placeholder={hint.placeholder} {...hint.description} />;
}

function hintIn(list: SearchList, locale: Locale) {
  window.localStorage.setItem('admin.locale', locale);
  const view = render(
    <I18nProvider>
      <Field list={list} />
    </I18nProvider>,
  );
  const box = view.getByRole('textbox');
  const shown = { placeholder: box.getAttribute('placeholder'), description: box.getAttribute('aria-description'), name: box.getAttribute('aria-label') };
  view.unmount();
  return shown;
}

describe('search hints', () => {
  it('give every list a short hint of its own in every language, never longer than the full one', () => {
    for (const list of lists) {
      const { full, short } = SEARCH_HINTS[list];
      expect(short, list).not.toBe(full);
      for (const locale of locales) {
        const shortText = messages[locale][short];
        expect(shortText.trim(), `${locale}:${short}`).not.toBe('');
        expect(shortText.length, `${locale}:${short}`).toBeLessThanOrEqual(messages[locale][full].length);
      }
    }
  });

  it('show the short hint below sm and the full one from sm up, the full one always the name or description', () => {
    for (const list of lists) {
      for (const locale of locales) {
        const { full, short } = SEARCH_HINTS[list];
        screenWidth(false);
        const phone = hintIn(list, locale);
        expect(phone.placeholder, `${list} ${locale} phone`).toBe(messages[locale][short]);
        expect(phone.name).toBe(messages[locale][full]);
        expect(phone.description).toBe(messages[locale][full]);
        screenWidth(true);
        const wide = hintIn(list, locale);
        expect(wide.placeholder, `${list} ${locale} wide`).toBe(messages[locale][full]);
        expect(wide.description).toBeNull();
      }
    }
  });
});

describe('the lists on a phone', () => {
  it('the users list shows its short hint, the full one as the field’s description', async () => {
    signInAs(moderatorAdmin);
    renderPanel('/users', fakeApi({ 'GET /v1/admin/users': () => ({ items: [], next: null }) }), { locale: 'fa' });
    const box = within(await screen.findByRole('search')).getByRole('textbox', { name: messages.fa['common.search'] });
    expect(box.getAttribute('placeholder')).toBe('شناسه، شماره یا نام');
    expect(box.getAttribute('aria-description')).toBe(messages.fa['users.search.placeholder']);
  });

  it('the support inbox shows its short hint, the full one as the field’s description', async () => {
    signInAs(agent);
    renderPanel('/support', fakeApi({ 'GET /v1/admin/tickets': () => page([summaryOf('11')]), 'GET /v1/admin/support/tags': () => ({ items: TAGS }) }), { locale: 'fa' });
    const box = within(await screen.findByRole('search')).getByRole('textbox', { name: messages.fa['support.search.label'] });
    expect(box.getAttribute('placeholder')).toBe('شماره یا شناسه');
    expect(box.getAttribute('aria-description')).toBe(messages.fa['support.search.placeholder']);
  });
});

describe('a search box emptied by hand', () => {
  /** The box, its clear button and its padding: the hint never shares a phone's box with the clear button. */
  async function emptied(box: HTMLElement, clearName: string) {
    const user = userEvent.setup();
    expect(screen.getByRole('button', { name: clearName })).toBeTruthy();
    await user.clear(box);
    await waitFor(() => expect(screen.queryByRole('button', { name: clearName })).toBeNull());
    expect(box.getAttribute('placeholder')).not.toBe('');
    expect(box.className).not.toMatch(/\bpe-3[26]\b/);
  }

  it('ends the users search: the list is back and the hint has the whole box (review r1)', async () => {
    signInAs(moderatorAdmin);
    const people = [summary('aaaaaaaaaaaaa', { name: 'Sara Ahmadi' }), summary('bbbbbbbbbbbbb', { name: 'Leo Brandt' })];
    renderPanel('/users', fakeApi({ 'GET /v1/admin/users': () => ({ items: people, nextCursor: null }), 'POST /v1/admin/users/search': () => ({ items: [people[0]!] }) }));
    await screen.findByText('Leo Brandt');
    const box = within(screen.getByRole('search')).getByRole('textbox', { name: 'Search' });
    await userEvent.setup().type(box, 'Sara{Enter}');
    await waitFor(() => expect(screen.queryByText('Leo Brandt')).toBeNull());
    await emptied(box, 'Clear search');
    expect(await screen.findByText('Leo Brandt')).toBeTruthy();
  });

  it('ends the purchases search the same way (review r1)', async () => {
    signInAs(financeAdmin);
    renderPanel(
      '/revenue/purchases',
      fakeApi({
        'GET /v1/admin/purchases': () => ({ items: [listItemOf('101'), listItemOf('100')], nextCursor: null, connected: true }),
        'POST /v1/admin/purchases/search': () => ({ items: [purchaseOf('77')], matchedBy: 'order' }),
      }),
    );
    const box = within(await screen.findByRole('search')).getByRole('textbox', { name: messages.en['purchases.search.label'] });
    await userEvent.setup().type(box, 'GPA.1{Enter}');
    expect(await screen.findByText(messages.en['purchases.matched.order'])).toBeTruthy();
    await emptied(box, messages.en['purchases.search.clear']);
    await waitFor(() => expect(screen.queryByText(messages.en['purchases.matched.order'])).toBeNull());
  });

  it('ends the device ban lookup and the app texts search the same way (review r1)', async () => {
    signInAs(adminWith(['moderation.read', 'moderation.device_bans', 'content.read'], ['moderator']));
    const fake = fakeApi({
      'GET /v1/admin/device-bans': () => page([]),
      'POST /v1/admin/device-bans/search': () => ({ items: [] }),
      'GET /v1/admin/i18n': () => page([]),
    });
    const { unmount } = renderPanel('/moderation/device-bans', fake);
    const phone = within(await screen.findByRole('search')).getByRole('textbox');
    await userEvent.setup().type(phone, '+989121234567{Enter}');
    await waitFor(() => expect(fake.of('POST /v1/admin/device-bans/search')).toHaveLength(1));
    await emptied(phone, messages.en['deviceBans.lookupClear']);
    unmount();
    const texts = renderPanel('/content/i18n?q=chat', fake);
    const box = within(await screen.findByRole('search')).getByRole('textbox');
    await emptied(box, messages.en['content.texts.searchClear']);
    await waitFor(() => expect(texts.router.state.location.search).not.toContain('q='));
  });

  it('drops a search answer that arrives after the box was emptied (users, device bans)', async () => {
    signInAs(adminWith(['users.read', 'moderation.read', 'moderation.device_bans'], ['moderator']));
    const people = [summary('aaaaaaaaaaaaa', { name: 'Sara Ahmadi' }), summary('bbbbbbbbbbbbb', { name: 'Leo Brandt' })];
    let answerSearch: (value: unknown) => void = () => undefined;
    let answerLookup: (value: unknown) => void = () => undefined;
    const fake = fakeApi({
      'GET /v1/admin/users': () => ({ items: people, nextCursor: null }),
      'POST /v1/admin/users/search': () => new Promise((resolve) => (answerSearch = resolve)),
      'GET /v1/admin/device-bans': () => page([]),
      'POST /v1/admin/device-bans/search': () => new Promise((resolve) => (answerLookup = resolve)),
    });
    const user = userEvent.setup();
    const users = renderPanel('/users', fake);
    await screen.findByText('Leo Brandt');
    const box = within(screen.getByRole('search')).getByRole('textbox', { name: 'Search' });
    await user.type(box, 'Sara{Enter}');
    await waitFor(() => expect(fake.of('POST /v1/admin/users/search')).toHaveLength(1));
    await user.clear(box);
    await act(async () => {
      answerSearch({ items: [people[0]!] });
      await new Promise((settle) => setTimeout(settle, 30));
    });
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    expect(screen.getByText('Leo Brandt')).toBeTruthy();
    expect(box.className).not.toMatch(/\bpe-3[26]\b/);
    users.unmount();

    renderPanel('/moderation/device-bans', fake);
    const phone = within(await screen.findByRole('search')).getByRole('textbox');
    await user.type(phone, '+989121234567{Enter}');
    await waitFor(() => expect(fake.of('POST /v1/admin/device-bans/search')).toHaveLength(1));
    await user.clear(phone);
    await act(async () => {
      answerLookup({ items: [] });
      await new Promise((settle) => setTimeout(settle, 30));
    });
    expect(screen.queryByRole('button', { name: messages.en['deviceBans.lookupClear'] })).toBeNull();
    expect(phone.className).toMatch(/\bpr-24\b/);
  });

  it('ends the banned terms search, the address included (review r1)', async () => {
    signInAs(adminWith(['moderation.read', 'moderation.terms'], ['moderator']));
    const { router } = renderPanel('/moderation/terms?q=spam', fakeApi({ 'GET /v1/admin/banned-terms': () => page([]) }));
    const box = within(await screen.findByRole('search')).getByRole('textbox');
    expect((box as HTMLInputElement).value).toBe('spam');
    await emptied(box, messages.en['terms.searchClear']);
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });
});
