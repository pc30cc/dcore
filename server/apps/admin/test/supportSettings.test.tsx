import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { queryClient } from '../src/lib/queries';
import { supportKeys } from '../src/lib/support';
import { resetToastsForTests } from '../src/lib/toast';
import { fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { agent, MINA, reader, replyOf, settingsOf, tagOf, TAGS, writer } from './supportFixtures';

/**
 * `/support/settings`: the ready answers in the order they are offered in
 * (one language at least, an edit sends only what changed, a delete asks
 * first, a move is one write of the whole order), how soon the team answers
 * (a save names the version it was built from) and the tags; to be read
 * only without `support.manage`.
 */

beforeEach(() => {
  resetPanel();
  resetToastsForTests();
  signInAs(agent);
});

const SETTINGS = 'PUT /v1/admin/support/settings';
const ORDER = 'PUT /v1/admin/support/replies/order';
const CREATE = 'POST /v1/admin/support/replies';

const REFUND = replyOf('501');
const THANKS = replyOf('502', { title: 'Thanks', category: null, sort: 5, body: { tr: 'Teşekkürler' } });
const HELP = replyOf('503', { title: 'Account help', category: 'account', sort: 6, body: { fa: 'تنظیمات را ببینید.' } });

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/support/settings': () => settingsOf(),
    'GET /v1/admin/support/replies': () => ({ items: [REFUND, THANKS, HELP] }),
    'GET /v1/admin/support/tags': () => ({ items: TAGS }),
    ...handlers,
  });
}

const main = () => within(screen.getByRole('main'));
const number = (name: string) => screen.findByRole<HTMLInputElement>('spinbutton', { name });
/** Types a number over the one that stands there, as a hand does: a press, the digits, away. */
function put(field: HTMLInputElement, digits: string): void {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: digits } });
  fireEvent.blur(field);
}
const HOURS = 'How soon do you answer?';
const DAYS = 'When does a talk without a reply close?';
const OPEN = 'How many open requests may one person have?';
const topics = async (user: ReturnType<typeof userEvent.setup>) => user.click(await screen.findByRole('button', { name: /^Another time for some topics/ }));

describe('the times', () => {
  it('are three questions with a number each, saved together with the version they were read at', async () => {
    const fake = api({ [SETTINGS]: (call) => settingsOf({ ...(call.body as object), version: 'v2-bbbbbbbbbbbbbbbbbbbb', updatedAt: '2026-11-30T09:00:00.000Z', updatedBy: MINA }) });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    // A number says its unit, and is a plain number while it is typed over.
    const hours = await number(HOURS);
    expect(hours.value).toBe('24 hours');
    expect(hours.getAttribute('aria-valuetext')).toBe('24 hours');
    expect(screen.getByText('Closed talks are deleted after 730 days.')).toBeTruthy();
    // Nothing changed yet: the save is quiet.
    expect(main().getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    put(hours, '۱۲');
    expect(hours.value).toBe('12 hours');
    // The topics with a time of their own are folded, and named while they are.
    expect(screen.getByText('Safety: 4 hours')).toBeTruthy();
    await topics(user);
    expect((await number('Payments')).value).toBe('Like the rest');
    await user.click(screen.getByRole('button', { name: 'Safety like the rest' }));
    expect((await number('Safety')).value).toBe('Like the rest');
    put(await number('Privacy and data'), '8');
    await user.click(main().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of(SETTINGS)).toHaveLength(1));
    expect(fake.of(SETTINGS)[0]!.body).toEqual({ baseVersion: 'v1-aaaaaaaaaaaaaaaaaaaa', defaultHours: 12, categoryHours: { privacy: 8 }, autoCloseDays: 7, maxOpen: 3 });
    // The card starts again from the saved version, naming who changed it.
    expect(await screen.findByText('Mina Karimi')).toBeTruthy();
    expect(main().getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
  });

  it('move by one with the plus and the minus and with the arrows; a topic’s own time begins from everybody’s', async () => {
    const user = userEvent.setup();
    renderPanel('/support/settings', api());
    const open = await number(OPEN);
    const box = within(open.parentElement!);
    await user.click(box.getByRole('button', { name: 'More' }));
    expect(open.value).toBe('4 requests');
    fireEvent.keyDown(open, { key: 'ArrowDown' });
    fireEvent.keyDown(open, { key: 'PageDown' });
    // Never below the least there is.
    expect(open.value).toBe('1 request');
    expect(box.getByRole<HTMLButtonElement>('button', { name: 'Less' }).disabled).toBe(true);
    await topics(user);
    const payments = await number('Payments');
    await user.click(within(payments.parentElement!).getByRole('button', { name: 'Less' }));
    expect(payments.value).toBe('23 hours');
    await user.click(main().getByRole('button', { name: 'Discard' }));
    expect(open.value).toBe('3 requests');
    expect(payments.value).toBe('Like the rest');
  });

  it('bring a number past its bounds back to the nearest one, so that none is ever sent', async () => {
    const fake = api({ [SETTINGS]: (call) => settingsOf({ ...(call.body as object), version: 'v2-bbbbbbbbbbbbbbbbbbbb' }) });
    renderPanel('/support/settings', fake);
    const days = await number(DAYS);
    put(days, '90');
    expect(days.value).toBe('60 days');
    put(days, '');
    expect(days.value).toBe('60 days');
    await userEvent.setup().click(main().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of(SETTINGS)[0]!.body).toMatchObject({ autoCloseDays: 60 }));
  });

  it('say the server’s refusal of a number at that number, with its bounds, and keep what was typed', async () => {
    const fake = api({
      [SETTINGS]: () =>
        problem(422, 'field_invalid', {
          errors: [
            { pointer: '/categoryHours/safety', code: 'out_of_range', message: 'Use a number from 1 to 168.' },
            { pointer: '/maxOpen', code: 'out_of_range', message: 'Use a number from 1 to 10.' },
          ],
        }),
    });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    put(await number(HOURS), '30');
    await user.click(main().getByRole('button', { name: 'Save' }));
    // One of them is in the fold: it opens, so that the reason is seen.
    const reason = await screen.findByText('Between 1 and 168.');
    const safety = await number('Safety');
    expect(safety.getAttribute('aria-invalid')).toBe('true');
    expect(safety.getAttribute('aria-describedby')).toBe(reason.id);
    expect((await number(OPEN)).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Between 1 and 10.')).toBeTruthy();
    expect(screen.queryByText(/Use a number from/)).toBeNull();
    expect((await number(HOURS)).value).toBe('30 hours');
    // A number that is changed is no longer called wrong.
    put(safety, '6');
    expect(screen.queryByText('Between 1 and 168.')).toBeNull();
  });

  it('say a refusal of something this card does not hold as a notice', async () => {
    const fake = api({ [SETTINGS]: () => problem(422, 'field_invalid', { errors: [{ pointer: '/somethingNew', code: 'out_of_range', message: 'x' }] }) });
    renderPanel('/support/settings', fake);
    put(await number(OPEN), '4');
    await userEvent.setup().click(main().getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Check this value.')).toBeTruthy();
  });

  it('changed meanwhile by somebody else are read again, and it is said', async () => {
    let version = 'v1-aaaaaaaaaaaaaaaaaaaa';
    const fake = api({
      'GET /v1/admin/support/settings': () => settingsOf({ version, defaultHours: version === 'v1-aaaaaaaaaaaaaaaaaaaa' ? 24 : 36 }),
      [SETTINGS]: () => {
        version = 'v9-cccccccccccccccccccc';
        return problem(409, 'conflict', { reason: 'support_settings_changed' });
      },
    });
    renderPanel('/support/settings', fake);
    put(await number(OPEN), '5');
    await userEvent.setup().click(main().getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The times had changed meanwhile. Look at them as they are now and change them again.')).toBeTruthy();
    await waitFor(async () => expect((await number(HOURS)).value).toBe('36 hours'));
    expect((await number(OPEN)).value).toBe('3 requests');
  });

  it('stay with what is being typed, and so do the ready answers and the tags, when reading them again fails', async () => {
    let late = false;
    const orLate =
      (answer: () => unknown): Handler =>
      () =>
        late ? problem(429, 'rate_limited') : answer();
    const fake = api({
      'GET /v1/admin/support/settings': orLate(() => settingsOf()),
      'GET /v1/admin/support/replies': orLate(() => ({ items: [REFUND, THANKS, HELP] })),
      'GET /v1/admin/support/tags': orLate(() => ({ items: TAGS })),
    });
    renderPanel('/support/settings', fake);
    put(await number(OPEN), '5');
    await userEvent.setup().click(await main().findByRole('button', { name: /^Tags/ }));
    expect(await main().findByText('urgent')).toBeTruthy();
    late = true;
    await act(() => queryClient.invalidateQueries({ queryKey: ['support'] }));
    for (const key of [supportKeys.settings, supportKeys.replies, supportKeys.tags]) expect(queryClient.getQueryState(key)?.status).toBe('error');
    expect((await number(OPEN)).value).toBe('5 requests');
    expect(rows()).toHaveLength(3);
    expect(main().getByText('urgent')).toBeTruthy();
  });
});

const rows = () => within(main().getByRole('list', { name: 'Ready answers' })).getAllByRole('listitem');
const titles = () => rows().map((row) => row.querySelector('bdi')?.textContent);
const openReply = async (user: ReturnType<typeof userEvent.setup>, title: string) => user.click(await main().findByRole('button', { name: new RegExp(`^${title}`) }));

describe('the ready answers', () => {
  it('stand in their order with their topic and first words, the place of the name marked, and what is missing said', async () => {
    renderPanel('/support/settings', api());
    await main().findByText('Refund steps');
    expect(titles()).toEqual(['Refund steps', 'Thanks', 'Account help']);
    const [refund, thanks, help] = rows();
    expect(within(refund!).getByText('Payments')).toBeTruthy();
    // The people who read them write Persian: that text is shown, and the other languages are named.
    expect(within(refund!).getByText('Their name').parentElement?.textContent).toBe('سلام Their name، وجه ظرف سه روز بازگردانده می‌شود.');
    expect(within(refund!).getByText('English')).toBeTruthy();
    expect(within(thanks!).getByText('Every topic')).toBeTruthy();
    expect(within(thanks!).getByText('Not written in Persian')).toBeTruthy();
    expect(within(help!).queryByText('Persian')).toBeNull();
  });

  it('a new one is a name and its words, the person’s name put in with a press, and it goes to the end', async () => {
    const fake = api({ [CREATE]: (call) => [201, { reply: replyOf('600', call.body as object) }] });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    await user.click(await main().findByRole('button', { name: 'New answer' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New answer' }));
    // Nothing is written yet: nothing to save.
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    await user.type(dialog.getByRole('textbox', { name: 'Name of this answer' }), 'Photo review');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('Write the text in at least one language.')).toBeTruthy();
    expect(fake.of(CREATE)).toHaveLength(0);
    const text = dialog.getByRole<HTMLTextAreaElement>('textbox', { name: 'Text' });
    await waitFor(() => expect(document.activeElement).toBe(text));
    // Written in Persian, from right to left, whatever language the panel is in.
    expect(text.getAttribute('dir')).toBe('rtl');
    await user.type(text, 'سلام عزیز');
    text.setSelectionRange(4, 4);
    await user.click(dialog.getByRole('button', { name: 'Their name' }));
    // While it is written the mark is in the panel's words, a space on the side that touches a word.
    expect(text.value).toBe('سلام {name} عزیز');
    // Under it, how it will reach somebody.
    expect(dialog.getByText('Sara will read this').closest('figure')!.querySelector('p')?.textContent).toBe('سلام Sara عزیز');
    await user.selectOptions(dialog.getByRole('combobox', { name: 'For which topic?' }), 'privacy');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of(CREATE)).toHaveLength(1));
    expect(fake.of(CREATE)[0]!.body).toEqual({ title: 'Photo review', category: 'privacy', sort: 7, body: { fa: 'سلام {name} عزیز' } });
    await waitFor(() => expect(titles()).toEqual(['Refund steps', 'Thanks', 'Account help', 'Photo review']));
  });

  it('keep one token for the name on the wire, whatever the panel’s language calls it', async () => {
    const fake = api({ [CREATE]: (call) => [201, { reply: replyOf('600', call.body as object) }] });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake, { locale: 'fa' });
    await user.click(await main().findByRole('button', { name: 'پاسخ تازه' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'پاسخ تازه' }));
    await user.type(dialog.getByRole('textbox', { name: 'نام این پاسخ' }), 'سلام');
    await user.click(dialog.getByRole('button', { name: 'نام شخص' }));
    const text = dialog.getByRole<HTMLTextAreaElement>('textbox', { name: 'نوشته' });
    expect(text.value).toBe('{نام}');
    await user.click(dialog.getByRole('button', { name: 'ذخیره' }));
    await waitFor(() => expect(fake.of(CREATE)[0]!.body).toMatchObject({ body: { fa: '{name}' } }));
  });

  it('are written in another language only when that is asked for, or already done', async () => {
    const fake = api({ [CREATE]: (call) => [201, { reply: replyOf('600', call.body as object) }] });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    await user.click(await main().findByRole('button', { name: 'New answer' }));
    let dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByRole('tab')).toBeNull();
    await user.type(dialog.getByRole('textbox', { name: 'Name of this answer' }), 'Hello');
    await user.click(dialog.getByRole('button', { name: 'Write it in another language too' }));
    await user.click(dialog.getByRole('tab', { name: 'English' }));
    const text = dialog.getByRole<HTMLTextAreaElement>('textbox', { name: 'Text in English' });
    expect(text.getAttribute('dir')).toBe('ltr');
    await user.type(text, 'Hi {{name}, your photo is in review.');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of(CREATE)[0]!.body).toMatchObject({ body: { en: 'Hi {name}, your photo is in review.' } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // One that is written in two has both at hand at once, each marked as written.
    await openReply(user, 'Refund steps');
    dialog = within(await screen.findByRole('dialog', { name: 'Edit answer' }));
    expect(dialog.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['فارسیWritten', 'EnglishWritten', 'Türkçe']);
  });

  it('send only what changed, and cannot be saved while nothing did', async () => {
    const fake = api({ 'PATCH /v1/admin/support/replies/501': (call) => ({ reply: replyOf('501', call.body as object) }) });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    await openReply(user, 'Refund steps');
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit answer' }));
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    await user.selectOptions(dialog.getByRole('combobox', { name: 'For which topic?' }), '');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/support/replies/501')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/support/replies/501')[0]!.body).toEqual({ category: null });
  });

  it('are deleted after asking', async () => {
    const fake = api({ 'DELETE /v1/admin/support/replies/501': () => [204, undefined] });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    await openReply(user, 'Refund steps');
    await user.click(within(await screen.findByRole('dialog', { name: 'Edit answer' })).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Delete this ready answer?' });
    expect(within(confirm).getByText('“Refund steps” will no longer be offered.')).toBeTruthy();
    expect(fake.of('DELETE /v1/admin/support/replies/501')).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(fake.of('DELETE /v1/admin/support/replies/501')).toHaveLength(1));
    await waitFor(() => expect(titles()).toEqual(['Thanks', 'Account help']));
  });

  it('say when the list is full', async () => {
    const fake = api({ [CREATE]: () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '', code: 'support_full', message: 'full' }] }) });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    await user.click(await main().findByRole('button', { name: 'New answer' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Name of this answer' }), 'One more');
    await user.type(dialog.getByRole('textbox', { name: 'Text' }), 'متن');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('The list is full. Remove one first.')).toBeTruthy();
  });

  it('where there are none, the page says what they are for and offers the first', async () => {
    renderPanel('/support/settings', api({ 'GET /v1/admin/support/replies': () => ({ items: [] }) }));
    expect(await screen.findByText('Write the answers to what you are often asked, once.')).toBeTruthy();
    expect(main().getAllByRole('button', { name: 'New answer' })).toHaveLength(1);
  });
});

describe('the order of the ready answers', () => {
  /** Picks a row up by the keyboard, moves it `by` rows and puts it down. */
  async function move(title: string, by: number) {
    // jsdom has no layout: each row is given its place, or the keyboard finds no neighbour.
    rows().forEach((row, at) => {
      row.getBoundingClientRect = () => ({ x: 0, y: at * 70, top: at * 70, left: 0, right: 300, bottom: at * 70 + 70, width: 300, height: 70, toJSON: () => null });
    });
    const from = titles().indexOf(title) + 1;
    const grip = main().getByRole('button', { name: `Pick up ${title}` });
    grip.focus();
    fireEvent.keyDown(grip, { code: 'Space' });
    await screen.findByText(`${title} picked up, place ${from} of 3.`);
    await act(() => new Promise((done) => setTimeout(done, 20)));
    for (let step = 1; step <= Math.abs(by); step += 1) {
      fireEvent.keyDown(grip, { code: by > 0 ? 'ArrowDown' : 'ArrowUp' });
      await screen.findByText(`${title} is over place ${from + Math.sign(by) * step} of 3.`);
    }
    fireEvent.keyDown(grip, { code: 'Space' });
  }

  it('is changed by moving one, at once and with one write of the whole list', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const fake = api({ [ORDER]: () => new Promise((resolve) => (answer = resolve)) });
    renderPanel('/support/settings', fake);
    await main().findByText('Refund steps');
    await move('Account help', -2);
    // The list is in the new order before the server has answered.
    await waitFor(() => expect(titles()).toEqual(['Account help', 'Refund steps', 'Thanks']));
    expect(fake.of(ORDER).map((call) => call.body)).toEqual([{ order: ['503', '501', '502'] }]);
    answer({ items: [{ ...HELP, sort: 0 }, { ...REFUND, sort: 1 }, { ...THANKS, sort: 2 }] });
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(titles()).toEqual(['Account help', 'Refund steps', 'Thanks']);
  });

  it('stands as the server has it when the move is refused, and says why', async () => {
    const more = replyOf('504', { title: 'Added meanwhile', sort: 1 });
    let refused = false;
    const fake = api({
      'GET /v1/admin/support/replies': () => ({ items: refused ? [REFUND, more, THANKS, HELP] : [REFUND, THANKS, HELP] }),
      [ORDER]: () => {
        refused = true;
        return problem(409, 'conflict', { reason: 'support_replies_changed' });
      },
    });
    renderPanel('/support/settings', fake);
    await main().findByText('Refund steps');
    await move('Refund steps', 1);
    expect(await screen.findByText('The list had changed meanwhile. Look at it as it is now and move it again.')).toBeTruthy();
    await waitFor(() => expect(titles()).toEqual(['Refund steps', 'Added meanwhile', 'Thanks', 'Account help']));
  });

  it('put back where it was sends nothing, and a list of one has nothing to move', async () => {
    const fake = api();
    const view = renderPanel('/support/settings', fake);
    await main().findByText('Refund steps');
    const grip = main().getByRole('button', { name: 'Pick up Thanks' });
    grip.focus();
    fireEvent.keyDown(grip, { code: 'Space' });
    await screen.findByText('Thanks picked up, place 2 of 3.');
    await act(() => new Promise((done) => setTimeout(done, 20)));
    fireEvent.keyDown(grip, { code: 'Escape' });
    await screen.findByText('Thanks went back to its place.');
    expect(fake.of(ORDER)).toHaveLength(0);
    view.unmount();
    resetPanel();
    signInAs(agent);
    renderPanel('/support/settings', api({ 'GET /v1/admin/support/replies': () => ({ items: [REFUND] }) }));
    await main().findByText('Refund steps');
    expect(main().queryByRole('button', { name: /^Pick up/ })).toBeNull();
  });
});

describe('the tags', () => {
  const unfold = async (user: ReturnType<typeof userEvent.setup>) => user.click(await main().findByRole('button', { name: /^Tags/ }));

  it('are folded with their number; one is added, renamed and turned off, and a name in use is said at the field', async () => {
    let taken = true;
    const fake = api({
      'POST /v1/admin/support/tags': (call) => (taken ? problem(409, 'conflict', { reason: 'tag_exists' }) : [201, { tag: tagOf(9, (call.body as { name: string }).name) }]),
      'PATCH /v1/admin/support/tags/2': (call) => ({ tag: { ...tagOf(2, 'urgent'), ...(call.body as object) } }),
    });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    expect(await within(await main().findByRole('button', { name: /^Tags/ })).findByText('3')).toBeTruthy();
    expect(main().queryByText('urgent')).toBeNull();
    await unfold(user);
    await user.click(main().getByRole('button', { name: 'New tag' }));
    let dialog = within(await screen.findByRole('dialog', { name: 'New tag' }));
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Refund');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('This tag exists.')).toBeTruthy();
    taken = false;
    await user.clear(dialog.getByRole('textbox', { name: 'Name' }));
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'chargeback');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await main().findByText('chargeback')).toBeTruthy();

    await user.click(main().getByRole('switch', { name: 'urgent on' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/support/tags/2')[0]!.body).toEqual({ active: false }));
    await user.click(main().getByRole('button', { name: 'Rename urgent' }));
    dialog = within(await screen.findByRole('dialog', { name: 'Rename' }));
    await user.clear(dialog.getByRole('textbox', { name: 'Name' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('Required.')).toBeTruthy();
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'priority');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/support/tags/2').at(-1)!.body).toEqual({ name: 'priority' }));
  });

  it('say when the most of them are there', async () => {
    const fake = api({ 'POST /v1/admin/support/tags': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '', code: 'support_full', message: 'full' }] }) });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    await unfold(user);
    await user.click(main().getByRole('button', { name: 'New tag' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'one more');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('You have the most tags allowed.')).toBeTruthy();
  });
});

describe('without support.manage', () => {
  it.each([
    ['a reader', reader],
    ['an agent without settings', writer],
  ])('%s sees everything and changes nothing', async (_who, admin) => {
    signInAs(admin);
    const user = userEvent.setup();
    renderPanel('/support/settings', api());
    expect(await main().findByText('Refund steps')).toBeTruthy();
    expect(await screen.findByText('Read only')).toBeTruthy();
    expect((await number(HOURS)).disabled).toBe(true);
    // The topics with a time of their own are open: nothing on this card can be pressed.
    expect((await number('Safety')).value).toBe('4 hours');
    expect(main().queryByRole('button', { name: 'Save' })).toBeNull();
    expect(main().queryByRole('button', { name: 'New answer' })).toBeNull();
    expect(main().queryByRole('button', { name: /^Pick up/ })).toBeNull();
    await user.click(main().getByRole('button', { name: /^Tags/ }));
    expect(await main().findByText('urgent')).toBeTruthy();
    expect(main().queryByRole('button', { name: 'New tag' })).toBeNull();
    expect(main().queryByRole('switch')).toBeNull();
    // A ready answer opens to be read.
    await openReply(user, 'Refund steps');
    const dialog = await screen.findByRole('dialog', { name: 'Ready answer' });
    // Its fields cannot be changed: the focus still goes inside the dialog, never stays behind it.
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Their name' })).toBeNull();
  });
});
