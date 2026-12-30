import { adminPictureListSchema, adminPictureResultSchema, adminPictureUploadResultSchema, configSchema, PICTURE_LIMITS, SEASONS_DEFAULT, type AdminPicture } from '@app/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PictureShelf, preparePicture, PictureError } from '../src/services/pictures.js';
import { migratedDatabase, row, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The panel's pictures for the app: what an upload becomes, who may add one,
 * how phones read it, and that a picture a setting shows stays.
 */

const PICTURE_TARGET = 27;
const colour = (background: string, width = 1600, height = 1200) => sharp({ create: { width, height, channels: 3, background } });

describe('a picture of the library', () => {
  it('is upright, small enough for a phone and says nothing about where it was taken', async () => {
    // Taken sideways (EXIF orientation 6), with a camera's name and a position in it.
    const taken = await colour('#c03060', 3000, 2000)
      .withExif({ IFD0: { Make: 'Camera' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '35/1 41/1 0/1' } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const made = await preparePicture(taken);
    expect([made.width, made.height]).toEqual([1080, 1620]);
    const kept = await sharp(made.data).metadata();
    expect([kept.format, kept.width, kept.height, kept.exif, kept.orientation, kept.icc]).toEqual(['webp', 1080, 1620, undefined, undefined, undefined]);
    expect(made.hash).toMatch(/^[0-9a-f]{32}$/);
    // The same picture is the same name; another one is another.
    expect((await preparePicture(taken)).hash).toBe(made.hash);
    expect((await preparePicture(await colour('#3060c0').png().toBuffer())).hash).not.toBe(made.hash);
  });

  it('is never enlarged, and keeps what is see-through', async () => {
    const small = await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const made = await preparePicture(small);
    expect([made.width, made.height, (await sharp(made.data).metadata()).hasAlpha]).toEqual([200, 100, true]);
  });

  it('is a JPEG, a PNG or a WebP that can be opened', async () => {
    const refusal = (bytes: Buffer) =>
      preparePicture(bytes).then(
        () => 'taken',
        (error: unknown) => (error instanceof PictureError ? error.reason : error),
      );
    const png = await colour('#808080').png().toBuffer();
    expect(await refusal(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"/>'))).toBe('format');
    expect(await refusal(await colour('#808080', 300, 300).tiff().toBuffer())).toBe('format');
    expect(await refusal(png.subarray(0, png.length / 2))).toBe('unreadable');
    expect(await refusal(await colour('#808080', 400, 40).jpeg().toBuffer())).toBe('too_small');
  });
});

describe('the pictures a process holds', () => {
  it('are read once however many ask, and the one asked for longest ago goes first', async () => {
    const reads: string[] = [];
    const shelf = new PictureShelf(async (hash) => {
      reads.push(hash);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return hash === 'none' ? null : Buffer.alloc(40, hash);
    }, 100);
    await Promise.all([shelf.get('a'), shelf.get('a'), shelf.get('a')]);
    await shelf.get('b');
    await shelf.get('a');
    await shelf.get('c');
    expect(reads).toEqual(['a', 'b', 'c']);
    await shelf.get('a');
    await shelf.get('b');
    expect(reads).toEqual(['a', 'b', 'c', 'b']);
    // One that does not exist is asked for again: it may be added meanwhile.
    expect([await shelf.get('none'), await shelf.get('none')]).toEqual([null, null]);
    expect(reads.filter((hash) => hash === 'none')).toHaveLength(2);
    shelf.forget('b');
    await shelf.get('b');
    expect(reads.filter((hash) => hash === 'b')).toHaveLength(3);
  });
});

describe.skipIf(!hasInfrastructure)('admin: the picture library', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  let support: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    owner = await adminAs(h, 'superadmin');
    support = await adminAs(h, 'support');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const upload = (session: AdminSession, name: string, file: Buffer, type = 'image/png') =>
    h.app.inject({
      method: 'POST',
      url: `/v1/admin/pictures?name=${encodeURIComponent(name)}`,
      headers: { authorization: `Bearer ${session.accessToken}`, 'content-type': type },
      payload: file,
    });
  const add = async (name: string, background: string): Promise<AdminPicture> => {
    const res = await upload(owner, name, await colour(background).png().toBuffer());
    expect(res.statusCode, res.body).toBe(201);
    return adminPictureUploadResultSchema.parse(res.json()).picture;
  };
  const list = async () => adminPictureListSchema.parse((await admin(h, '/v1/admin/pictures', undefined, { token: owner.accessToken })).json()).items;
  const problemOf = (res: { json: () => unknown }) => {
    const body = res.json() as { code: string; reason?: string; errors?: { pointer: string; code: string }[] };
    return [body.code, body.reason ?? body.errors?.[0]?.code, body.errors?.[0]?.pointer];
  };

  it('takes a picture, serves it to everyone for good, and answers the same one with the row it has', async () => {
    const picture = await add('هفت‌سین', '#2fa36b');
    expect(picture).toMatchObject({ name: 'هفت‌سین', width: 1080, height: 810, usedBy: [] });
    const audit = await lastAudit(db, { action: 'picture.add', targetType: PICTURE_TARGET, targetId: picture.id });
    expect(audit?.detail).toMatchObject({ name: 'هفت‌سین', path: picture.path });

    const served = await h.app.inject({ method: 'GET', url: picture.path });
    expect([served.statusCode, served.headers['content-type'], served.headers['cache-control'], served.headers['cross-origin-resource-policy']]).toEqual([
      200,
      'image/webp',
      'public, max-age=31536000, immutable',
      'cross-origin',
    ]);
    expect(served.rawPayload.length).toBe(picture.bytes);
    const again = await h.app.inject({ method: 'GET', url: picture.path, headers: { 'if-none-match': String(served.headers.etag) } });
    expect([again.statusCode, again.rawPayload.length]).toEqual([304, 0]);

    const twice = await upload(owner, 'یک نام دیگر', await colour('#2fa36b').png().toBuffer());
    expect(twice.statusCode, twice.body).toBe(200);
    expect(adminPictureUploadResultSchema.parse(twice.json())).toEqual({ picture, added: false });
    expect(await list()).toEqual([picture]);
  });

  it('answers nothing for a name it does not have, and nothing in front keeps that', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/v1/pictures/00000000000000000000000000000000.webp' });
    expect([res.statusCode, res.headers['cache-control']]).toEqual([404, 'no-store']);
    expect((await h.app.inject({ method: 'GET', url: '/v1/pictures/..%2f..%2fme' })).statusCode).toBe(400);
  });

  it('is changed by the content writers only', async () => {
    const png = await colour('#101010').png().toBuffer();
    expect((await upload(support, 'x', png)).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'POST', url: '/v1/admin/pictures?name=x', headers: { 'content-type': 'image/png' }, payload: png })).statusCode).toBe(401);
  });

  it('says what is wrong with a file', async () => {
    expect(problemOf(await upload(owner, 'x', Buffer.from('not a picture')))).toEqual(['field_invalid', 'picture_format', '']);
    expect((await upload(owner, 'x', Buffer.from('<svg/>'), 'image/svg+xml')).statusCode).toBe(415);
    expect((await upload(owner, 'x', Buffer.alloc(PICTURE_LIMITS.uploadBytes + 1))).statusCode).toBe(413);
    expect((await upload(owner, ' ', await colour('#101010').png().toBuffer())).statusCode).toBe(400);
  });

  it('is renamed, and deleted only when no setting shows it', async () => {
    const picture = await add('آسمان', '#3377cc');
    const url = `/v1/admin/pictures/${picture.id}`;
    const renamed = await admin(h, url, { name: 'آسمان شب' }, { token: owner.accessToken, method: 'PATCH' });
    expect(adminPictureResultSchema.parse(renamed.json()).picture.name).toBe('آسمان شب');

    const seasons = { enabled: true, list: [{ ...SEASONS_DEFAULT.list[0]!, picture: picture.path }] };
    const put = async (value: unknown) => {
      const read = await admin(h, '/v1/admin/config?keys=app.seasons', undefined, { token: owner.accessToken });
      const baseVersion = (read.json() as { items: { version: string }[] }).items[0]!.version;
      return admin(h, '/v1/admin/config/app.seasons', { value, baseVersion }, { token: owner.accessToken, method: 'PUT' });
    };
    const shown = await put(seasons);
    expect(shown.statusCode, shown.body).toBe(200);
    expect((await list()).find((item) => item.id === picture.id)?.usedBy).toEqual(['app.seasons']);
    expect(problemOf(await admin(h, url, undefined, { token: owner.accessToken, method: 'DELETE' }))).toEqual(['conflict', 'picture_in_use', undefined]);

    expect((await put({ enabled: true, list: [] })).statusCode).toBe(200);
    expect((await admin(h, url, undefined, { token: owner.accessToken, method: 'DELETE' })).statusCode).toBe(204);
    expect((await admin(h, url, undefined, { token: owner.accessToken, method: 'DELETE' })).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: picture.path })).statusCode).toBe(404);
    // A setting cannot name it any more.
    expect(problemOf(await put(seasons))).toEqual(['field_invalid', 'picture_missing', '/value/list/0/picture']);
    expect(await row(db, `SELECT count(*)::int AS n FROM audit_log WHERE action = 'picture.delete' AND target_type = $1`, [PICTURE_TARGET])).toEqual({ n: 1 });
  });

  it('reaches the app with the season that shows it', async () => {
    const picture = await add('بهار', '#77cc33');
    const read = await admin(h, '/v1/admin/config?keys=app.seasons', undefined, { token: owner.accessToken });
    const baseVersion = (read.json() as { items: { version: string }[] }).items[0]!.version;
    const nowruz = SEASONS_DEFAULT.list.find((season) => season.id === 'nowruz')!;
    const saved = await admin(h, '/v1/admin/config/app.seasons', { value: { enabled: true, list: [{ ...nowruz, picture: picture.path }] }, baseVersion }, { token: owner.accessToken, method: 'PUT' });
    expect(saved.statusCode, saved.body).toBe(200);
    for (let i = 0; i < 300; i += 1) {
      const document = configSchema.parse((await h.app.inject({ method: 'GET', url: '/v1/config?store=bazaar&locale=fa', headers: { 'x-client': 'bazaar/1' } })).json());
      if (document.seasons?.[0]?.picture === picture.path) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('the season never carried its picture');
  });
});
