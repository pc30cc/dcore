import { DECK_WEIGHT_DEFAULTS } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { configWriter, deckOf, growthReader, previewOf, VERSION, VIEWER } from './growthFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, wholeText, type Handler } from './panel';

/**
 * `/growth/deck`: the weights (against their defaults), the trial weights
 * and their flag, the refill; a save checks the bounds first and asks
 * before it goes, naming what changed; a person's deck is previewed by
 * public id (now and with the form's weights) for an admin who may see
 * people; read-only without `config.write`.
 */

beforeEach(() => {
  resetPanel();
  signInAs(configWriter);
});

const PREVIEW_ID = 'Pv0000000000000000000a';

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/deck': () => deckOf(),
    ...handlers,
  });
}

const weight = (name: RegExp, index = 0) => screen.getAllByRole<HTMLInputElement>('textbox', { name })[index]!;
const save = () => screen.getByRole('button', { name: 'Save changes' });
const confirmDialog = () => within(screen.getByRole('alertdialog'));

describe('the deck settings', () => {
  it('shows the weights with their defaults, the trial flag and the refill', async () => {
    renderPanel('/growth/deck', api());
    expect((await screen.findAllByRole<HTMLInputElement>('textbox', { name: /^Nearby/ }))[0]!.value).toBe('1');
    expect(weight(/^Complete profile/).value).toBe('0.5');
    expect(screen.getAllByText('Default 0.5').length).toBeGreaterThan(0);
    expect(screen.getByText('deck.trial')).toBeTruthy();
    expect(screen.getByText('Not created')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Cards kept ready' }).value).toBe('200');
    expect(screen.getByRole('button', { name: 'Remove step 14' })).toBeTruthy();
    expect((save() as HTMLButtonElement).disabled).toBe(true);
  });

  it('asks before saving, naming what changed, and sends every value with the version read', async () => {
    const fake = api({ 'PUT /v1/admin/deck': (call) => deckOf({ ...(call.body as object), version: 'ccccccccccccccccccccc3' }) });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    const nearby = await screen.findAllByRole('textbox', { name: /^Nearby/ });
    await user.clear(nearby[0]!);
    await user.type(nearby[0]!, '1.5');
    const queue = screen.getByRole('textbox', { name: 'Cards kept ready' });
    await user.clear(queue);
    await user.type(queue, '250');
    await user.click(save());
    expect(confirmDialog().getByText('New decks use these changes within a minute: weights, refill settings.')).toBeTruthy();
    await user.click(confirmDialog().getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/deck')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/deck')[0]!.body).toEqual({
      baseVersion: VERSION,
      weights: { ...DECK_WEIGHT_DEFAULTS, dist: 1.5 },
      trialWeights: null,
      refill: { queueSize: 250, refillBelow: 50, fetchLimit: 800, maxIdleDays: 30, idleSteps: [7, 14], likerChance: 0, dailyShowCap: 0 },
      passReturnDays: 30,
      qualityPrior: 20,
    });
    expect(await screen.findByText('Deck settings saved.')).toBeTruthy();
  });

  it('saves again without a reload on the version the last save answered', async () => {
    let saves = 0;
    const fake = api({ 'PUT /v1/admin/deck': (call) => deckOf({ ...(call.body as object), version: `ccccccccccccccccccccc${(saves += 1)}` }) });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    await screen.findByRole('textbox', { name: 'Cards kept ready' });
    for (const value of ['250', '260']) {
      // The field is drawn again from the saved settings: read it afresh each round.
      const queue = await waitFor(() => {
        const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Cards kept ready' });
        expect(field.disabled).toBe(false);
        return field;
      });
      await user.clear(queue);
      await user.type(queue, value);
      await user.click(save());
      await user.click(confirmDialog().getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(fake.of('PUT /v1/admin/deck')).toHaveLength(saves));
      expect(await screen.findByText('Deck settings saved.')).toBeTruthy();
    }
    expect(fake.of('PUT /v1/admin/deck').map((c) => (c.body as { baseVersion: string }).baseVersion)).toEqual([VERSION, 'ccccccccccccccccccccc1']);
  });

  it('marks numbers out of bounds and refill rules, and sends nothing', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    const nearby = (await screen.findAllByRole('textbox', { name: /^Nearby/ }))[0]!;
    await user.clear(nearby);
    await user.type(nearby, '12');
    const below = screen.getByRole('textbox', { name: 'Refill when fewer than' });
    await user.clear(below);
    await user.type(below, '200');
    await user.click(save());
    expect(await screen.findByText('Use a number from 0 to 10.')).toBeTruthy();
    expect(screen.getByText('Must be below the cards kept ready.')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(fake.of('PUT /v1/admin/deck')).toHaveLength(0);
  });

  it('keeps the widening steps ascending and below "active within"', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    const add = (await screen.findAllByRole('textbox', { name: 'Add a step' }))[0]!;
    await user.type(add, '40{Enter}');
    await user.click(save());
    expect(await screen.findByText('Steps go up and stay below "active within".')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Remove step 40' }));
    await user.click(screen.getByRole('button', { name: 'Remove step 7' }));
    await user.click(save());
    expect(confirmDialog().getByText('New decks use these changes within a minute: refill settings.')).toBeTruthy();
  });

  it('shows likers sooner as a percentage and the daily show cap, and sends them as a chance and a number', async () => {
    const fake = api({
      'GET /v1/admin/deck': () => deckOf({ refill: { ...deckOf().refill, likerChance: 0.25, dailyShowCap: 400 } }),
      'PUT /v1/admin/deck': (call) => deckOf({ ...(call.body as object) }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    const sooner = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Likers sooner (%)' });
    const cap = screen.getByRole<HTMLInputElement>('textbox', { name: 'Daily show cap' });
    expect(sooner.value).toBe('25');
    expect(cap.value).toBe('400');
    await user.clear(sooner);
    await user.type(sooner, '101');
    await user.clear(cap);
    await user.type(cap, '19');
    await user.click(save());
    expect(await screen.findByText('Use a number from 0 to 100.')).toBeTruthy();
    expect(screen.getByText('Use 0 (off) or a number from 20 to 100000.')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.clear(sooner);
    await user.type(sooner, '7');
    await user.clear(cap);
    await user.type(cap, '0');
    await user.click(save());
    expect(confirmDialog().getByText('New decks use these changes within a minute: refill settings.')).toBeTruthy();
    await user.click(confirmDialog().getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/deck')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/deck')[0]!.body).toMatchObject({ refill: { queueSize: 200, likerChance: 0.07, dailyShowCap: 0 } });
  });

  it('accepts the show cap at its bounds and shows the API\'s refusal at its field', async () => {
    const fake = api({ 'PUT /v1/admin/deck': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/refill/dailyShowCap', code: 'out_of_range', message: 'x' }] }) });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    const cap = await screen.findByRole('textbox', { name: 'Daily show cap' });
    await user.clear(cap);
    await user.type(cap, '100000');
    await user.click(save());
    await user.click(confirmDialog().getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/deck')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/deck')[0]!.body).toMatchObject({ refill: { likerChance: 0, dailyShowCap: 100_000 } });
    expect(await screen.findByText('Out of range.')).toBeTruthy();
  });

  it('shows the like rates’ prior with its help, checks its bounds and sends it', async () => {
    const fake = api({ 'PUT /v1/admin/deck': (call) => deckOf({ ...(call.body as object) }) });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    const prior = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Prior weight (decisions)' });
    expect(prior.value).toBe('20');
    expect(screen.getByText('How many decisions count as much as the average (the rates are kept relative to it: 500 = average).')).toBeTruthy();
    for (const bad of ['0', '1001']) {
      await user.clear(prior);
      await user.type(prior, bad);
      await user.click(save());
      expect(await screen.findByText('Use a number from 1 to 1000.')).toBeTruthy();
      expect(screen.queryByRole('alertdialog')).toBeNull();
    }
    expect(fake.of('PUT /v1/admin/deck')).toHaveLength(0);
    await user.clear(prior);
    await user.type(prior, '35');
    await user.click(save());
    expect(confirmDialog().getByText('New decks use these changes within a minute: prior weight of the like rates.')).toBeTruthy();
    await user.click(confirmDialog().getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/deck')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/deck')[0]!.body).toMatchObject({ qualityPrior: 35, passReturnDays: 30 });
    expect(await screen.findByText('Deck settings saved.')).toBeTruthy();
  });

  it('accepts the prior at its bounds and shows the API\'s refusal at its field', async () => {
    const fake = api({ 'PUT /v1/admin/deck': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/qualityPrior', code: 'out_of_range', message: 'x' }] }) });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    const prior = await screen.findByRole('textbox', { name: 'Prior weight (decisions)' });
    for (const edge of ['1', '1000']) {
      await user.clear(prior);
      await user.type(prior, edge);
      await user.click(save());
      await user.click(confirmDialog().getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(fake.of('PUT /v1/admin/deck').at(-1)!.body).toMatchObject({ qualityPrior: Number(edge) }));
    }
    expect(await screen.findByText('Out of range.')).toBeTruthy();
    expect(prior.getAttribute('aria-invalid')).toBe('true');
  });

  it('starts the trial weights from the weights and saves them', async () => {
    const fake = api({ 'PUT /v1/admin/deck': (call) => deckOf({ ...(call.body as object) }) });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    await user.click(await screen.findByRole('switch', { name: 'Use trial weights' }));
    const trialShuffle = weight(/^Shuffle/, 1);
    expect(trialShuffle.value).toBe(weight(/^Shuffle/, 0).value);
    await user.clear(trialShuffle);
    await user.type(trialShuffle, '2');
    await user.click(save());
    expect(confirmDialog().getByText('New decks use these changes within a minute: trial weights.')).toBeTruthy();
    await user.click(confirmDialog().getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/deck')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/deck')[0]!.body).toMatchObject({ trialWeights: { ...DECK_WEIGHT_DEFAULTS, shuffle: 2 } });
  });

  it('resets the weights to the defaults', async () => {
    const user = userEvent.setup();
    renderPanel('/growth/deck', api({ 'GET /v1/admin/deck': () => deckOf({ weights: { ...DECK_WEIGHT_DEFAULTS, dist: 3 } }) }));
    await waitFor(() => expect(weight(/^Nearby/).value).toBe('3'));
    await user.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(weight(/^Nearby/).value).toBe('1');
    expect((save() as HTMLButtonElement).disabled).toBe(false);
  });

  it('reloads settings saved meanwhile', async () => {
    let version = VERSION;
    const fake = api({
      'GET /v1/admin/deck': () => deckOf({ version, passReturnDays: version === VERSION ? 30 : 45 }),
      'PUT /v1/admin/deck': () => {
        version = 'ddddddddddddddddddddd4';
        return problem(409, 'conflict', { reason: 'settings_changed' });
      },
    });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    const back = await screen.findByRole('textbox', { name: 'Passed people come back after (days)' });
    await user.clear(back);
    await user.type(back, '20');
    await user.click(save());
    await user.click(confirmDialog().getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Someone else saved these settings; they were loaded again.')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Passed people come back after (days)' }).value).toBe('45'));
  });

  it('is read-only without config.write, and offers no preview without users.read', async () => {
    signInAs(growthReader);
    renderPanel('/growth/deck', api());
    expect(await screen.findByText('Read only')).toBeTruthy();
    expect(weight(/^Nearby/).matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset to defaults' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Person (public ID)' })).toBeNull();
  });

  it('writes the numbers in Persian digits', async () => {
    renderPanel('/growth/deck', api(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'ترتیب پروفایل‌ها در کشف' })).toBeTruthy();
    await screen.findByRole('switch');
    expect(screen.getAllByRole<HTMLInputElement>('textbox').some((input) => input.value === '۰٫۵')).toBe(true);
    expect(screen.getAllByRole<HTMLInputElement>('textbox').some((input) => input.value === '۲۰۰')).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'وزن میانگین (تصمیم)' }).value).toBe('۲۰');
    expect(screen.getByText('چند تصمیم به اندازهٔ میانگین حساب می\u200cشود (نرخ\u200cها نسبت به میانگین نگه داشته می\u200cشوند: ۵۰۰ = میانگین).')).toBeTruthy();
  });
});

describe('a person’s deck', () => {
  it('builds it under the weights in force when the form has not changed them', async () => {
    const fake = api({
      'POST /v1/admin/deck/preview': () => [202, { previewId: PREVIEW_ID, expiresAt: '2026-12-01T10:10:00.000Z' }],
      [`GET /v1/admin/deck/preview/${PREVIEW_ID}`]: () => previewOf(false),
    });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Person (public ID)' }), VIEWER);
    await user.click(screen.getByRole('button', { name: 'Show deck' }));
    expect(await screen.findByText('Person 1')).toBeTruthy();
    expect(fake.of('POST /v1/admin/deck/preview')[0]!.body).toEqual({ user: VIEWER });
    expect(screen.getByText('420 candidates read')).toBeTruthy();
    expect(screen.queryByText('With these weights')).toBeNull();
    expect(screen.queryByText(/at the daily show cap/)).toBeNull();
  });

  it('opens a card’s score parts by keyboard, scores with two decimals, and counts the hidden likers only', async () => {
    const fake = api({
      'POST /v1/admin/deck/preview': () => [202, { previewId: PREVIEW_ID, expiresAt: '2026-12-01T10:10:00.000Z' }],
      [`GET /v1/admin/deck/preview/${PREVIEW_ID}`]: () => previewOf(false),
    });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Person (public ID)' }), VIEWER);
    await user.click(screen.getByRole('button', { name: 'Show deck' }));
    expect(await screen.findByText('2 people who liked them not listed')).toBeTruthy();
    // 2.5 reads 2.50, beside 2.10 and 1.70.
    const score = screen.getByRole('button', { name: '2.50 Score details' });
    expect(score.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: '2.10 Score details' })).toBeTruthy();
    score.focus();
    await user.keyboard('{Enter}');
    expect(score.getAttribute('aria-expanded')).toBe('true');
    const details = document.getElementById(score.getAttribute('aria-controls')!)!;
    expect(within(details).getByText('Nearby')).toBeTruthy();
    expect(within(details).getAllByText('1.25')).toHaveLength(2);
    expect(within(details).getByText('Under 5 km')).toBeTruthy();
    // The like-giving beside the parts, relative to the average (0.5), with two decimals.
    expect(within(details).getByText('Like giving (0.5 = average)')).toBeTruthy();
    expect(within(details).getByText('0.42')).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(score.getAttribute('aria-expanded')).toBe('false');
    // Someone who hides their distance: no Nearby term, the distance not shown.
    const hidden = screen.getByRole('button', { name: '1.30 Score details' });
    await user.click(hidden);
    const hiddenDetails = document.getElementById(hidden.getAttribute('aria-controls')!)!;
    expect(within(hiddenDetails).queryByText('Nearby')).toBeNull();
    expect(within(hiddenDetails).getByText('Not shown')).toBeTruthy();
    expect(within(hiddenDetails).getByText('1.30')).toBeTruthy();
  });

  it('counts the people left out at the daily show cap', async () => {
    const fake = api({
      'POST /v1/admin/deck/preview': () => [202, { previewId: PREVIEW_ID, expiresAt: '2026-12-01T10:10:00.000Z' }],
      [`GET /v1/admin/deck/preview/${PREVIEW_ID}`]: () => ({ ...previewOf(false), capped: 3 }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Person (public ID)' }), VIEWER);
    await user.click(screen.getByRole('button', { name: 'Show deck' }));
    expect(await screen.findByText('3 people at the daily show cap not listed')).toBeTruthy();
  });

  it('shows the form’s weights beside, with the moves', async () => {
    let reads = 0;
    const fake = api({
      'POST /v1/admin/deck/preview': () => [202, { previewId: PREVIEW_ID, expiresAt: '2026-12-01T10:10:00.000Z' }],
      [`GET /v1/admin/deck/preview/${PREVIEW_ID}`]: () => (++reads < 2 ? { status: 'pending' } : previewOf(true)),
    });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    const nearby = (await screen.findAllByRole('textbox', { name: /^Nearby/ }))[0]!;
    await user.clear(nearby);
    await user.type(nearby, '2');
    await user.type(screen.getByRole('textbox', { name: 'Person (public ID)' }), VIEWER);
    await user.click(screen.getByRole('button', { name: 'Show deck' }));
    expect(await screen.findByText('Building the deck…')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'With these weights' }, { timeout: 3_000 })).toBeTruthy();
    expect(fake.of('POST /v1/admin/deck/preview')[0]!.body).toEqual({ user: VIEWER, weights: { ...DECK_WEIGHT_DEFAULTS, dist: 2 } });
    const proposed = screen.getByRole('heading', { name: 'With these weights' }).closest('section')!;
    expect(within(proposed).getByText('Up 2')).toBeTruthy();
    expect(within(proposed).getByText('New')).toBeTruthy();
  });

  it('says why a person has no deck', async () => {
    const fake = api({
      'POST /v1/admin/deck/preview': () => [202, { previewId: PREVIEW_ID, expiresAt: '2026-12-01T10:10:00.000Z' }],
      [`GET /v1/admin/deck/preview/${PREVIEW_ID}`]: () => ({ status: 'not_eligible', reason: 'location' }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Person (public ID)' }), VIEWER);
    await user.click(screen.getByRole('button', { name: 'Show deck' }));
    expect(await screen.findByText(wholeText('No deck: no location.'))).toBeTruthy();
  });

  it('refuses a malformed id here and an unknown one from the API', async () => {
    const fake = api({ 'POST /v1/admin/deck/preview': () => problem(404, 'not_found') });
    const user = userEvent.setup();
    renderPanel('/growth/deck', fake);
    const input = await screen.findByRole('textbox', { name: 'Person (public ID)' });
    await user.type(input, 'nope');
    await user.click(screen.getByRole('button', { name: 'Show deck' }));
    expect(await screen.findByText('Enter a public ID.')).toBeTruthy();
    expect(fake.of('POST /v1/admin/deck/preview')).toHaveLength(0);
    await user.clear(input);
    await user.type(input, VIEWER);
    await user.click(screen.getByRole('button', { name: 'Show deck' }));
    expect(await screen.findByText('No account has this ID.')).toBeTruthy();
  });

  it('is offered to a reader who may see people', async () => {
    signInAs(adminWith(['config.read', 'users.read'], ['custom']));
    renderPanel('/growth/deck', api());
    expect(await screen.findByRole('textbox', { name: 'Person (public ID)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  });
});
