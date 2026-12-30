import { alertReads, createAlertReadPool } from '@app/db';
import { closedBrakes } from '@app/shared';
import { AlertChecker, alertDbReadsOf, queuePrefix, type Fetch } from '@app/shared/server';
import fp from 'fastify-plugin';

/**
 * Operational alerts in an API process: the checker runs once a minute
 * from the moment the app is ready (no channel set up: never), takes the
 * shared lease or leaves the checks to the process that holds it, and says
 * `kv_down` itself when kv-core does not answer or refuses writes (see the
 * shared module).
 * Its one statement a minute runs on a pool of its own (one connection, the
 * main pool's URL and settings), so requests holding every connection of the
 * main pool never make the read time out into a `db_down`; it is no
 * request's statement and is counted in no budget.
 */

declare module 'fastify' {
  interface FastifyInstance {
    alerts: AlertChecker;
  }
}

export interface AlertsPluginOptions {
  fetch?: Fetch | undefined;
  now?: (() => number) | undefined;
  /** How often to check (default 60 s); 0: only by hand (tests). */
  everyMs?: number | undefined;
  sendTimeoutMs?: number | undefined;
}

export const alertsPlugin = fp<AlertsPluginOptions>(
  async (app, options) => {
    const db = app.config.database;
    const pool = createAlertReadPool({
      connectionString: db.url,
      applicationName: `${db.applicationName}-alerts`,
      target: db.target,
      statementTimeoutMs: db.statementTimeoutMs,
      idleInTransactionTimeoutMs: db.idleInTransactionTimeoutMs,
      connectTimeoutMs: db.connectTimeoutMs,
      onError: (error) => app.log.warn({ errorKind: error.name }, 'alerts: idle database connection failed'),
    });
    const checker = new AlertChecker({
      redis: app.redis,
      keys: app.keys,
      settings: app.config.alerts,
      queuePrefix: queuePrefix(app.config.redis.keyPrefix),
      role: 'api',
      readDb: async (nowMs) => alertDbReadsOf(await alertReads(pool, nowMs)),
      brakes: () => {
        const cfg = app.cfg.peek();
        return cfg && closedBrakes(cfg.controls, cfg.ends);
      },
      log: app.log.child({ component: 'alerts' }),
      fetch: options.fetch,
      now: options.now,
      everyMs: options.everyMs,
      sendTimeoutMs: options.sendTimeoutMs,
    });
    app.decorate('alerts', checker);
    app.addHook('onReady', async () => checker.start());
    // Before the app's own close hook quits Valkey (onClose hooks run in reverse order of registration).
    app.addHook('onClose', async () => {
      await checker.stop();
      await pool.end().catch(() => undefined);
    });
  },
  { name: 'alerts', fastify: '5.x' },
);
