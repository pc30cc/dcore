import { alertReads, statementCounter } from '@app/db';
import { AlertChecker, queuePrefix, type Fetch } from '@app/shared/server';
import fp from 'fastify-plugin';

/**
 * Operational alerts in an API process: the checker runs once a minute
 * from the moment the app is ready (no channel set up: never), takes the
 * shared lease or leaves the checks to the process that holds it, and says
 * `kv_down` itself when kv-core does not answer or refuses writes (see the
 * shared module).
 * Its one statement a minute is no request's: it is counted in no budget.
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
    const checker = new AlertChecker({
      redis: app.redis,
      keys: app.keys,
      settings: app.config.alerts,
      queuePrefix: queuePrefix(app.config.redis.keyPrefix),
      role: 'api',
      readDb: async (nowMs) => {
        const reads = await statementCounter.detached(() => alertReads(app.pg, nowMs));
        return {
          backup: { newest: reads.newestBackup && { outcome: reads.newestBackup.outcome, finishedAtMs: reads.newestBackup.finishedMs }, lastDoneMs: reads.lastDoneMs },
          drill: reads.newestDrill && { outcome: reads.newestDrill.outcome, finishedAtMs: reads.newestDrill.finishedMs },
          partitions: reads.ahead,
        };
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
    app.addHook('onClose', async () => checker.stop());
  },
  { name: 'alerts', fastify: '5.x' },
);
