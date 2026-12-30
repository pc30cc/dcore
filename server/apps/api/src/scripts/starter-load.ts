/**
 * Gives a new service its starter lists: what a profile asks (fields and
 * questions) and the banned terms, as the panel's two buttons do:
 *
 *   pnpm --filter @app/api starter:load
 *   node dist/scripts/starter-load.js   (in the API image)
 *
 * Only what is missing is added, each list in its own transaction with an
 * audit row (by the system, not by an admin); run again, it adds nothing.
 * Reads DATABASE_URL (and DATABASE_TARGET). With REDIS_URL (and
 * REDIS_KEY_PREFIX) set the running API processes load the configuration
 * again at once; without it, restart them.
 *
 * Exit codes: 0 done, 64 usage, 1 error.
 */
import { createPool, insertAuditRows, withTransaction, type PoolClient } from '@app/db';
import { createKeys } from '@app/shared/server';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { AuditTrail } from '../admin/audit.js';
import { addStarterCatalogue, addStarterTerms } from '../admin/starter.js';
import { publishConfigChange } from '../services/cfg.js';

function fail(message: string, code: number): never {
  process.stderr.write(`starter-load: ${message}\n`);
  process.exit(code);
}

const env = z
  .object({
    DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),
    DATABASE_TARGET: z.enum(['postgres', 'pgbouncer']).default('postgres'),
    REDIS_URL: z.string().regex(/^rediss?:\/\//).optional(),
    REDIS_KEY_PREFIX: z.string().default('app:'),
  })
  .safeParse(process.env);
if (!env.success) fail(`environment: ${env.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`, 64);
if (process.argv.length > 2) fail('usage: starter-load (it takes no arguments)', 64);

const pool = createPool({ connectionString: env.data.DATABASE_URL, target: env.data.DATABASE_TARGET, applicationName: 'starter-load', max: 1 });

/** One list with its audit row, or neither. */
const bySystem = <T>(body: (tx: PoolClient, trail: AuditTrail) => Promise<T>): Promise<T> =>
  withTransaction(pool, async (tx) => {
    const trail = new AuditTrail({ adminId: null, sessionId: null, ip: null }, () => null);
    const result = await body(tx, trail);
    if (trail.rows.length > 0) await insertAuditRows(tx, trail.rows);
    return result;
  });

try {
  const catalogue = await bySystem((tx, trail) => addStarterCatalogue(tx, trail, null));
  const terms = await bySystem((tx, trail) => addStarterTerms(tx, trail, null));
  process.stdout.write(
    [
      `Fields: ${catalogue.fields.length} added, ${catalogue.skipped.fields.length} left out${catalogue.skipped.fields.length > 0 ? ` (${catalogue.skipped.fields.join(', ')})` : ''}`,
      `Questions: ${catalogue.prompts.length} added, ${catalogue.skipped.prompts} left out`,
      `Banned terms: ${terms.terms.length} added, ${terms.skipped} there already`,
      '',
    ].join('\n'),
  );
  if (catalogue.fields.length + catalogue.prompts.length + terms.terms.length > 0) {
    if (env.data.REDIS_URL) {
      const redis = new Redis(env.data.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2_000 });
      try {
        await redis.connect();
        await publishConfigChange(redis, createKeys(env.data.REDIS_KEY_PREFIX));
      } finally {
        redis.disconnect();
      }
    } else {
      process.stdout.write('Restart the API: without REDIS_URL the running processes were not told.\n');
    }
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error), 1);
} finally {
  await pool.end();
}
