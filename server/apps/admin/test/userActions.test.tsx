import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminWith, owner, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { agent, replyOf, summaryOf } from './supportFixtures';
import { ADMIN, action, chooseMore, detail, fullAdmin, openMore, personApi, SARA } from './userFixtures';

/**
 * What is done with a person from their page: the sheet behind «More» with
 * its questions, the way back of each thing that stands against them, the
 * decisions on their texts, and a message the team writes first.
 */

beforeEach(() => {
  resetPanel();
  signInAs(fullAdmin);
});

const FA_SPAM = 'از حساب شما پیام‌های ناخواسته یا تبلیغاتی فرستاده شده است.';
const FA_HARASS = 'شما دیگر کاربران را آزار داده‌اید یا مزاحمشان شده‌اید.';

const PERSON = `/v1/admin/users/${SARA}`;

/** Somebody with a warning. */
const api = (extra: Record<string, Handler> = {}) => personApi({ [`GET ${PERSON}`]: () => detail({ standing: [action('51')] }), ...extra });

const result = (sideEffects: 'done' | 'failed' = 'done') => ({ user: detail(), action: action('60'), sideEffects });

/** One thing of the sheet behind «More», with the dialog it asks in. */
async function open(item: string) {
  const user = userEvent.setup();
  return { user, dialog: await chooseMore(user, item) };
}

describe('what stands behind «More»', () => {
  it('says what each thing does to them before it is chosen, only what the role covers, the deletion last', async () => {
    renderPanel(`/users/${SARA}`, api());
    const more = await openMore(userEvent.setup());
    expect(more.getAllByRole('button', { name: /[.]$/ }).map((button) => button.textContent)).toEqual([
      'WarnThey read your message and lose nothing.',
      'SuspendThey stay out of the app until the day you choose.',
      'ShadowbanNobody sees them, and they are not told.',
      'BanThey are out of the app until you let them back.',
      'Sign out everywhereThey have to sign in again on every phone.',
      'RenameTheir name changes, and they read why.',
      'Delete accountThey can come back for some days; then everything is erased.',
    ]);
  });

  it('is not there for a role that may do none of it', async () => {
    signInAs(adminWith(['users.read', 'users.gift']));
    renderPanel(`/users/${SARA}`, api());
    const head = within((await screen.findByRole('heading', { level: 1, name: /Sara Ahmadi/ })).closest('header')!);
    expect(head.getByRole('button', { name: 'Give a gift' })).toBeTruthy();
    expect(head.queryByRole('button', { name: 'More' })).toBeNull();
    expect(head.queryByRole('button', { name: 'Message' })).toBeNull();
  });

  it('gives the focus back to «More» once what was chosen there is closed', async () => {
    renderPanel(`/users/${SARA}`, api());
    const { user, dialog } = await open('Rename');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(within(screen.getByRole('main')).getByRole('button', { name: 'More' })));
  });
});

describe('action dialogs', () => {
  it('warns: the message follows the reason in the person’s language until edited, then the exact body is sent', async () => {
    const fake = api({ [`POST /v1/admin/users/${SARA}/warn`]: () => result() });
    renderPanel(`/users/${SARA}`, fake);
    const { user, dialog } = await open('Warn');
    expect(within(dialog).getByRole('heading', { name: 'Warn Sara Ahmadi' })).toBeTruthy();
    const reason = within(dialog).getByLabelText('Reason');
    const message = within(dialog).getByLabelText<HTMLTextAreaElement>(/Message to Sara Ahmadi/);
    await user.selectOptions(reason, 'spam');
    await waitFor(() => expect(message.value).toBe(FA_SPAM));
    expect(message.dir).toBe('rtl');
    await user.selectOptions(reason, 'harassment');
    expect(message.value).toBe(FA_HARASS);
    await user.type(message, ' Again.');
    await user.selectOptions(reason, 'spam');
    expect(message.value).toBe(`${FA_HARASS} Again.`);
    expect(fake.of(`POST /v1/admin/users/${SARA}/warn`)).toHaveLength(0);
    await user.type(within(dialog).getByLabelText(/Internal note/), 'second time');
    await user.click(within(dialog).getByRole('button', { name: 'Warn' }));
    await waitFor(() => expect(fake.of(`POST /v1/admin/users/${SARA}/warn`)).toHaveLength(1));
    expect(fake.of(`POST /v1/admin/users/${SARA}/warn`)[0]?.body).toEqual({ reason: 'spam', reasonText: `${FA_HARASS} Again.`, note: 'second time' });
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('suspends only with an end, and maps an end the API refuses', async () => {
    let calls = 0;
    const fake = api({
      [`POST /v1/admin/users/${SARA}/suspend`]: () => {
        calls += 1;
        return calls === 1 ? problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/endsAt', code: 'ends_in_past', message: 'x' }] }) : result();
      },
    });
    renderPanel(`/users/${SARA}`, fake);
    const { user, dialog } = await open('Suspend');
    await user.selectOptions(within(dialog).getByLabelText('Reason'), 'spam');
    await user.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    expect(within(dialog).getByText('Choose when it ends.')).toBeTruthy();
    expect(fake.of(`POST /v1/admin/users/${SARA}/suspend`)).toHaveLength(0);
    await user.selectOptions(within(dialog).getByLabelText('Until'), '3d');
    await user.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    expect(await within(dialog).findByText('Choose a later date.')).toBeTruthy();
    const body = fake.of(`POST /v1/admin/users/${SARA}/suspend`)[0]?.body as { endsAt: string; reasonText: string };
    expect(Math.abs(Date.parse(body.endsAt) - (Date.now() + 3 * 86_400_000))).toBeLessThan(60_000);
    expect(body.reasonText).toBe(FA_SPAM);
  });

  it('shadowbans without a message, and says when the app side was late', async () => {
    const fake = api({ [`POST /v1/admin/users/${SARA}/shadowban`]: () => result('failed') });
    renderPanel(`/users/${SARA}`, fake);
    const { user, dialog } = await open('Shadowban');
    expect(within(dialog).queryByLabelText(/Message to/)).toBeNull();
    await user.selectOptions(within(dialog).getByLabelText('Reason'), 'fake');
    await user.click(within(dialog).getByRole('button', { name: 'Shadowban' }));
    await waitFor(() => expect(fake.of(`POST /v1/admin/users/${SARA}/shadowban`)[0]?.body).toEqual({ reason: 'fake' }));
    expect(await screen.findByText('Saved. Some updates in the app will be late.')).toBeTruthy();
  });

  it('bans and, when asked, bans the phone and devices too, for the same period', async () => {
    signInAs(adminWith([...ADMIN, 'moderation.device_bans'], ['admin']));
    const fake = api({
      [`POST /v1/admin/users/${SARA}/ban`]: () => result(),
      'POST /v1/admin/device-bans': () => [201, { items: [] }],
    });
    renderPanel(`/users/${SARA}`, fake);
    const { user, dialog } = await open('Ban');
    await user.selectOptions(within(dialog).getByLabelText('Reason'), 'spam');
    await user.selectOptions(within(dialog).getByLabelText('Until'), '30d');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Also ban phone, devices and Google account' }));
    expect(fake.of('POST /v1/admin/device-bans')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Ban' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/device-bans')).toHaveLength(1));
    const ban = fake.of(`POST /v1/admin/users/${SARA}/ban`)[0]?.body as { endsAt: string };
    // Tied to the ban: lifting it or overturning its appeal removes them.
    expect(fake.of('POST /v1/admin/device-bans')[0]?.body).toEqual({ from: 'user', user: SARA, kinds: ['device', 'phone', 'google'], reason: 'moderation:spam', expiresAt: ban.endsAt, forAction: '60' });
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('offers the phone and devices only to a role that may ban them, and only for a ban', async () => {
    const fake = api();
    renderPanel(`/users/${SARA}`, fake);
    const { dialog } = await open('Ban');
    expect(within(dialog).queryByRole('checkbox', { name: 'Also ban phone, devices and Google account' })).toBeNull();
  });

  it('takes back what stands with the button beside it, each its own', async () => {
    const until = '2027-01-20T10:00:00.000Z';
    const fake = api({
      [`GET ${PERSON}`]: () => detail({ status: 'suspended', standing: [action('51'), action('53', { kind: 'suspension', reason: 'harassment', endsAt: until, admin: { id: '3', displayName: 'Mina' } })] }),
      [`POST ${PERSON}/lift`]: () => result(),
    });
    renderPanel(`/users/${SARA}`, fake);
    const user = userEvent.setup();
    const card = within(await screen.findByRole('region', { name: 'What stands against them now' }));
    // The heavier one first, with why, until when and by whom.
    expect(card.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['SuspendedHarassment · until Jan 20, 2027 · by MinaEnd the suspension', 'Has a warningSpam · Nov 21, 2026 · by MinaTake the warning back']);
    await user.click(card.getByRole('button', { name: 'End the suspension' }));
    const dialog = await screen.findByRole('dialog');
    expect(fake.of(`POST ${PERSON}/lift`)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Lift' }));
    await waitFor(() => expect(fake.of(`POST ${PERSON}/lift`)[0]?.body).toEqual({ actionId: '53' }));
  });

  it('shows what stands, and no way back, to a role that may not take it', async () => {
    signInAs(adminWith(['users.read', 'users.warn']));
    renderPanel(`/users/${SARA}`, api());
    const card = within(await screen.findByRole('region', { name: 'What stands against them now' }));
    expect(card.getByText('Has a warning')).toBeTruthy();
    expect(card.queryByRole('button')).toBeNull();
  });

  it('signs out everywhere and deletes after a question, with the note', async () => {
    const fake = api({
      [`POST /v1/admin/users/${SARA}/revoke-sessions`]: () => ({ sessions: 2, sideEffects: 'done' }),
      [`POST /v1/admin/users/${SARA}/delete`]: () => ({ user: detail({ status: 'deleted' }), purgeAt: '2026-12-26T10:00:00.000Z', sideEffects: 'done' }),
    });
    renderPanel(`/users/${SARA}`, fake);
    let { user, dialog } = await open('Sign out everywhere');
    await user.type(within(dialog).getByLabelText(/Internal note/), 'lost phone');
    expect(fake.of(`POST /v1/admin/users/${SARA}/revoke-sessions`)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Sign out everywhere' }));
    await waitFor(() => expect(fake.of(`POST /v1/admin/users/${SARA}/revoke-sessions`)[0]?.body).toEqual({ note: 'lost phone' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    ({ user, dialog } = await open('Delete account'));
    await user.click(within(dialog).getByRole('button', { name: 'Delete account' }));
    await waitFor(() => expect(fake.of(`POST /v1/admin/users/${SARA}/delete`)[0]?.body).toEqual({}));
  });

  it('renames with a reason and the profile version; a refused name and a stale profile have their words', async () => {
    let calls = 0;
    const fake = api({
      [`PATCH /v1/admin/users/${SARA}/profile`]: () => {
        calls += 1;
        return calls === 1 ? problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/displayName', code: 'name_refused', message: 'x' }] }) : problem(409, 'conflict', { detail: 'The profile changed; reload it.', reason: 'stale' });
      },
    });
    renderPanel(`/users/${SARA}`, fake);
    const { user, dialog } = await open('Rename');
    const field = within(dialog).getByLabelText('Display name');
    await user.clear(field);
    await user.type(field, 'Sara');
    await user.selectOptions(within(dialog).getByLabelText('Reason'), 'offensive');
    await user.click(within(dialog).getByRole('button', { name: 'Rename' }));
    expect(await within(dialog).findByText('This name is not allowed.')).toBeTruthy();
    expect(fake.of(`PATCH /v1/admin/users/${SARA}/profile`)[0]?.body).toEqual({ displayName: 'Sara', reason: 'offensive', version: 12 });
    await user.click(within(dialog).getByRole('button', { name: 'Rename' }));
    expect(await screen.findByText('The profile changed. It was reloaded.')).toBeTruthy();
  });
});

describe('action dialogs: review fixes', () => {
  it('drops the message’s “required” once a chosen reason fills it', async () => {
    renderPanel(`/users/${SARA}`, api());
    const { user, dialog } = await open('Warn');
    await user.click(within(dialog).getByRole('button', { name: 'Warn' }));
    expect(within(dialog).getAllByText('Required.')).toHaveLength(2);
    await user.selectOptions(within(dialog).getByLabelText('Reason'), 'spam');
    const message = within(dialog).getByLabelText<HTMLTextAreaElement>(/Message to Sara Ahmadi/);
    await waitFor(() => expect(message.value).toBe(FA_SPAM));
    expect(within(dialog).queryByText('Required.')).toBeNull();
    expect(message.getAttribute('aria-invalid')).toBe('false');
    // The person's language by its name, not its code.
    expect(within(dialog).getByText('Persian')).toBeTruthy();
  });

  it('puts a missing or past date on the date field, and shows the end in the panel’s calendar', async () => {
    renderPanel(`/users/${SARA}`, api());
    const { user, dialog } = await open('Suspend');
    await user.selectOptions(within(dialog).getByLabelText('Reason'), 'spam');
    await user.selectOptions(within(dialog).getByLabelText('Until'), 'date');
    await user.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    const date = within(dialog).getByLabelText<HTMLInputElement>('Date');
    expect(date.getAttribute('aria-invalid')).toBe('true');
    expect(within(dialog).getByText('Choose a date.')).toBeTruthy();
    expect(within(dialog).getByLabelText('Until').getAttribute('aria-invalid')).toBe('false');
    fireEvent.change(date, { target: { value: '2020-01-01' } });
    await user.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    expect(within(dialog).getByText('Choose a later date.')).toBeTruthy();
    expect(date.getAttribute('aria-invalid')).toBe('true');
    const later = new Date(Date.now() + 10 * 86_400_000);
    const day = `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, '0')}-${String(later.getDate()).padStart(2, '0')}`;
    fireEvent.change(date, { target: { value: day } });
    expect(within(dialog).queryByText('Choose a later date.')).toBeNull();
    expect(within(dialog).getByText(/^Until /)).toBeTruthy();
  });

  it('calls the lift’s text an internal note: no message to the person, whatever stands', async () => {
    const fake = api({
      [`GET /v1/admin/users/${SARA}`]: () => detail({ shadowbanned: true, standing: [action('52', { kind: 'shadowban', reasonText: 'Shadowban.' })] }),
      [`POST /v1/admin/users/${SARA}/lift`]: () => result(),
    });
    renderPanel(`/users/${SARA}`, fake);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Show them again' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByLabelText(/Message to/)).toBeNull();
    const note = within(dialog).getByLabelText<HTMLTextAreaElement>(/Internal note/);
    expect(note.getAttribute('lang')).toBeNull();
    await user.type(note, 'flagged by mistake');
    await user.click(within(dialog).getByRole('button', { name: 'Lift' }));
    await waitFor(() => expect(fake.of(`POST /v1/admin/users/${SARA}/lift`)[0]?.body).toEqual({ actionId: '52', reasonText: 'flagged by mistake' }));
  });

  it('starts the sign-out and delete questions with an empty note: a cancelled note is never sent', async () => {
    const fake = api({ [`POST /v1/admin/users/${SARA}/delete`]: () => ({ user: detail({ status: 'deleted' }), purgeAt: '2026-12-26T10:00:00.000Z', sideEffects: 'done' }) });
    renderPanel(`/users/${SARA}`, fake);
    let { user, dialog } = await open('Sign out everywhere');
    await user.type(within(dialog).getByLabelText(/Internal note/), 'about the person');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    ({ user, dialog } = await open('Delete account'));
    expect(within(dialog).getByLabelText<HTMLTextAreaElement>(/Internal note/).value).toBe('');
    await user.click(within(dialog).getByRole('button', { name: 'Delete account' }));
    await waitFor(() => expect(fake.of(`POST /v1/admin/users/${SARA}/delete`)[0]?.body).toEqual({}));
  });

  it('offers a deleted account nothing at all, and says until when it can be restored', async () => {
    renderPanel(
      `/users/${SARA}`,
      api({ [`GET /v1/admin/users/${SARA}`]: () => detail({ status: 'deleted', deletedAt: '2026-11-26T10:00:00.000Z', purgeAt: '2026-12-26T10:00:00.000Z' }) }),
    );
    await screen.findByRole('heading', { name: /Sara Ahmadi/ });
    expect(screen.getByText(/^Restorable until /)).toBeTruthy();
    expect(screen.queryByText(/Deleted · /)).toBeNull();
    for (const name of ['More', 'Give a gift', 'Message', 'Take the warning back']) expect(within(screen.getByRole('main')).queryByRole('button', { name }), name).toBeNull();
  });
});

describe('the verified mark', () => {
  const VERIFIER = adminWith([...ADMIN, 'users.verify'], ['admin']);
  const REVOKE = `POST ${PERSON}/verified/revoke`;

  it('is taken back with a reason, one press or their own words, and goes from the page', async () => {
    signInAs(VERIFIER);
    const fake = api({ [`GET ${PERSON}`]: () => detail({ verified: true, city: { en: 'Shiraz' } }), [REVOKE]: () => ({ user: detail({ verified: false }), sideEffects: 'done' }) });
    renderPanel(`/users/${SARA}`, fake);
    expect(await screen.findByText('Verified')).toBeTruthy();
    const { user, dialog } = await open('Take the verified mark back');
    expect(within(dialog).getByRole('heading', { name: 'Take the verified mark back from Sara Ahmadi?' })).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Take it back' }));
    expect(within(dialog).getByText('Required.')).toBeTruthy();
    expect(fake.of(REVOKE)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'The photos have changed since' }));
    expect(within(dialog).getByRole<HTMLTextAreaElement>('textbox', { name: 'Reason' }).value).toBe('The photos have changed since');
    await user.click(within(dialog).getByRole('button', { name: 'Take it back' }));
    await waitFor(() => expect(fake.of(REVOKE)[0]?.body).toEqual({ reason: 'The photos have changed since' }));
    await waitFor(() => expect(screen.queryByText('Verified')).toBeNull());
    // What a write's answer does not carry stays as it was read.
    expect(screen.getByText('Shiraz')).toBeTruthy();
  });

  it('is offered only for somebody who has it, and only to a role that verifies', async () => {
    for (const [me, verified] of [
      [VERIFIER, false],
      [fullAdmin, true],
    ] as const) {
      signInAs(me);
      const { unmount } = renderPanel(`/users/${SARA}`, api({ [`GET ${PERSON}`]: () => detail({ verified }) }));
      const more = await openMore(userEvent.setup());
      expect(more.getByRole('button', { name: /^Rename/ })).toBeTruthy();
      expect(more.queryByRole('button', { name: /verified mark/ })).toBeNull();
      unmount();
      resetPanel();
    }
  });

  it('says somebody took it already, and reads the person again', async () => {
    signInAs(VERIFIER);
    let verified = true;
    const fake = api({
      [`GET ${PERSON}`]: () => detail({ verified }),
      [REVOKE]: () => {
        verified = false;
        return problem(409, 'conflict', { reason: 'not_verified' });
      },
    });
    renderPanel(`/users/${SARA}`, fake);
    const { user, dialog } = await open('Take the verified mark back');
    await user.type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'another face');
    await user.click(within(dialog).getByRole('button', { name: 'Take it back' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.queryByText('Verified')).toBeNull());
  });
});

describe('writing to them first', () => {
  const START = `POST ${PERSON}/tickets`;
  const talkApi = (extra: Record<string, Handler> = {}) =>
    api({
      [`GET ${PERSON}`]: () => detail({ locale: 'fa' }),
      [`GET ${PERSON}/tickets`]: () => ({ items: [summaryOf('90', { status: 'closed' })] }),
      'GET /v1/admin/support/replies': () => ({ items: [replyOf('5')] }),
      'GET /v1/admin/support/tags': () => ({ items: [] }),
      ...extra,
    });

  beforeEach(() => signInAs(agent));

  it('begins a request with the message, a ready answer already in their language and with their name', async () => {
    let sent = 0;
    const fake = talkApi({
      [START]: () => {
        sent += 1;
        return sent === 1 ? problem(503, 'unavailable') : [201, { ticket: summaryOf('700', { subject: null }), sideEffects: 'done' }];
      },
    });
    const { router } = renderPanel(`/users/${SARA}`, fake);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Message' }));
    const dialog = await screen.findByRole('dialog', { name: 'Message to Sara Ahmadi' });
    const send = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Send' });
    expect(send.disabled).toBe(true);
    await user.click(await within(dialog).findByRole('button', { name: 'Refund steps' }));
    const text = within(dialog).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    expect(text.value).toBe('سلام Sara Ahmadi، وجه ظرف سه روز بازگردانده می‌شود.');
    expect(document.activeElement).toBe(text);
    await user.click(send);
    await waitFor(() => expect(fake.of(START)).toHaveLength(1));
    // The answer was lost: the same message goes again under the same id, so it is there once.
    await waitFor(() => expect(send.disabled).toBe(false));
    await user.click(send);
    await waitFor(() => expect(router.state.location.pathname).toBe('/support/700'));
    const [first, second] = fake.of(START).map((call) => call.body as { body: string; clientId: string });
    expect(first!.body).toBe(text.value);
    expect(second).toEqual(first);
    expect(first!.clientId).toMatch(/^[0-9a-f-]{36}$/);
    // The words are in no address.
    expect(router.state.location.search).toBe('');
  });

  it('keeps what is written when it is refused, and when the notice that says so is put away', async () => {
    const fake = talkApi({ [START]: () => problem(409, 'conflict', { reason: 'ticket_open' }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    await user.click(await screen.findByRole('button', { name: 'Message' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: 'Message' }), 'Good news.');
    await user.click(within(dialog).getByRole('button', { name: 'Send' }));
    const notice = (await screen.findByText('You already have an open talk with this person. Write there.')).closest('div')!;
    // The notice lies over the sheet, not outside it: a press on it is for the notice alone.
    fireEvent.pointerDown(within(notice).getByRole('button', { name: 'Close', hidden: true }), { button: 0, pointerType: 'mouse' });
    fireEvent.click(within(notice).getByRole('button', { name: 'Close', hidden: true }));
    await waitFor(() => expect(notice.isConnected).toBe(false));
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(within(dialog).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe('Good news.');
  });

  it('opens the talk that is going on instead of a second one', async () => {
    const fake = talkApi({ [`GET ${PERSON}/tickets`]: () => ({ items: [summaryOf('88', { status: 'answered', user: { id: SARA, name: 'Sara Ahmadi', status: 'active' } })] }) });
    const { router } = renderPanel(`/users/${SARA}`, fake);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Message' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/support/88'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fake.of(START)).toHaveLength(0);
  });

  it('is not there for a role that reads the requests without answering them', async () => {
    signInAs(adminWith(['users.read', 'support.read']));
    renderPanel(`/users/${SARA}`, talkApi());
    await screen.findByRole('heading', { level: 1, name: /Sara Ahmadi/ });
    expect(screen.queryByRole('button', { name: 'Message' })).toBeNull();
  });

  it('stands between the gift and «More» for the owner, the gift first', async () => {
    signInAs({ ...owner, permissions: [...ADMIN, 'users.gift', 'support.read', 'support.write'] });
    renderPanel(`/users/${SARA}`, talkApi());
    const head = within((await screen.findByRole('heading', { level: 1, name: /Sara Ahmadi/ })).closest('header')!);
    expect(head.getAllByRole('button').map((button) => button.textContent).slice(-3)).toEqual(['Give a gift', 'Message', 'More']);
  });
});

describe('text decisions', () => {
  it('approves the waiting texts with the profile version', async () => {
    const fake = api({ [`POST /v1/admin/moderation/texts/${SARA}/approve`]: () => ({ texts: {}, sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    await user.click(await screen.findByRole('button', { name: 'Approve texts' }));
    await waitFor(() => expect(fake.of(`POST /v1/admin/moderation/texts/${SARA}/approve`)[0]?.body).toEqual({ version: 12 }));
    expect(await screen.findByText('Approved.')).toBeTruthy();
  });

  it('rejects with the keys: 2 chooses the second reason, Enter sends the parts that wait', async () => {
    const fake = api({ [`POST /v1/admin/moderation/texts/${SARA}/reject`]: () => ({ texts: {}, sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    await user.click(await screen.findByRole('button', { name: 'Reject texts' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('checkbox', { name: 'About and job' })).toHaveProperty('checked', true);
    // Each answer is named by its question, as on the profile tab.
    expect(within(dialog).getByRole('checkbox', { name: 'A good day' })).toHaveProperty('checked', true);
    expect(within(dialog).getByRole('checkbox', { name: 'My travel' })).toHaveProperty('checked', false);
    fireEvent.keyDown(window, { code: 'Digit2', key: '2' });
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: /Offensive language/ })).toHaveProperty('checked', true));
    expect(fake.of(`POST /v1/admin/moderation/texts/${SARA}/reject`)).toHaveLength(0);
    fireEvent.keyDown(window, { code: 'Enter', key: 'Enter' });
    await waitFor(() => expect(fake.of(`POST /v1/admin/moderation/texts/${SARA}/reject`)[0]?.body).toEqual({ version: 12, reason: 'offensive', profile: true, prompts: [0] }));
    expect(await screen.findByText('Rejected.')).toBeTruthy();
  });

  it('says the profile changed on a stale version, and reloads it', async () => {
    const fake = api({ [`POST /v1/admin/moderation/texts/${SARA}/reject`]: () => problem(409, 'conflict', { detail: 'The profile changed; reload it.', reason: 'stale' }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    await user.click(await screen.findByRole('button', { name: 'Reject texts' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('radio', { name: /Sexual content/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('The profile changed. It was reloaded.')).toBeTruthy();
    await waitFor(() => expect(fake.of(`GET /v1/admin/users/${SARA}`).length).toBeGreaterThan(1));
  });

  it('Enter on Cancel, on the close button or on a part backs out or toggles: it never sends the rejection', async () => {
    const fake = api({ [`POST /v1/admin/moderation/texts/${SARA}/reject`]: () => ({ texts: {}, sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    for (const control of ['Cancel', 'Close']) {
      await user.click(await screen.findByRole('button', { name: 'Reject texts' }));
      const dialog = await screen.findByRole('dialog');
      await user.keyboard('3');
      await waitFor(() => expect(within(dialog).getByRole('radio', { name: /Sexual content/ })).toHaveProperty('checked', true));
      within(dialog).getByRole('button', { name: control }).focus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    await user.click(await screen.findByRole('button', { name: 'Reject texts' }));
    const dialog = await screen.findByRole('dialog');
    await user.keyboard('3');
    const part = within(dialog).getByRole('checkbox', { name: 'About and job' });
    part.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(fake.of(`POST /v1/admin/moderation/texts/${SARA}/reject`)).toHaveLength(0);
    // From the chosen reason itself, Enter still sends.
    within(dialog).getByRole('radio', { name: /Sexual content/ }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(fake.of(`POST /v1/admin/moderation/texts/${SARA}/reject`)).toHaveLength(1));
  });

  it('moves the focus to the reason a digit chooses, so one option looks chosen', async () => {
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api());
    await user.click(await screen.findByRole('button', { name: 'Reject texts' }));
    const dialog = await screen.findByRole('dialog');
    await user.keyboard('4');
    const chosen = within(dialog).getAllByRole('radio').find((radio) => (radio as HTMLInputElement).checked);
    expect(chosen).toBeTruthy();
    expect(document.activeElement).toBe(chosen);
  });

  it('offers a decision on a profile whose only text is its opening question', async () => {
    const held = detail();
    const asked = { ...held, profile: { ...held.profile!, about: null, job: null, textState: 'approved', prompts: [], opener: { text: 'Best tea of your life?', status: 'checking' } } };
    const fake = api({ [`GET /v1/admin/users/${SARA}`]: () => asked, [`POST /v1/admin/moderation/texts/${SARA}/reject`]: () => ({ texts: {}, sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    expect(await screen.findByText('Best tea of your life?')).toBeTruthy();
    expect(screen.queryByText('Nothing written.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Reject texts' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(1);
    await user.keyboard('2');
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(fake.of(`POST /v1/admin/moderation/texts/${SARA}/reject`)[0]?.body).toEqual({ version: 12, reason: 'offensive', profile: false, prompts: [], opener: true }));
  });

  it('says why an opening question was taken off', async () => {
    const held = detail();
    const taken = { ...held, profile: { ...held.profile!, opener: { text: 'Buy my course?', status: 'rejected', rejectReason: 'commercial' } } };
    renderPanel(`/users/${SARA}`, api({ [`GET /v1/admin/users/${SARA}`]: () => taken }));
    const label = (await screen.findByText('Opening question')).closest('dt')!;
    expect(label.textContent).toContain('Advertising');
    expect(screen.getByText('Buy my course?')).toBeTruthy();
  });

  it('says there are no texts, and offers no decision, when the profile has none', async () => {
    signInAs(fullAdmin);
    const empty = detail();
    renderPanel(`/users/${SARA}`, api({ [`GET /v1/admin/users/${SARA}`]: () => ({ ...empty, profile: { ...empty.profile!, about: null, job: null, prompts: [] } }) }));
    expect(await screen.findByText('Nothing written.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reject texts' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve texts' })).toBeNull();
  });
});
