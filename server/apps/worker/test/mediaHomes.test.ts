import { FakeObjectStorage, createKeys, mediaHomeKeys, mediaHomeReady, newMediaHomeJob, owedIn, owedMember, readMediaHomeJob, type KeyBuilder, type MediaHome } from '@app/shared/server';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from '@app/db';
import { MediaHomeWorker } from '../src/media/homes.js';
import { connect, hasRedis, uniqueName } from './support.js';

/**
 * The media stores kept equal by the worker: owed copies and deletes, a store
 * filled and one emptied, over stores in memory.
 */

const body = new TextEncoder().encode('RIFF1234WEBP');
const WEBP = { contentType: 'image/webp' };

describe.skipIf(!hasRedis)('the media stores', () => {
  let redis: Redis;
  let keys: KeyBuilder;
  let own: FakeObjectStorage;
  let far: FakeObjectStorage;
  let worker: MediaHomeWorker;
  let bunny: MediaHome;
  beforeAll(() => void (redis = connect()));
  afterAll(async () => void (await redis?.quit()));
  beforeEach(() => {
    keys = createKeys(`${uniqueName("mh").toLowerCase()}:`);
    own = new FakeObjectStorage();
    far = new FakeObjectStorage();
    bunny = { vendor: 'bunny', store: far, buckets: { media: 'shown', private: 'chats' }, copy: true };
    worker = new MediaHomeWorker({
      media: { storage: own, privateBucket: 'uploads', mediaBucket: 'media', urls: null },
      // Nothing is stored: the plan is set by each test.
      pg: { query: async () => ({ rows: [] }) } as unknown as Pool,
      redis,
      keys,
      guard: { allowInsecure: false, refreshBlocked: async () => undefined },
      fetch,
      sealer: null,
      workerId: 'w1',
      log: pino({ level: 'silent' }),
    });
    (worker as unknown as { loaded: boolean }).loaded = true;
  });
  const job = async (vendor: 'bunny' | 'server') => readMediaHomeJob(await redis.get(mediaHomeKeys(keys).job(vendor)));
  const setJob = (vendor: 'bunny' | 'server', value: object) => redis.set(mediaHomeKeys(keys).job(vendor), JSON.stringify(value));
  const owed = (vendor: 'bunny' | 'server' | 'cdn') => redis.zrange(mediaHomeKeys(keys).owed(vendor), '0', '-1');
  const fill = async (count: number) => {
    for (let n = 0; n < count; n += 1) await own.putObject('media', `p/${String(n).padStart(5, '0')}/1/320.webp`, body, WEBP);
    await own.putObject('media', 'pv/1/2.mp4', body, WEBP);
    await own.putObject('media', 'vp/1/3', body, { contentType: 'audio/ogg' });
    await own.putObject('uploads', 'm/1/4', body, WEBP);
    await own.putObject('uploads', 'u/upload', body, WEBP);
  };

  it('fills a new copy with everything that moves, over pages, then it can be the main one', async () => {
    await fill(900);
    worker.routed.set({ main: worker.routed.own, others: [bunny] });
    await setJob('bunny', newMediaHomeJob('fill', 'server'));
    await worker.tick();
    expect(far.objects.size).toBe(903);
    expect(far.objects.get('chats/m/1/4')?.contentType).toBe('image/webp');
    expect(far.objects.has('chats/u/upload')).toBe(false);
    const done = await job('bunny');
    expect(done).toMatchObject({ seen: 903, moved: 903, error: null });
    expect(mediaHomeReady({ job: done, owed: 0 }, 'server')).toBe(true);
    expect(mediaHomeReady({ job: done, owed: 1 }, 'server')).toBe(false);
  });

  it('a file that cannot be copied is owed and the filling goes on; a store that is down stops it', async () => {
    await fill(3);
    worker.routed.set({ main: worker.routed.own, others: [bunny] });
    await setJob('bunny', newMediaHomeJob('fill', 'server'));
    const put = far.putObject.bind(far);
    far.putObject = (bucket, key, ...rest) => (key.startsWith('p/00001/') ? Promise.reject(new Error('no')) : put(bucket, key, ...rest));
    await worker.tick();
    expect((await job('bunny'))?.doneAt).not.toBeNull();
    expect(await owed('bunny')).toEqual(['c:media:p/00001/1/320.webp']);

    far.listObjects = () => Promise.reject(new Error('down'));
    await setJob('bunny', newMediaHomeJob('fill', 'server'));
    await worker.tick();
    expect(await job('bunny')).toMatchObject({ doneAt: null, error: 'failed', step: 0 });
  });

  it('pays what is due, in the order it stands now, and keeps what fails for later', async () => {
    worker.routed.set({ main: bunny, others: [worker.routed.own] });
    const book = owedIn(redis, keys);
    await own.putObject('uploads', 'm/1/2', body, WEBP);
    await book.add('bunny', { what: 'copy', place: 'private', key: 'm/1/2' }, -1);
    await book.add('bunny', { what: 'copy', place: 'private', key: 'm/1/9' }, 60_000);
    await far.putObject('shown', 'p/1/1/320.webp', body, WEBP);
    await book.add('bunny', { what: 'copy', place: 'media', key: 'p/1/1/320.webp' }, -1);
    await book.add('bunny', { what: 'delete', place: 'media', key: 'p/1/1/320.webp' }, -1);
    await worker.tick();
    expect([...far.objects.keys()]).toEqual(['chats/m/1/2']);
    expect(await owed('bunny')).toEqual([owedMember({ what: 'copy', place: 'private', key: 'm/1/9' })]);

    far.deleteObject = () => Promise.reject(new Error('down'));
    await book.add('bunny', { what: 'delete', place: 'private', key: 'm/1/2' }, -1);
    await worker.tick();
    expect(await owed('bunny')).toHaveLength(2);
  });

  it('an upload goes on to the main store and leaves ours when ours keeps nothing', async () => {
    worker.routed.set({ main: bunny, others: [{ ...worker.routed.own, copy: false }] });
    await own.putObject('uploads', 'm/1/2', body, WEBP);
    await owedIn(redis, keys).add('bunny', { what: 'copy', place: 'private', key: 'm/1/2' }, -1);
    await worker.tick();
    expect(own.objects.size).toBe(0);
    expect(far.objects.has('chats/m/1/2')).toBe(true);
  });

  it('empties our own store of what moved only, and first brings over what the main one misses', async () => {
    await fill(5);
    for (const [id, file] of own.objects) if (id.startsWith('media/p/')) far.objects.set(id.replace('media/', 'shown/'), file);
    worker.routed.set({ main: bunny, others: [{ ...worker.routed.own, copy: false }] });
    await setJob('server', newMediaHomeJob('empty', 'bunny'));
    await worker.tick();
    expect([...own.objects.keys()]).toEqual(['uploads/u/upload']);
    expect(far.objects.size).toBe(8);
    expect(await job('server')).toMatchObject({ kind: 'empty', seen: 8, moved: 8 });
  });

  it('one process at a time, and never by a job of other settings', async () => {
    await fill(1);
    worker.routed.set({ main: worker.routed.own, others: [bunny] });
    await setJob('bunny', newMediaHomeJob('fill', 'server'));
    await redis.set(mediaHomeKeys(keys).lease(), 'another', 'PX', 60_000);
    await worker.tick();
    expect(far.objects.size).toBe(0);
    await redis.del(mediaHomeKeys(keys).lease());
    await setJob('bunny', newMediaHomeJob('empty', 'server'));
    await worker.tick();
    expect((await job('bunny'))?.doneAt).toBeNull();
    expect(await redis.exists(mediaHomeKeys(keys).lease())).toBe(0);
  });
});
