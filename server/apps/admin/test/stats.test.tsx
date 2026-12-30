import { expandGrants, providerHealthNames, signupStageKeys } from '@app/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimeChart } from '../src/components/charts/TimeChart';
import { Table, TableBody, TableCell, TableRow } from '../src/components/ui/table';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { hasMessage } from '../src/i18n/translate';
import { messages } from '../src/i18n/messages';
import { saveBlob } from '../src/lib/download';
import { formatMoney, formatStatsDay, formatStatsSpan } from '../src/lib/stats';
import { packOf, plus, premium, productOf, shopWith } from './catalogFixtures';
import { adminWith, fakeApi, owner, planList, problem, renderPanel, resetPanel, signInAs } from './panel';
import { LAST_DAY, NOW, revenue, series, statsHandlers } from './statsFixtures';

/**
 * `/stats`: closed UTC days to yesterday, the range in the address; every
 * card one read; money only with dashboard.revenue (its reads never sent
 * without it); each chart's figures as a table and a CSV.
 */

vi.mock('../src/lib/download', async (original) => ({ ...(await original<object>()), saveBlob: vi.fn() }));

const theOwner = { ...owner, permissions: expandGrants(['*']) };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW) });
  resetPanel();
  signInAs(theOwner);
  vi.mocked(saveBlob).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

const statsApi = (extra: Record<string, (call: Parameters<(typeof statsHandlers)['GET /v1/admin/stats/funnel']>[0]) => unknown> = {}) =>
  fakeApi({ ...statsHandlers, ...extra });

/** A column of a chart, from its path (`M x,bottom V … Q x,top … H … Q x+w,top …`), and whether it is drawn lighter. */
function columnBox(path: Element) {
  const match = /^M([\d.]+),([\d.]+)V[\d.]+Q[\d.]+,([\d.]+) [\d.]+,[\d.]+H[\d.]+Q([\d.]+),/.exec(path.getAttribute('d') ?? '');
  if (!match) throw new Error(`not a column: ${path.getAttribute('d')}`);
  const [x0, bottom, top, x1] = match.slice(1).map(Number) as [number, number, number, number];
  return { x0, width: x1 - x0, height: bottom - top, opacity: path.getAttribute('fill-opacity') };
}

/** A chart's axis labels, bottom to top, without their direction isolates. */
const axisLabels = (chart: Element) => [...chart.querySelectorAll('svg text.tabular-nums')].map((text) => (text.textContent ?? '').replace(/[\u2066-\u2069]/g, ''));

/** The nearest box around `element` that scrolls (an overflow class): where a sticky header sticks. */
function scrollBoxOf(element: Element): HTMLElement {
  let at = element.parentElement;
  while (at && !/(^|\s)overflow-(auto|scroll|hidden|x-auto|y-auto)(\s|$)/.test(at.className)) at = at.parentElement;
  if (!at) throw new Error('no box scrolls');
  return at;
}

/** The card whose title is `title`, once its reads have answered. */
async function card(title: string): Promise<HTMLElement> {
  const section = (await screen.findByRole('heading', { name: title, level: 2 })).closest<HTMLElement>('[data-slot="card"]')!;
  await waitFor(() => expect(section.getAttribute('aria-busy')).toBe('false'));
  return section;
}

/** The value of the figure labelled `label` in a card. */
const figure = (section: HTMLElement, label: string) => [...section.querySelectorAll('dt')].find((dt) => dt.textContent === label)?.nextElementSibling?.textContent;

describe('the statistics page', () => {
  it('reads the last 30 closed days by default, every card once, money included for the owner', async () => {
    const api = statsApi({ 'GET /v1/admin/plans': () => planList([plus]), 'GET /v1/admin/store-products': () => shopWith([]) });
    renderPanel('/stats', api);
    expect(await screen.findByRole('heading', { name: 'Statistics' })).toBeTruthy();
    await card('Moderators');
    await card('Revenue');
    // The figures of this moment are the menu's (what waits, whether all is well), not this page's.
    const read = api.calls.filter((c) => c.path !== '/v1/admin/stats/live');
    // What was sold has its name from the price list, which is of no range.
    const names = ['/v1/admin/plans', '/v1/admin/store-products'];
    for (const call of read.filter((c) => c.path !== '/v1/admin/stats/places' && !names.includes(c.path))) {
      expect(call.query, call.path).toMatchObject({ from: '2026-10-28', to: LAST_DAY });
    }
    expect(new Set(read.map((c) => c.path))).toEqual(
      new Set([...['daily', 'retention', 'funnel', 'places', 'revenue', 'conversion', 'sources', 'ltv', 'arppu', 'renewals', 'moderation'].map((name) => `/v1/admin/stats/${name}`), ...names]),
    );
    // Active people, engagement, calls and providers: four daily reads of up to 8 metrics.
    const daily = api.of('GET /v1/admin/stats/daily').map((c) => c.query['metrics']!);
    expect(new Set(daily)).toEqual(
      new Set(['dau,wau,mau', 'likes,superlikes,passes,matches,conversations,replied,messages', 'calls,calls_answered,call_minutes', 'sms_ok,sms_fail,push_ok,push_fail,store_ok,store_err']),
    );
    expect(screen.getByText(`Days in UTC · last full day ${new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${LAST_DAY}T12:00:00Z`))}`)).toBeTruthy();
  });

  it('takes the range from the address, and puts a new one there', async () => {
    const api = statsApi();
    const { router } = renderPanel('/stats?days=90', api);
    await card('Active people');
    await waitFor(() => expect(api.of('GET /v1/admin/stats/funnel')[0]?.query).toMatchObject({ from: '2026-08-29', to: LAST_DAY }));
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: '7 days' }));
    await waitFor(() => expect(router.state.location.search).toBe('?days=7'));
    await waitFor(() => expect(api.of('GET /v1/admin/stats/funnel').at(-1)?.query).toMatchObject({ from: '2026-11-20', to: LAST_DAY }));
    await user.click(screen.getByRole('radio', { name: '30 days' }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('reads 30 days for a range it does not offer', async () => {
    const api = statsApi();
    renderPanel('/stats?days=12', api);
    await card('Active people');
    await waitFor(() => expect(api.of('GET /v1/admin/stats/funnel')[0]?.query).toMatchObject({ from: '2026-10-28' }));
    expect(screen.getByRole('radio', { name: '30 days' }).getAttribute('aria-checked')).toBe('true');
  });

  it('shows the active people of the newest day, with their chart and its table', async () => {
    renderPanel('/stats?days=7', statsApi());
    const active = await card('Active people');
    // dau 100+i, wau 200+i, mau 300+i over 7 days: the newest are 106, 206, 306.
    expect(within(active).getByText('106')).toBeTruthy();
    expect(within(active).getByText('206')).toBeTruthy();
    expect(within(active).getByText('306')).toBeTruthy();
    expect(within(active).getByRole('img', { name: /^Active people, / })).toBeTruthy();
    const user = userEvent.setup();
    const show = within(active).getByRole('button', { name: 'Show table' });
    expect(show.getAttribute('aria-expanded')).toBe('false');
    await user.click(show);
    const table = within(active).getByRole('table', { name: 'Active people' });
    expect(within(table).getAllByRole('row')).toHaveLength(8);
    expect(within(table).getByRole('columnheader', { name: 'Monthly' })).toBeTruthy();
    await user.click(within(active).getByRole('button', { name: 'Hide table' }));
    expect(within(active).queryByRole('table')).toBeNull();
  });

  it('saves a card’s figures as a CSV with a byte order mark, CRLF lines and plain numbers', async () => {
    renderPanel('/stats?days=7', statsApi());
    const active = await card('Active people');
    await userEvent.setup().click(within(active).getByRole('button', { name: 'Download CSV' }));
    expect(saveBlob).toHaveBeenCalledTimes(1);
    const [blob, name] = vi.mocked(saveBlob).mock.calls[0]!;
    expect(name).toBe(`stats-active-2026-11-20-${LAST_DAY}.csv`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes.slice(3));
    expect(text.split('\r\n')[0]).toBe('Day,Daily,Weekly,Monthly');
    expect(text.split('\r\n')[1]).toBe('2026-11-20,100,200,300');
    expect(text.endsWith('\r\n')).toBe(true);
  });

  it('shows likes, matches, conversations and calls with their rates', async () => {
    renderPanel('/stats?days=7', statsApi());
    const engagement = await card('Likes, matches and conversations');
    // likes 100..106 = 721 (and calls, the first metric of the other read), superlikes 200..206 = 1421, matches 400..406 = 2821.
    expect(within(engagement).getAllByText('721')).toHaveLength(2);
    expect(within(engagement).getByText('2,821')).toBeTruthy();
    expect(within(engagement).getByText(`${new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 }).format(2821 / (721 + 1421))} of likes`)).toBeTruthy();
    expect(within(engagement).getByText('Call minutes')).toBeTruthy();
  });

  it('shows the sign-up steps in the app’s order with each one’s share', async () => {
    renderPanel('/stats', statsApi());
    const steps = await card('Sign-up steps');
    const labels = within(steps).getAllByRole('listitem').map((item) => item.querySelector('span')?.textContent);
    expect(labels).toEqual(signupStageKeys.map((stage) => messages.en[`stats.stage.${stage}`]));
    expect(within(steps).getAllByText('600 · 60%').length).toBeGreaterThan(0);
    expect(within(steps).getByText('14')).toBeTruthy();
  });

  it('shows retention as shares, a dash (spoken "Not yet") where the day has not come, and the average first with its base', async () => {
    renderPanel('/stats?days=7', statsApi());
    const retention = await card('Retention by sign-up day');
    const rows = within(retention).getAllByRole('row');
    // Header, average, 7 cohorts newest first.
    expect(rows).toHaveLength(9);
    expect(within(rows[1]!).getByText('Average')).toBeTruthy();
    // Day 1 of six measured cohorts: 80 of 200 each; the base is the six cohorts' sign-ups.
    expect(within(rows[1]!).getByText('40%')).toBeTruthy();
    expect(within(rows[1]!).getByTitle('of 1,200 sign-ups')).toBeTruthy();
    expect(within(rows[2]!).getAllByText('Not yet')).toHaveLength(1);
    expect(within(rows[2]!).getByText('Not yet').className).toContain('sr-only');
    expect(within(rows[2]!).getByText('—')).toBeTruthy();
    expect(within(rows[3]!).getByText('40%')).toBeTruthy();
    // No cohort of 7 days reaches day 7 or 30: those columns are left out (the CSV keeps them).
    expect(within(retention).getByRole('columnheader', { name: 'Day 1' })).toBeTruthy();
    expect(within(retention).queryByRole('columnheader', { name: 'Day 7' })).toBeNull();
    expect(within(retention).queryByRole('columnheader', { name: 'Day 30' })).toBeNull();
    // A short range names the day without its year.
    const newest = new Intl.DateTimeFormat('en', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(`${LAST_DAY}T12:00:00Z`));
    expect(within(rows[2]!).getByText(newest)).toBeTruthy();
    expect(within(retention).getByRole('button', { name: 'Download CSV' })).toBeTruthy();
    expect(within(retention).queryByRole('button', { name: 'Show table' })).toBeNull();
  });

  it('groups a long range’s cohorts by week', async () => {
    renderPanel('/stats?days=90', statsApi());
    const retention = await card('Retention by sign-up day');
    expect(within(retention).getByRole('columnheader', { name: 'Week from' })).toBeTruthy();
    // 90 days: 13 weeks back from the newest day (the oldest one 6 days), the average and the header.
    expect(within(retention).getAllByRole('row')).toHaveLength(15);
  });

  it('shows the places with small groups hidden, Other last, city names in the panel’s language', async () => {
    renderPanel('/stats', statsApi(), { locale: 'fa' });
    const placesCard = await card(messages.fa['stats.places.title']);
    const rows = within(placesCard).getAllByRole('row');
    expect(within(rows[1]!).getByText('تهران')).toBeTruthy();
    expect(within(rows[2]!).getByText('مشهد')).toBeTruthy();
    expect(within(rows[2]!).getAllByText(messages.fa['stats.places.small']).length).toBeGreaterThan(0);
    expect(within(rows.at(-1)!).getByText(messages.fa['stats.places.other'])).toBeTruthy();
    expect(within(rows.at(-1)!).getByText('۵۵۴')).toBeTruthy();
    // Other's withheld cell is withheld on screen too, never a number.
    expect(within(rows.at(-1)!).getAllByText(messages.fa['stats.places.small']).length).toBeGreaterThan(0);
    // Women to men from two published cells (812 / 1,043), a dash when one is withheld.
    expect(within(rows[1]!).getByText('۰٫۷۸')).toBeTruthy();
    expect(within(rows[2]!).getByText('۰٫۷۵')).toBeTruthy();
    expect(within(placesCard).getByRole('columnheader', { name: messages.fa['stats.places.ratio'] })).toBeTruthy();
    // The map (its own chunk, loaded by the card) above the table: a dot per city, left to right in Persian too.
    const map = await within(placesCard).findByRole('img');
    expect(map.getAttribute('dir')).toBe('ltr');
    expect(map.getAttribute('aria-label')).toContain('تهران');
    expect(map.querySelectorAll('circle[data-city]')).toHaveLength(2);
    expect(map.compareDocumentPosition(within(placesCard).getByRole('table')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const user = userEvent.setup();
    await user.click(within(placesCard).getByRole('radio', { name: messages.fa['stats.places.countries'] }));
    expect(await within(placesCard).findByText('ایران')).toBeTruthy();
    expect((await within(placesCard).findByRole('img')).querySelector('path[data-code="IR"]')).not.toBeNull();
  });

  it('shows revenue in one currency, never converted, and reads another when picked', async () => {
    const api = statsApi();
    renderPanel('/stats?days=7', api);
    const revenue = await card('Revenue');
    expect(within(revenue).getByText('Includes estimates')).toBeTruthy();
    expect(within(revenue).getByText('Unknown product')).toBeTruthy();
    expect(within(revenue).getByText('Unknown')).toBeTruthy();
    // Without the plans' names: the plan's key and its period, never the store's id.
    expect(within(revenue).getByText('plus, 1 month')).toBeTruthy();
    expect(within(revenue).queryByText(/sub\.plus/)).toBeNull();
    // Renewals turned off over the range (2 a day) next to the churn.
    expect(within(revenue).getByText('Renewal turned off').nextElementSibling?.textContent).toBe('14');
    // At a narrow width the secondary columns leave the table for a line under the first cell.
    expect(within(within(revenue).getByRole('table', { name: 'By product' })).getByRole('columnheader', { name: 'Store' }).className).toContain('hidden sm:table-cell');
    for (const header of within(revenue).getAllByRole('columnheader', { name: 'Payments' })) expect(header.className).not.toContain('hidden');
    // Money figures are never cut.
    for (const value of within(revenue).getAllByRole('definition')) expect(value.className).not.toMatch(/truncate|whitespace-nowrap/);
    // The day table holds every series of the charts: MRR, subscriptions, ends and renewals turned off.
    await userEvent.setup().click(within(revenue).getByRole('button', { name: 'Show table' }));
    for (const name of ['Monthly recurring revenue', 'Active subscriptions', 'Renewing', 'Ended', 'Renewal turned off']) {
      expect(within(revenue).getAllByRole('columnheader', { name }).length, name).toBeGreaterThan(0);
    }
    await userEvent.setup().selectOptions(within(revenue).getByRole('combobox', { name: 'Currency' }), 'USD');
    await waitFor(() => expect(api.of('GET /v1/admin/stats/revenue').at(-1)?.query['currency']).toBe('USD'));
    await waitFor(() => expect(within(revenue).queryByText('Includes estimates')).toBeNull());
    // 7.99 × (10 + 11 + 12 + 10 + 11 + 12 + 10) payments.
    expect(within(revenue).getByText('$607.24')).toBeTruthy();
  });

  it('names what was sold as the price list does, a pack by what is in it', async () => {
    const sold = (call: Parameters<typeof revenue>[0]) => {
      const data = revenue(call);
      return { ...data, byProduct: [...data.byProduct, { productRef: 7, productId: 'cons.dm.30', store: 'bazaar' as const, kind: 'consumable' as const, grossMicros: '390000000000', payments: 1 }] };
    };
    const api = statsApi({
      'GET /v1/admin/stats/revenue': sold,
      'GET /v1/admin/plans': () => planList([plus, premium]),
      'GET /v1/admin/store-products': () => shopWith([productOf({ id: '4' }), packOf('dm', 30, { id: '7' })]),
    });
    renderPanel('/stats?days=7', api, { locale: 'fa' });
    const products = within(await card(messages.fa['stats.revenue.title'])).getByRole('table', { name: messages.fa['stats.revenue.byProduct'] });
    const names = () =>
      within(products)
        .getAllByRole('row')
        .slice(1)
        .map((row) => (row.querySelector('td span')?.textContent ?? '').replace(/[\u2066-\u2069]/g, ''));
    await waitFor(() => expect(names()).toEqual(['پلاس، ۱ ماهه', messages.fa['stats.revenue.unknownProduct'], '۳۰ پیام']));
  });

  it('shows paying sign-ups with their store, measured only once their days have come', async () => {
    renderPanel('/stats?days=7', statsApi());
    const conversion = await card('Paying sign-ups');
    // d7 is measured for the oldest cohort only (5 of 100).
    expect(within(conversion).getAllByText('5%').length).toBeGreaterThan(0);
    // The rate's base (one cohort of 100), then each store, every fact kept whole.
    for (const fact of ['of 100 sign-ups', 'Google Play: 3', 'Cafe Bazaar: 2']) {
      const kept = within(conversion)
        .getAllByText(fact)
        .filter((element) => element.tagName === 'BDI' && element.closest('span.whitespace-nowrap'));
      expect(kept, fact).toHaveLength(1);
    }
  });

  it('shows sign-ups by install source beside the sign-up steps, with their table and CSV', async () => {
    renderPanel('/stats?days=7', statsApi());
    const sources = await card('Sign-ups by install source');
    const titles = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(titles.indexOf('Sign-ups by install source')).toBe(titles.indexOf('Sign-up steps') + 1);
    const labels = within(sources).getAllByRole('listitem').map((item) => item.querySelector('span')?.textContent);
    expect(labels).toEqual(['Google Play', 'Cafe Bazaar', 'Direct download', 'Another installer', 'Unknown']);
    // 7 days of 10 Play sign-ups of 19 a day.
    const share = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 }).format(70 / 133);
    expect(within(sources).getAllByText(`70 · ${share}`).length).toBeGreaterThan(0);
    await userEvent.setup().click(within(sources).getByRole('button', { name: 'Download CSV' }));
    const [blob, name] = vi.mocked(saveBlob).mock.calls[0]!;
    expect(name).toBe(`stats-install-sources-2026-11-20-${LAST_DAY}.csv`);
    const lines = new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()).slice(3)).split('\r\n');
    expect(lines[0]).toBe('Day,Google Play,Cafe Bazaar,Direct download,Another installer,Unknown');
    expect(lines[1]).toBe('2026-11-20,10,5,2,1,1');
  });

  it('shows LTV per sign-up week and install source in one currency, a dash until the cohort is old enough, and says a later refund is not taken back', async () => {
    const api = statsApi();
    renderPanel('/stats', api);
    const ltvCard = await card('Lifetime value by install source');
    // As the page shows an amount: its no-break spaces may break.
    const unit = formatMoney('500000000000', 'IRR', 'en').replace(/\u00a0/g, ' ');
    // 7 days: the weeks of 13-19 Nov and older are old enough; 30 and 90 days: none of the range.
    expect(figure(ltvCard, 'Within 7 days')).toBe(unit);
    expect(figure(ltvCard, 'Within 30 days')).toBe('—');
    expect(figure(ltvCard, 'Within 90 days')).toBe('—');
    const table = within(ltvCard).getByRole('table', { name: 'Lifetime value by install source' });
    const cells = (week: string, source: string) =>
      within(table)
        .getAllByRole('row')
        .map((row) => within(row).queryAllByRole('cell').map((cell) => cell.textContent))
        .find((row) => row[0] === formatStatsDay(week, 'en') && row[1] === source);
    expect(cells('2026-11-20', 'Google Play')).toEqual([formatStatsDay('2026-11-20', 'en'), 'Google Play', '70', '—', '—', '—']);
    expect(cells('2026-11-13', 'Cafe Bazaar')).toEqual([formatStatsDay('2026-11-13', 'en'), 'Cafe Bazaar', '35', unit, '—', '—']);
    // The oldest week is short: the two days the range starts with.
    expect(cells('2026-10-28', 'Google Play')?.[2]).toBe('20');
    expect(within(ltvCard).getByText(messages.en['stats.ltv.note'])).toBeTruthy();
    await userEvent.setup().click(within(ltvCard).getByRole('button', { name: 'Download CSV' }));
    const [blob, name] = vi.mocked(saveBlob).mock.calls[0]!;
    expect(name).toBe(`stats-ltv-IRR-2026-10-28-${LAST_DAY}.csv`);
    const lines = new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()).slice(3)).split('\r\n');
    // The page says toman, the file rials: its columns say so.
    expect(lines[0]).toBe('Week from,Install source,Sign-ups,Within 7 days (rial),Within 30 days (rial),Within 90 days (rial)');
    expect(lines).toContain('2026-11-13,Google Play,70,500000,,');
    expect(lines).toContain('2026-11-20,Google Play,70,,,');
    await userEvent.setup().selectOptions(within(ltvCard).getByRole('combobox', { name: 'Currency' }), 'USD');
    await waitFor(() => expect(api.of('GET /v1/admin/stats/ltv').at(-1)?.query['currency']).toBe('USD'));
    await waitFor(() => expect(figure(ltvCard, 'Within 7 days')).toBe('$2.00'));
  });

  it('shows revenue per paying person by month in one currency, the newest month first', async () => {
    const api = statsApi();
    renderPanel('/stats', api);
    const arppuCard = await card('Revenue per paying person');
    expect(figure(arppuCard, 'Per paying person')).toBe(formatMoney('1500000000000', 'IRR', 'en').replace(/\u00a0/g, ' '));
    expect(figure(arppuCard, 'Paying people')).toBe('100');
    const table = within(arppuCard).getByRole('table', { name: 'Revenue per paying person' });
    const months = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0]?.textContent);
    // A Gregorian calendar names the months themselves.
    expect(months).toEqual(['Nov 2026', 'Oct 2026']);
    await userEvent.setup().click(within(arppuCard).getByRole('button', { name: 'Download CSV' }));
    const [blob, name] = vi.mocked(saveBlob).mock.calls[0]!;
    expect(name).toBe(`stats-arppu-IRR-2026-10-28-${LAST_DAY}.csv`);
    const lines = new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()).slice(3)).split('\r\n');
    expect(lines.slice(0, 2)).toEqual(['Month,Net (rial),Paying people,Per paying person (rial)', '2026-11-01,150000000,100,1500000']);
    // Another currency is shown from the same answer: the read names none.
    await userEvent.setup().selectOptions(within(arppuCard).getByRole('combobox', { name: 'Currency' }), 'USD');
    expect(figure(arppuCard, 'Per paying person')).toBe('$5.00');
    expect(api.of('GET /v1/admin/stats/arppu').map((c) => c.query['currency'] ?? null)).not.toContain('USD');
  });

  it('labels each month of revenue per paying person by its days in the Persian calendar, its CSV cell ISO', async () => {
    renderPanel('/stats', statsApi(), { locale: 'fa' });
    const arppuCard = await card(messages.fa['stats.arppu.title']);
    const table = within(arppuCard).getByRole('table', { name: messages.fa['stats.arppu.title'] });
    const months = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0]?.textContent);
    // Gregorian months: «آبان ۱۴۰۵» would name other days.
    const november = formatStatsSpan('2026-11-01', '2026-11-30', 'fa');
    expect(months).toEqual([november, formatStatsSpan('2026-10-01', '2026-10-31', 'fa')]);
    expect(november.replace(/\s/g, ' ')).toBe('۱۰ آبان تا ۹ آذر ۱۴۰۵');
    // The newest month's figure is labelled the same way.
    const sub = [...arppuCard.querySelectorAll('dt')].find((dt) => dt.textContent === messages.fa['stats.arppu.value'])?.parentElement?.querySelectorAll('dd')[1];
    expect(sub?.textContent).toBe(november);
    expect(within(arppuCard).queryByText(formatStatsDay('2026-11-01', 'fa', 'month'))).toBeNull();
    await userEvent.setup().click(within(arppuCard).getByRole('button', { name: messages.fa['stats.csv'] }));
    const [blob] = vi.mocked(saveBlob).mock.calls[0]!;
    const lines = new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()).slice(3)).split('\r\n');
    expect(lines[1]).toBe('2026-11-01,150000000,100,1500000');
  });

  it('shows failed and recovered renewals per day by store', async () => {
    renderPanel('/stats?days=7', statsApi());
    const renewalsCard = await card('Failed renewals');
    expect(figure(renewalsCard, 'Failed')).toBe('21');
    expect(figure(renewalsCard, 'Recovered')).toBe('7');
    expect(figure(renewalsCard, 'Recovered of failed')).toBe(
      new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 }).format(7 / 21),
    );
    for (const fact of ['Google Play: 14', 'Cafe Bazaar: 7', 'Google Play: 7', 'Cafe Bazaar: 0']) expect(within(renewalsCard).getAllByText(fact).length, fact).toBeGreaterThan(0);
    expect(within(renewalsCard).getByRole('img', { name: /^Failed renewals, / })).toBeTruthy();
    await userEvent.setup().click(within(renewalsCard).getByRole('button', { name: 'Show table' }));
    const table = within(renewalsCard).getByRole('table', { name: 'Failed renewals' });
    expect(within(table).getAllByRole('row')).toHaveLength(8);
    for (const name of ['Failed, Google Play', 'Failed, Cafe Bazaar', 'Recovered, Google Play', 'Recovered, Cafe Bazaar']) {
      expect(within(table).getByRole('columnheader', { name })).toBeTruthy();
    }
  });

  it('lists the LTV cohorts when none paid: a dash for a window not computed, a plain 0 for one computed', async () => {
    const range = (call: { query: Record<string, string> }) => ({ from: call.query['from'], to: call.query['to'], lastDay: LAST_DAY });
    const api = statsApi({
      'GET /v1/admin/stats/ltv': (call) => ({
        ...range(call),
        currencies: [],
        currency: null,
        cohorts: [
          { day: '2026-11-13', source: 'play', signups: 4, d7: '0', d30: null, d90: null },
          { day: '2026-11-22', source: 'bazaar', signups: 2, d7: null, d30: null, d90: null },
        ],
      }),
    });
    renderPanel('/stats', api);
    const ltvCard = await card('Lifetime value by install source');
    expect(within(ltvCard).queryByText('No figures yet')).toBeNull();
    expect(figure(ltvCard, 'Within 7 days')).toBe('0');
    expect(figure(ltvCard, 'Within 30 days')).toBe('—');
    expect(figure(ltvCard, 'Within 90 days')).toBe('—');
    expect(within(ltvCard).queryByRole('combobox', { name: 'Currency' })).toBeNull();
    const table = within(ltvCard).getByRole('table', { name: 'Lifetime value by install source' });
    const rows = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent));
    expect(rows).toEqual([
      [formatStatsDay('2026-11-20', 'en'), 'Cafe Bazaar', '2', '—', '—', '—'],
      [formatStatsDay('2026-11-13', 'en'), 'Google Play', '4', '0', '—', '—'],
    ]);
    await userEvent.setup().click(within(ltvCard).getByRole('button', { name: 'Download CSV' }));
    const [blob, name] = vi.mocked(saveBlob).mock.calls[0]!;
    expect(name).toBe(`stats-ltv-2026-10-28-${LAST_DAY}.csv`);
    const lines = new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()).slice(3)).split('\r\n');
    expect(lines.slice(1, 3)).toEqual(['2026-11-20,Cafe Bazaar,2,,,', '2026-11-13,Google Play,4,0,,']);
  });

  it('says there are no figures yet on the money cards that have none', async () => {
    const range = (call: { query: Record<string, string> }) => ({ from: call.query['from'], to: call.query['to'], lastDay: LAST_DAY });
    renderPanel(
      '/stats',
      statsApi({
        'GET /v1/admin/stats/sources': (call) => ({ ...range(call), total: { play: 0, bazaar: 0, direct: 0, other: 0, unknown: 0 }, days: [] }),
        'GET /v1/admin/stats/ltv': (call) => ({ ...range(call), currencies: [], currency: null, cohorts: [] }),
        'GET /v1/admin/stats/arppu': (call) => ({ ...range(call), months: [] }),
        'GET /v1/admin/stats/renewals': (call) => ({ ...range(call), lastDay: null, days: [] }),
      }),
    );
    for (const title of ['Sign-ups by install source', 'Lifetime value by install source', 'Revenue per paying person', 'Failed renewals']) {
      const section = await card(title);
      expect(within(section).getByText('No figures yet'), title).toBeTruthy();
      expect(within(section).queryByRole('button', { name: 'Download CSV' }), title).toBeNull();
    }
  });

  it('shows each moderator’s decisions, wait and overturns, nothing about their accounts, and the decisions by day as a table', async () => {
    renderPanel('/stats', statsApi());
    const moderators = await card('Moderators');
    const mina = within(moderators).getByRole('row', { name: /Mina Karimi/ });
    expect(within(mina).getByText('1,013')).toBeTruthy();
    expect(within(mina).getByText('35 min')).toBeTruthy();
    const omid = within(moderators).getByRole('row', { name: /Omid Rahmani/ });
    expect(within(omid).queryByText('Disabled')).toBeNull();
    expect(within(omid).getByText('—')).toBeTruthy();
    // The chart's figures: a table of days and its own CSV.
    await userEvent.setup().click(within(moderators).getByRole('button', { name: 'Show table' }));
    const byDay = within(moderators).getAllByRole('table').at(-1)!;
    expect(within(byDay).getAllByRole('row')).toHaveLength(31);
    expect(within(moderators).getAllByRole('button', { name: 'Download CSV' })).toHaveLength(2);
    await userEvent.setup().click(within(moderators).getAllByRole('button', { name: 'Download CSV' }).at(-1)!);
    expect(vi.mocked(saveBlob).mock.calls.at(-1)?.[1]).toBe(`stats-moderators-days-2026-10-28-${LAST_DAY}.csv`);
  });

  it('labels its chart axes in the page’s direction and speaks the picked day', async () => {
    renderPanel('/stats', statsApi(), { locale: 'fa' });
    const active = await card(messages.fa['stats.active.title']);
    const texts = [...active.querySelectorAll('svg text')].map((text) => text.textContent ?? '');
    expect(texts.length).toBeGreaterThan(3);
    // Each label isolated right to left inside the left-to-right chart: «۶ آبان», never «آبان ۶».
    for (const text of texts) expect(text.startsWith('\u2067') && text.endsWith('\u2069'), text).toBe(true);
    const chart = within(active).getByRole('img');
    chart.focus();
    await userEvent.setup().keyboard('{End}');
    const spoken = active.parentElement!.querySelector('[aria-live="polite"]') ?? active.querySelector('[aria-live="polite"]');
    expect(spoken?.textContent).toContain(messages.fa['stats.metric.dau']);
  });

  it('draws its lines as curves that never leave the plot, with a soft fill under the main one', async () => {
    renderPanel('/stats?days=7', statsApi({ 'GET /v1/admin/stats/daily': (call) => series(call, { dau: (i) => [0, 9, 0, 9, 0, 9, 9][i]!, wau: () => 9, mau: () => 9 }) }));
    const active = await card('Active people');
    const chart = within(active).getByRole('img');
    const svg = chart.querySelector('svg')!;
    const bottom = Number(svg.getAttribute('height')) - 24;
    const lines = [...svg.querySelectorAll('path[fill="none"]')];
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      const d = line.getAttribute('d')!;
      expect(d).toContain('C');
      // Every point and control point (x, y pairs) stays between the plot's top and its axis: no overshoot under 0 or over the top.
      const ys = [...d.matchAll(/-?[\d.]+,(-?[\d.]+)/g)].map((m) => Number(m[1]));
      for (const y of ys) {
        expect(y).toBeGreaterThanOrEqual(10 - 1e-6);
        expect(y).toBeLessThanOrEqual(bottom + 1e-6);
      }
    }
    // One fill, under the first line (daily), from a gradient of its own colour fading to nothing.
    expect(svg.querySelectorAll('path[data-area]')).toHaveLength(1);
    const gradient = svg.querySelector('linearGradient')!;
    expect(gradient.getAttribute('id')).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(gradient.querySelectorAll('stop')).toHaveLength(2);
    // Columns never get one.
    const moderators = await card('Moderators');
    expect(within(moderators).getByRole('img').querySelector('linearGradient')).toBeNull();
  });

  it('steps a count axis by whole numbers: a top of 1 reads 0 and 1, never a label twice', async () => {
    renderPanel('/stats?days=7', statsApi({ 'GET /v1/admin/stats/daily': (call) => series(call, { dau: (i) => i % 2, wau: () => 1, mau: () => 1 }) }));
    const active = await card('Active people');
    expect(axisLabels(within(active).getByRole('img'))).toEqual(['0', '1']);
  });

  it('steps a count axis of up to 3 by one, in the panel’s digits', async () => {
    renderPanel('/stats?days=7', statsApi({ 'GET /v1/admin/stats/daily': (call) => series(call, { dau: (i) => i % 4, wau: () => 3, mau: () => 3 }) }), { locale: 'fa' });
    const active = await card(messages.fa['stats.active.title']);
    expect(axisLabels(within(active).getByRole('img'))).toEqual(['۰', '۱', '۲', '۳']);
    // The moderators' decisions and the subscriptions are counts too: whole steps, each label once.
    for (const title of [messages.fa['stats.moderation.title'], messages.fa['stats.revenue.title']]) {
      for (const chart of within(await card(title)).getAllByRole('img')) {
        const labels = axisLabels(chart);
        expect(new Set(labels).size, labels.join(' ')).toBe(labels.length);
      }
    }
  });

  it('keeps a money axis’s fractional steps, each label as exact as its tick', async () => {
    // A quarter dollar a day, summed into weeks on the narrow chart: 1.75 at most, steps of 0.5.
    const quarters = (call: Parameters<typeof revenue>[0]) => {
      const answer = revenue({ ...call, query: { ...call.query, currency: 'USD' } });
      return { ...answer, days: answer.days.map((d) => ({ ...d, grossMicros: '250000', refundMicros: '0', refunds: 0 })) };
    };
    renderPanel('/stats', statsApi({ 'GET /v1/admin/stats/revenue': quarters }));
    const chart = within(await card('Revenue')).getAllByRole('img')[0]!;
    expect(axisLabels(chart)).toEqual(['$0', '$0.5', '$1', '$1.5', '$2']);
  });

  it('keeps a table’s header in view while its box scrolls: the box with the capped height is the one that scrolls', async () => {
    renderPanel('/stats?days=90', statsApi());
    const active = await card('Active people');
    await userEvent.setup().click(within(active).getByRole('button', { name: 'Show table' }));
    const tables = [
      within(active).getByRole('table', { name: 'Active people' }),
      ...within(await card('Revenue')).getAllByRole('table'),
      within(await card('Retention by sign-up day')).getByRole('table'),
      within(await card('Paying sign-ups')).getByRole('table'),
    ];
    expect(tables.length).toBeGreaterThanOrEqual(6);
    for (const table of tables) {
      const head = table.querySelector('thead')!;
      expect(head.className).toMatch(/(^|\s)sticky(\s|$)/);
      expect(head.className).toMatch(/(^|\s)top-0(\s|$)/);
      // The header sticks to the nearest box that scrolls: it must be the capped one, right around the table.
      const box = scrollBoxOf(head);
      expect(box).toBe(table.parentElement);
      expect(box.className).toMatch(/(^|\s)max-h-/);
      expect(box.className).toMatch(/(^|\s)overflow-auto(\s|$)/);
      expect(box.className).not.toMatch(/overflow-x-auto/);
      // The line under the header is the cells' own (a collapsed border would scroll away).
      expect(head.className).toContain('[&_th]:shadow-');
    }
  });

  it('leaves every other table in its sideways-scrolling box', () => {
    const { container } = render(
      <Table>
        <TableBody>
          <TableRow>
            <TableCell>1</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    expect(container.querySelector('[data-slot="table-container"]')!.className).toBe('relative w-full overflow-x-auto');
  });

  it('sums a narrow chart’s days into whole weeks back from the last day: the newest column is never a stub', async () => {
    // The same amount every day, no refunds: every whole week's column has the same height.
    const even = (call: Parameters<typeof revenue>[0]) => {
      const answer = revenue(call);
      return { ...answer, days: answer.days.map((d) => ({ ...d, grossMicros: '10000000', refundMicros: '0', refunds: 0 })) };
    };
    renderPanel('/stats', statsApi({ 'GET /v1/admin/stats/revenue': even }));
    const revenueCard = await card('Revenue');
    const chart = within(revenueCard).getAllByRole('img')[0]!;
    // 30 days at the default width: 2 + 4 × 7 days, the short group the oldest.
    const columns = [...chart.querySelectorAll('svg path')].map(columnBox);
    expect(columns).toHaveLength(5);
    const week = columns.at(-1)!.height;
    for (const column of columns.slice(1)) expect(column.height).toBeCloseTo(week, 3);
    expect(columns[0]!.height).toBeCloseTo((week * 2) / 7, 1);
    // Only the short group is drawn lighter.
    expect(columns.map((column) => column.opacity)).toEqual(['0.4', null, null, null, null]);
    // The readout names each column's span, and the short one's days.
    const spoken = () => (chart.nextElementSibling?.textContent ?? '').replace(/\s/g, ' ');
    chart.focus();
    const user = userEvent.setup();
    await user.keyboard('{End}');
    expect(spoken()).toMatch(/^Nov 20 – 26, 2026, Payments /);
    await user.keyboard('{Home}');
    expect(spoken()).toMatch(/^Oct 28 – 29, 2026 \(2 days\), Payments /);
  });

  it('groups a year’s columns into whole weeks so none is a hairline, even on a phone', async () => {
    renderPanel('/stats?days=365', statsApi());
    const revenueCard = await card('Revenue');
    const chart = within(revenueCard).getAllByRole('img')[0]!;
    const columns = [...chart.querySelectorAll('svg path')].map(columnBox);
    // At the default width a week's pair would be under 4 px: three weeks a column (17 × 21 + 8 days),
    // 18 of payments and the one refund's.
    expect(columns).toHaveLength(19);
    for (const column of columns) expect(column.width).toBeGreaterThanOrEqual(4);
    chart.focus();
    const user = userEvent.setup();
    await user.keyboard('{End}');
    expect((chart.nextElementSibling?.textContent ?? '').replace(/\s/g, ' ')).toMatch(/^Nov 6 – 26, 2026, /);
    await user.keyboard('{Home}');
    expect((chart.nextElementSibling?.textContent ?? '').replace(/\s/g, ' ')).toMatch(/^Nov 27 – Dec 4, 2025 \(8 days\), /);
  });

  it('measures the plot as it is drawn when it picks the weeks: wide axis labels never leave a column under 4 px', () => {
    // A year of days on a 280 px chart whose axis labels are eight characters wide: the start margin is 64.4 px, not 60.
    const days = Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2025, 11, 3) + i * 86_400_000).toISOString().slice(0, 10));
    const wide = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 200));
    try {
      const { container } = render(
        <I18nProvider>
          <TimeChart
            days={days}
            series={[{ key: 'count', label: 'Count', slot: 1, values: days.map(() => 1) }]}
            label="Count"
            bars
            weeks
            whole
            formatValue={(value) => String(value)}
            formatTick={(value) => String(value).padStart(8, '0')}
          />
        </I18nProvider>,
      );
      const columns = [...container.querySelectorAll('svg path')].map(columnBox);
      expect(columns.length).toBeGreaterThan(0);
      for (const column of columns) expect(column.width).toBeGreaterThanOrEqual(4);
    } finally {
      wide.mockRestore();
    }
  });

  it('shows one notice with one retry when every read fails, not one per card', async () => {
    let down = true;
    const fail = (ok: (call: Parameters<(typeof statsHandlers)['GET /v1/admin/stats/funnel']>[0]) => unknown) => (call: Parameters<(typeof statsHandlers)['GET /v1/admin/stats/funnel']>[0]) =>
      down ? problem(503, 'service_unavailable') : ok(call);
    const api = statsApi(Object.fromEntries(Object.entries(statsHandlers).map(([route, handler]) => [route, fail(handler as never)])));
    renderPanel('/stats', api);
    const alerts = await screen.findAllByText('It could not be loaded');
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Try again' }).filter((b) => b.closest('.hidden') === null)).toHaveLength(1));
    expect(screen.getAllByText('It could not be loaded').filter((a) => a.closest('.hidden') === null)).toHaveLength(1);
    expect(alerts.length).toBeGreaterThan(0);
    down = false;
    await userEvent.setup().click(screen.getAllByRole('button', { name: 'Try again' }).find((b) => b.closest('.hidden') === null)!);
    await card('Moderators');
    await waitFor(() => expect(screen.queryAllByText('It could not be loaded')).toHaveLength(0));
  });

  it('shows the providers’ failure rates', async () => {
    renderPanel('/stats?days=7', statsApi());
    const providers = await card('Providers');
    // sms_fail 200..206 of sms_ok 100..106 + sms_fail.
    expect(within(providers).getAllByText('SMS codes')).toHaveLength(2);
    expect(within(providers).getByText('1,421 failed of 2,142')).toBeTruthy();
  });

  it('says there are no figures yet before the first night', async () => {
    const empty = (call: { query: Record<string, string> }) => ({ from: call.query['from'], to: call.query['to'], lastDay: null, series: [] });
    renderPanel('/stats', statsApi({ 'GET /v1/admin/stats/daily': empty }));
    const active = await card('Active people');
    expect(await within(active).findByText('No figures yet')).toBeTruthy();
    expect(screen.getByText('Days in UTC')).toBeTruthy();
  });

  it('never shows or reads money without dashboard.revenue', async () => {
    signInAs(adminWith(expandGrants(['users.read', 'moderation.*', 'reports.*', 'appeals.*', 'dashboard.read']), ['moderator']));
    const api = statsApi();
    renderPanel('/stats', api);
    await card('Moderators');
    await card('Providers');
    for (const name of ['Revenue', 'Paying sign-ups', 'Sign-ups by install source', 'Lifetime value by install source', 'Revenue per paying person', 'Failed renewals']) {
      expect(screen.queryByRole('heading', { name }), name).toBeNull();
    }
    const money = ['revenue', 'conversion', 'sources', 'ltv', 'arppu', 'renewals'].map((name) => `/v1/admin/stats/${name}`);
    expect(api.calls.filter((c) => money.includes(c.path))).toHaveLength(0);
  });

  it('is for dashboard.read: without it, no request and no access', async () => {
    signInAs(adminWith(['users.read']));
    const api = statsApi();
    renderPanel('/stats', api);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(api.calls.filter((c) => c.path.startsWith('/v1/admin/stats'))).toHaveLength(0);
  });

  it('has words for every sign-up step, provider and saving queue in every language', () => {
    const keys = [
      ...signupStageKeys.map((stage) => `stats.stage.${stage}`),
      ...providerHealthNames.map((name) => `stats.provider.${name}`),
      ...['like', 'match', 'msg'].map((name) => `dashboard.stream.${name}`),
    ];
    for (const key of keys) {
      expect(hasMessage(key), key).toBe(true);
      for (const locale of ['en', 'fa', 'tr'] as const) expect((messages[locale] as Record<string, string>)[key], `${locale}:${key}`).toBeTruthy();
    }
  });
});
