import { PICTURE_LIMITS, picturePath, type AdminPicture } from '@app/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PictureField } from '../src/components/form/PictureField';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { setFetchForTests } from '../src/lib/http';
import { keptSize, pictureNameOf, preparePicture } from '../src/lib/pictures';
import { queryClient } from '../src/lib/queries';
import { adminWith, API, fakeApi, problem, renderPanel, resetPanel, signInAs, wholeText } from './panel';

/**
 * The picture library: `/content/pictures`, what a chosen file becomes before
 * it is sent, and the field a settings form chooses a picture with.
 */

function picture(n: number, over: Partial<AdminPicture> = {}): AdminPicture {
  return {
    id: String(n),
    path: picturePath(n.toString(16).padStart(32, '0')),
    name: `Picture ${n}`,
    width: 1080,
    height: 1440,
    bytes: 120_000,
    blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
    usedBy: [],
    createdAt: '2026-12-29T10:00:00.000Z',
    createdBy: { id: '1', displayName: 'Sara Owner' },
    ...over,
  };
}

/** What the browser's decoder answers for a file: its size, or nothing it can open. */
function decoder(size: { width: number; height: number } | null) {
  const close = vi.fn();
  vi.stubGlobal('createImageBitmap', async () => {
    if (!size) throw new DOMException('no', 'InvalidStateError');
    return { ...size, close };
  });
  return close;
}

/** A canvas that writes what it is told to be; its drawings are kept. */
function canvasWriting(type: string) {
  const drawn: number[][] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: (_: unknown, ...box: number[]) => drawn.push(box) } as unknown as RenderingContext);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob(['drawn'], { type })));
  return drawn;
}

const choose = (files: File[]) => {
  const input = document.querySelector<HTMLInputElement>('[data-slot="picture-files"]')!;
  fireEvent.change(input, { target: { files } });
};

beforeEach(() => {
  resetPanel();
  signInAs(adminWith(['content.read', 'content.write']));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a file on its way to the library', () => {
  it('goes as it is when it is light and fits', async () => {
    const close = decoder({ width: 900, height: 1200 });
    const file = new File(['x'], 'spring.webp', { type: 'image/webp' });
    expect(await preparePicture(file)).toBe(file);
    expect(close).toHaveBeenCalledOnce();
  });

  it("is drawn at the size it is kept at when it is a camera's, or a format the library does not take", async () => {
    const drawn = canvasWriting('image/webp');
    decoder({ width: 3024, height: 4032 });
    const sent = await preparePicture(new File(['x'], 'IMG_1.HEIC', { type: 'image/heic' }));
    expect(sent.type).toBe('image/webp');
    expect(drawn).toEqual([[0, 0, 1080, 1440]]);
    // Small, but not one of the three formats.
    decoder({ width: 300, height: 200 });
    await preparePicture(new File(['x'], 'moving.gif', { type: 'image/gif' }));
    expect(drawn[1]).toEqual([0, 0, 300, 200]);
    expect(keptSize(500, 9600)).toEqual({ width: 125, height: 2400 });
  });

  it('is refused here when the browser cannot open it', async () => {
    decoder(null);
    await expect(preparePicture(new File(['x'], 'notes.pdf', { type: 'application/pdf' }))).rejects.toMatchObject({ code: 'field_invalid', errors: [{ code: 'picture_unreadable' }] });
  });

  it("takes its first name from the file's", () => {
    expect(pictureNameOf('هفت‌سین ۱.jpeg')).toBe('هفت‌سین ۱');
    expect(pictureNameOf('.png')).toBeNull();
    expect(pictureNameOf(`${'a'.repeat(PICTURE_LIMITS.nameMax - 1)}😀.png`)).toBe('a'.repeat(PICTURE_LIMITS.nameMax - 1));
  });
});

describe('/content/pictures', () => {
  const open = (handlers: Parameters<typeof fakeApi>[0], items: AdminPicture[]) => {
    const api = fakeApi({ 'GET /v1/admin/pictures': () => ({ items, max: 200 }), ...handlers });
    renderPanel('/content/pictures', api);
    return api;
  };

  it('shows every picture with the ones in the app marked, and opens one', async () => {
    open({}, [picture(1), picture(2, { usedBy: ['app.seasons'] })]);
    const tile = await screen.findByRole('button', { name: /Open .*Picture 2/ });
    expect(within(tile).getByText('In the app')).toBeTruthy();
    expect(tile.querySelector('img')!.src).toBe(`${API}${picture(2).path}`);
    expect(within(screen.getByRole('button', { name: /Open .*Picture 1/ })).queryByText('In the app')).toBeNull();
    fireEvent.click(tile);
    const dialog = await screen.findByRole('dialog', { name: 'Picture 2' });
    expect(within(dialog).getByText('Seasons')).toBeTruthy();
    // One the app shows stays.
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Delete the picture' }).disabled).toBe(true);
  });

  it('adds files one after another, each under the name of its file, and says when one cannot be opened', async () => {
    decoder({ width: 900, height: 1200 });
    let next = 10;
    const api = open({ 'POST /v1/admin/pictures': (call) => [201, { picture: picture((next += 1), { name: call.query.name! }), added: true }] }, []);
    expect(await screen.findByText('No pictures yet')).toBeTruthy();
    const spring = new File(['spring'], 'spring.png', { type: 'image/png' });
    choose([spring, new File(['yalda'], 'yalda.webp', { type: 'image/webp' })]);
    expect(await screen.findByText(wholeText('2 pictures added.'))).toBeTruthy();
    const sent = api.of('POST /v1/admin/pictures');
    expect(sent.map((call) => call.query)).toEqual([{ name: 'spring' }, { name: 'yalda' }]);
    expect(sent[0]!.body).toBe(spring);
    // The new ones first.
    expect(screen.getAllByRole('button', { name: /^Open .*(yalda|spring)/ }).map((tile) => tile.textContent)).toEqual(['yalda', 'spring']);

    decoder(null);
    choose([new File(['x'], 'broken.jpg', { type: 'image/jpeg' })]);
    expect(await screen.findByText('This file could not be opened. Choose another picture.')).toBeTruthy();
    expect(api.of('POST /v1/admin/pictures')).toHaveLength(2);
  });

  it('gives a picture another name and deletes one nothing shows', async () => {
    const api = open(
      {
        'PATCH /v1/admin/pictures/1': (call) => ({ picture: picture(1, call.body as { name: string }) }),
        'DELETE /v1/admin/pictures/1': () => undefined,
      },
      [picture(1)],
    );
    fireEvent.click(await screen.findByRole('button', { name: /Open .*Picture 1/ }));
    const save = await screen.findByRole<HTMLButtonElement>('button', { name: 'Save the name' });
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Nowruz ' } });
    fireEvent.click(save);
    expect(await screen.findByRole('dialog', { name: 'Nowruz' })).toBeTruthy();
    expect(api.of('PATCH /v1/admin/pictures/1')[0]!.body).toEqual({ name: 'Nowruz' });

    fireEvent.click(screen.getByRole('button', { name: 'Delete the picture' }));
    const sure = await screen.findByRole('alertdialog', { name: 'Delete this picture?' });
    fireEvent.click(within(sure).getByRole('button', { name: 'Delete the picture' }));
    expect(await screen.findByText('No pictures yet')).toBeTruthy();
    expect(api.of('DELETE /v1/admin/pictures/1')).toHaveLength(1);
  });

  it('says why when the app began to show it meanwhile', async () => {
    open({ 'DELETE /v1/admin/pictures/1': () => problem(409, 'conflict', { reason: 'picture_in_use' }) }, [picture(1)]);
    fireEvent.click(await screen.findByRole('button', { name: /Open .*Picture 1/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the picture' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete the picture' }));
    expect(await screen.findByText('The app shows this picture now. Put another one there first, then delete it.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Picture 1' })).toBeTruthy();
  });

  it('only shows them to who may not change the content', async () => {
    signInAs(adminWith(['content.read']));
    open({}, [picture(1)]);
    fireEvent.click(await screen.findByRole('button', { name: /Open .*Picture 1/ }));
    expect(await screen.findByRole('dialog', { name: 'Picture 1' })).toBeTruthy();
    for (const name of ['Add a picture', 'Save the name', 'Delete the picture']) expect(screen.queryByRole('button', { name, hidden: true })).toBeNull();
  });
});

describe('the picture field of a form', () => {
  function Form() {
    const [value, setValue] = useState<string | null>(null);
    return (
      <>
        <PictureField id="season-picture" value={value} onChange={setValue} />
        <output>{value ?? 'none'}</output>
      </>
    );
  }
  const show = (api: ReturnType<typeof fakeApi>) => {
    setFetchForTests(api.fetchFn);
    render(
      <I18nProvider>
        <QueryClientProvider client={queryClient}>
          <Form />
        </QueryClientProvider>
      </I18nProvider>,
    );
  };

  it('chooses one of the library, another in its place, and none', async () => {
    show(fakeApi({ 'GET /v1/admin/pictures': () => ({ items: [picture(1), picture(2)], max: 200 }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose a picture' }));
    fireEvent.click(await screen.findByRole('button', { name: /Choose .*Picture 2/ }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(picture(2).path));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Change the picture' }));
    const mine = await screen.findByRole('button', { name: /Choose .*Picture 2/ });
    expect(mine.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /Choose .*Picture 1/ }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(picture(1).path));

    fireEvent.click(screen.getByRole('button', { name: 'Remove the picture' }));
    expect(screen.getByRole('status').textContent).toBe('none');
  });

  it('takes one added on the spot at once', async () => {
    decoder({ width: 900, height: 1200 });
    show(
      fakeApi({
        'GET /v1/admin/pictures': () => ({ items: [], max: 200 }),
        'POST /v1/admin/pictures': () => [201, { picture: picture(7), added: true }],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Choose a picture' }));
    expect(await screen.findByText('No pictures yet')).toBeTruthy();
    choose([new File(['x'], 'new.png', { type: 'image/png' })]);
    await waitFor(() => expect(screen.getByRole('status', { hidden: true }).textContent).toBe(picture(7).path));
  });
});
