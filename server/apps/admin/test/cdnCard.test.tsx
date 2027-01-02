import { expandGrants } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it } from 'vitest';
import { cdnView, mediaView, configList, providersView, rtcView, v } from './appFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';
import { pool as storagePool, primary as storagePrimary } from './storageFixtures';

/** The CDN card: an address is tried before it is saved, and what the server's test found is said in words. */

beforeEach(() => {
  resetPanel();
  signInAs(adminWith(expandGrants(['*']), ['superadmin']));
});

const card = async () => within((await screen.findByText('CDN', { selector: '[data-slot="card-title"]' })).closest<HTMLElement>('[data-slot="card"]')!);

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

it('tries an address, then turns the service on', async () => {
  const calls: Call[] = [];
  const user = userEvent.setup();
  open({
    'POST /v1/admin/providers/cdn/check': (call) => (calls.push(call), { problem: null, seen: 'bunny', ms: 42 }),
    'PUT /v1/admin/providers/cdn': (call) => (calls.push(call), cdnView({ provider: 'bunny', origin: 'https://a.b-cdn.net', version: v('cdn-2') })),
  });
  const cdn = await card();
  expect(cdn.getByText('Straight from our server')).toBeTruthy();
  await user.click(cdn.getByRole('radio', { name: 'Bunny' }));
  // What the service pulls from is named, to be copied there.
  expect(cdn.getByText('https://media.example.com')).toBeTruthy();
  await user.type(cdn.getByRole('textbox', { name: 'Address at the service' }), 'a.b-cdn.net');
  await user.click(cdn.getByRole('button', { name: 'Try it' }));
  expect(await cdn.findByText('It works: the file came back in 42 ms.')).toBeTruthy();
  await user.click(cdn.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[0]!.body).toEqual({ provider: 'bunny', origin: 'a.b-cdn.net' });
  expect(calls[1]!.body).toEqual({ baseVersion: v('cdn'), provider: 'bunny', origin: 'a.b-cdn.net' });
  expect(await screen.findByText('Through Bunny')).toBeTruthy();
});

it('says why a service was not taken', async () => {
  const user = userEvent.setup();
  open({ 'PUT /v1/admin/providers/cdn': () => problem(409, 'conflict', { reason: 'cdn_failed', problem: 'open' }) });
  const cdn = await card();
  await user.click(cdn.getByRole('radio', { name: 'ArvanCloud' }));
  await user.type(cdn.getByRole('textbox', { name: 'Address at the service' }), 'cdn.example.com');
  await user.click(cdn.getByRole('button', { name: 'Save' }));
  expect(await cdn.findByText(/hands files to anyone/)).toBeTruthy();
});
