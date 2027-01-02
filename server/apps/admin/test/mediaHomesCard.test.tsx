import { expandGrants } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it } from 'vitest';
import { cdnView, configList, mediaView, providersView, rtcView, v } from './appFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';
import { pool as storagePool, primary as storagePrimary } from './storageFixtures';

/** The stores of pictures, voices and videos: a service is connected with its keys, takes a copy, and becomes the main one. */

beforeEach(() => {
  resetPanel();
  signInAs(adminWith(expandGrants(['*']), ['superadmin']));
});

const card = async () => within((await screen.findByText('Where photos, voices and videos are kept', { selector: '[data-slot="card-title"]' })).closest<HTMLElement>('[data-slot="card"]')!);

function open(handlers: Record<string, (call: Call) => unknown>) {
  renderPanel(
    '/app/providers',
    fakeApi({
      'GET /v1/admin/providers': () => providersView(),
      'GET /v1/admin/providers/rtc': () => rtcView(),
      'GET /v1/admin/providers/cdn': () => cdnView(),
      'GET /v1/admin/providers/media': () => mediaView(),
      'GET /v1/admin/config': configList(),
      'GET /v1/admin/storage': () => storagePool([storagePrimary()]),
      ...handlers,
    }),
  );
}

const PLACE = { region: 'de', mediaBucket: 'shown', privateBucket: 'chats', pullUrl: null };

it('connects Bunny with its zones and passwords; the keys are never shown again', async () => {
  const calls: Call[] = [];
  const user = userEvent.setup();
  const saved = mediaView({ bunny: { state: 'saved', location: PLACE, set: ['mediaPassword', 'privatePassword'] } }, { version: v('media-2') });
  open({ 'PUT /v1/admin/providers/media/bunny': (call) => (calls.push(call), saved) });
  const media = await card();
  await user.click(media.getByRole('button', { name: /Bunny/ }));
  await user.type(media.getByRole('textbox', { name: 'Photos and videos zone' }), 'shown');
  await user.type(media.getByRole('textbox', { name: 'Chats zone' }), 'chats');
  await user.type(media.getByLabelText('Photos and videos zone password'), 'one');
  await user.type(media.getByLabelText('Chats zone password'), 'two');
  await user.click(media.getByRole('button', { name: 'Try and save' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]!.body).toEqual({ baseVersion: v('media'), location: PLACE, secrets: { mediaPassword: 'one', privatePassword: 'two' } });
  expect(await media.findByRole('button', { name: 'Keep a copy of everything' })).toBeTruthy();
  const password = media.getByLabelText<HTMLInputElement>('Photos and videos zone password');
  expect([password.type, password.value, password.placeholder]).toEqual(['password', '', 'Saved; enter a new one to change it']);
});

it('says what the test found, and which field is wrong', async () => {
  const user = userEvent.setup();
  let answer = () => problem(409, 'conflict', { reason: 'media_failed', problem: 'keys' });
  open({ 'PUT /v1/admin/providers/media/r2': () => answer() });
  const media = await card();
  await user.click(media.getByRole('button', { name: /R2/ }));
  await user.type(media.getByRole('textbox', { name: 'Account ID' }), 'x');
  await user.click(media.getByRole('button', { name: 'Try and save' }));
  expect((await media.findByRole('alert')).textContent).toMatch(/key or password was refused/);
  answer = () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/location/accountId', code: 'invalid', message: 'x' }] });
  await user.click(media.getByRole('button', { name: 'Try and save' }));
  await waitFor(() => expect(media.getByRole('textbox', { name: 'Account ID' }).getAttribute('aria-invalid')).toBe('true'));
});

it('a copy on its way cannot be made the main store; a whole one can, after a question', async () => {
  const calls: Call[] = [];
  const user = userEvent.setup();
  let bunny: object = { state: 'copy', location: PLACE, set: ['mediaPassword', 'privatePassword'], job: { kind: 'fill', seen: 120, moved: 120, error: null, done: false } };
  open({
    'GET /v1/admin/providers/media': () => mediaView({ bunny }),
    'POST /v1/admin/providers/media/bunny/state': (call) => (calls.push(call), mediaView({ server: { state: 'copy', ready: true }, bunny: { state: 'main', location: PLACE } }, { main: 'bunny', version: v('media-2') })),
  });
  const media = await card();
  await user.click(media.getByRole('button', { name: /Bunny/ }));
  expect(media.getByText(/Copying: 120 files/)).toBeTruthy();
  expect(media.getByRole<HTMLButtonElement>('button', { name: 'Make it the main store' }).disabled).toBe(true);
  bunny = { ...bunny, ready: true, job: { kind: 'fill', seen: 200, moved: 200, error: null, done: true } };
  await waitFor(() => expect(media.getByRole<HTMLButtonElement>('button', { name: 'Make it the main store' }).disabled).toBe(false), { timeout: 6_000 });
  await user.click(media.getByRole('button', { name: 'Make it the main store' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Make it the main store' }));
  await waitFor(() => expect(calls[0]?.body).toEqual({ baseVersion: v('media'), action: 'main' }));
  expect(await media.findByText('Main: Bunny')).toBeTruthy();
}, 15_000);

it('says where our own server keeps the files, and that they can be backed up and brought back', async () => {
  const calls: Call[] = [];
  const user = userEvent.setup();
  const standing = mediaView().backup!;
  let backup = { ...standing, last: { ...standing.last!, missing: 3 } };
  open({
    'GET /v1/admin/providers/media': () => mediaView({}, { backup }),
    'POST /v1/admin/providers/media/backup': (call) => (calls.push(call), mediaView({}, { backup: (backup = { ...backup, asked: 'restore' }) })),
  });
  const media = await card();
  for (const place of ['/var/lib/docker/volumes/app_minio-data/_data', 'https://s3.example.com', 'https://media.example.com', '/var/lib/docker/volumes/app_media-backups/_data']) expect(media.getByText(place)).toBeTruthy();
  expect(media.getByText(/Here now: 1,?240 files/)).toBeTruthy();
  expect(media.getByText(/though the backup has them: 3 files/)).toBeTruthy();
  await user.click(media.getByRole('button', { name: 'Restore lost files' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Restore lost files' }));
  await waitFor(() => expect(calls.map((call) => call.body)).toEqual([{ action: 'restore' }]));
  expect(await media.findByText('Starting…')).toBeTruthy();
  expect(media.getByRole<HTMLButtonElement>('button', { name: 'Back up now' }).disabled).toBe(true);
});
