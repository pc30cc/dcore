import { randomBytes, createHash } from 'node:crypto';

import type { MediaHomeCheckResult, MediaHomeProblem } from '@app/shared';
import { type CdnUrlSigner, MediaHomes, OutboundGuard, ProviderError, RoutedStorage, owedIn, parseStoragePrivateAllow, type Fetch, type KeyBuilder, type MediaHome, type MediaPlace, type MediaStore, type RoutedStorageOptions } from '@app/shared/server';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';

/** The stores of pictures, voices and videos in an API process. */
export function apiMediaHomes(app: FastifyInstance, input: { media: MediaStore; redis: Redis; keys: KeyBuilder; pool: { privateAllow: readonly string[]; allowInsecure: boolean }; fetch?: typeof fetch | undefined }): MediaHomes {
  const { media, redis, keys, pool } = input;
  const source = media.urls?.scheme === 'hmac' ? media.urls : null;
  let allow: string[] = [];
  try {
    allow = parseStoragePrivateAllow(pool.privateAllow.join(' '));
  } catch {
    // The pool's own start says which address is never allowed.
  }
  const guard = new OutboundGuard({ allow, allowInsecure: pool.allowInsecure });
  const guarded = input.fetch ? null : guard.fetch();
  if (guarded) {
    void guard.refreshBlocked().catch((error: unknown) => app.log.warn({ err: error }, 'media stores: the blocked addresses were not read'));
    app.addHook('onClose', () => guarded.close());
  }
  return new MediaHomes({
    routed: new RoutedStorage({
      server: media.storage as RoutedStorageOptions['server'],
      buckets: { media: media.mediaBucket, private: media.privateBucket },
      owed: owedIn(redis, keys),
      signer: source,
    }),
    source,
    sealer: () => (app.hasDecorator('providers') ? app.providers.sealer : null),
    fetch: guarded ?? (input.fetch as Fetch),
    refresh: guarded ? () => guard.refreshBlocked() : undefined,
    allowInsecure: pool.allowInsecure,
    log: app.log.child({ component: 'media-stores' }),
  });
}

class Refused extends Error {
  constructor(readonly problem: MediaHomeProblem) {
    super(problem);
  }
}

function problemOf(error: unknown): MediaHomeProblem {
  if (!(error instanceof ProviderError)) return 'refused';
  if (error.status === 401 || error.status === 403) return 'keys';
  if (error.status === 404 || error.code === 'NoSuchBucket') return 'missing';
  return error.status === 0 ? 'unreachable' : 'refused';
}

const TEST_BYTES = 2_048;
const FETCH_MS = 10_000;

/**
 * Tries a store with files of its own, one in each place: written, read back
 * whole, asked for without any key (which must be refused), deleted, and
 * gone. With a pull zone: its signed link hands the file out, its bare
 * address does not. The files are deleted whatever happens.
 */
export async function checkMediaHome(home: MediaHome, options: { direct: CdnUrlSigner | null; openUrl: (bucket: string, key: string) => string | null; fetch: Fetch; log: FastifyBaseLogger }): Promise<MediaHomeCheckResult> {
  const { log } = options;
  const key = `cdn-test/${randomBytes(16).toString('hex')}.webp`;
  const started = performance.now();
  let ms: number | null = null;
  const statusOf = async (url: string): Promise<{ status: number; digest: string | null }> => {
    const response = await options.fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(FETCH_MS) });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status, digest: null };
    }
    return { status: 200, digest: digestOf(new Uint8Array(await response.arrayBuffer())) };
  };
  try {
    for (const place of ['media', 'private'] as const satisfies readonly MediaPlace[]) {
      const bucket = home.buckets[place];
      const body = randomBytes(TEST_BYTES);
      try {
        await home.store.putObject(bucket, key, body, { contentType: 'image/webp' });
        const got = await home.store.getObject(bucket, key, { maxBytes: TEST_BYTES * 2 });
        if (!got || digestOf(got) !== digestOf(body)) throw new Refused('changed');
        if ((await home.store.headObject(bucket, key))?.size !== TEST_BYTES) throw new Refused('changed');
        ms ??= Math.round(performance.now() - started);
        const open = options.openUrl(bucket, key);
        if (open && (await statusOf(open)).status === 200) throw new Refused('open');
        if (place === 'media' && options.direct) {
          const link = options.direct.url(key);
          const signed = await statusOf(link).catch(() => null);
          if (signed?.digest !== digestOf(body)) throw new Refused('link');
          if ((await statusOf(link.slice(0, link.indexOf('?')))).status === 200) throw new Refused('open');
        }
        await home.store.deleteObject(bucket, key);
        if (await home.store.getObject(bucket, key, { maxBytes: TEST_BYTES * 2 })) throw new Refused('changed');
      } catch (error) {
        await home.store.deleteObject(bucket, key).catch((failure: unknown) => log.warn({ err: failure, vendor: home.vendor }, 'media store test: the test file was not deleted'));
        throw error;
      }
    }
    return { problem: null, ms };
  } catch (error) {
    const problem = error instanceof Refused ? error.problem : problemOf(error);
    log.info({ err: error instanceof Refused ? undefined : error, vendor: home.vendor, problem }, 'media store test: not passed');
    return { problem, ms };
  }
}

function digestOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
