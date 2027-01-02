import { alertReads, createAlertReadPool } from '@app/db';
import { AlertChecker, alertDbReadsOf, queueNames, queueRetention, writeBehindStreams, type AlertCheckerOptions, type QueueName, type QueueRetention } from '@app/shared/server';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { WorkerConfig } from './config.js';
import { deckSettingsOf } from './deck/settings.js';
import { defaultQueues, type JobContext, type QueueDefinition } from './queues/index.js';
import { createWorkerRedis } from './redis.js';
import { ConfigAnnouncer, type ConfigAnnouncerOptions } from './ops/configAnnouncer.js';
import { EndTidier } from './ops/ends.js';
import { attachRunRecorder } from './ops/runs.js';
import { WorkerProviders, type WorkerProvidersOptions } from './providers.js';
import { createWorkerServices, type WorkerServices } from './services.js';
import { closeSocialQueues } from './social/jobs.js';
import { closeStatsQueues } from './stats/queueCounts.js';
import { startBatchConsumer, type BatchConsumerOptions, type BatchResult } from './streams/batch.js';
import { startStreamConsumer, type StreamConsumerOptions, type StreamDelivery } from './streams/consumer.js';
import { defaultConsumers } from './streams/index.js';
import { removeLeftTempDirs } from './video/tools.js';

/** A Redis Streams consumer this process runs, one entry at a time (new matches, chat fan-out). */
export interface StreamConsumerDefinition
  extends Omit<StreamConsumerOptions, 'redis' | 'consumer' | 'handler' | 'log' | 'probe'> {
  kind?: 'entry' | undefined;
  handler(entry: StreamDelivery, context: JobContext): Promise<void>;
  /** Resolves once the database answers again, after a failure classified `unavailable`. */
  probe?: ((context: JobContext) => Promise<unknown>) | undefined;
}

/** A write-behind stream consumer in batch mode (one statement per batch). */
export interface BatchConsumerDefinition extends Omit<BatchConsumerOptions, 'redis' | 'consumer' | 'handler' | 'log' | 'probe' | 'outside'> {
  kind: 'batch';
  handler(entries: readonly StreamDelivery[], context: JobContext): Promise<BatchResult | void>;
  /** The entries that can never be written among those a `waiting` failure keeps pending (the consumer's `outside`). */
  outside?: ((entries: readonly StreamDelivery[], context: JobContext) => Promise<readonly string[]>) | undefined;
  /** Resolves once the database answers again, after a failure classified `unavailable`. */
  probe?: ((context: JobContext) => Promise<unknown>) | undefined;
}

export type ConsumerDefinition = StreamConsumerDefinition | BatchConsumerDefinition;

export interface WorkerRuntimeOptions {
  logger: Logger;
  queues?: readonly QueueDefinition[] | undefined;
  /** Defaults to the write-behind consumers (`defaultConsumers`); `[]` runs none. */
  consumers?: readonly ConsumerDefinition[] | undefined;
  /** Clients owned by the caller (tests); otherwise made from the configuration and closed on stop. */
  services?: WorkerServices | undefined;
  /** The panel's provider credentials: always with the process's own services; with a caller's, only when given (tests). */
  providers?: Omit<WorkerProvidersOptions, 'config' | 'services' | 'redis' | 'keys' | 'log'> | undefined;
  /** The shared channel's config announcements: with Centrifugo, always with the process's own services; with a caller's, only when given (tests). */
  announcer?: Partial<Omit<ConfigAnnouncerOptions, 'redis' | 'keys' | 'realtime' | 'log'>> | undefined;
  /** The alert checker's fetch, clock and interval (tests); the checker runs only with a channel set up (ALERT_*). */
  alerts?: Pick<AlertCheckerOptions, 'fetch' | 'now' | 'everyMs' | 'sendTimeoutMs'> | undefined;
}

/** A known queue keeps finished jobs as the shared table says; another (a test's) as the default queues do. */
export function retentionOf(name: string): QueueRetention {
  return queueRetention((queueNames as readonly string[]).includes(name) ? (name as QueueName) : 'system');
}

export interface WorkerRuntime {
  /** The BullMQ workers, one per queue (their options are what tests inspect). */
  readonly workers: readonly Worker[];
  /** The alert checker (idle without a channel). */
  readonly alerts: AlertChecker;
  /** Stops taking work, waits for what is running, closes connections. */
  stop(): Promise<void>;
}

export async function startWorker(config: WorkerConfig, options: WorkerRuntimeOptions): Promise<WorkerRuntime> {
  const { logger } = options;
  const definitions = options.queues ?? defaultQueues(config);
  const consumerDefinitions = options.consumers ?? defaultConsumers(config);

  // One shared connection for processors and producers; BullMQ adds a
  // blocking connection per worker by duplicating it.
  const shared = createWorkerRedis(config.redis.url, `worker:${config.workerId}`);
  shared.on('error', (error: Error) => logger.warn({ err: error }, 'redis connection error'));
  const owned = options.services ? undefined : createWorkerServices(config, shared, logger);
  const services = options.services ?? owned!.services;
  const context: JobContext = { config, redis: shared, log: logger, services };
  // app: the panel's provider credentials (FCM, stores), read once before any queue worker takes a job.
  const providers =
    !options.services || options.providers
      ? new WorkerProviders({
          config,
          services,
          redis: shared,
          keys: services.keys,
          log: logger.child({ component: 'providers' }),
          // system: the process's own state in its report (the jobs page's worker list).
          process: {
            startedAtMs: Date.now(),
            queues: definitions.map((d) => d.name),
            streams: writeBehindStreams.filter((name) => consumerDefinitions.some((c) => c.stream === services.keys.stream(name))),
            maint: config.maint.enabled,
          },
          // app: the storage pool reads its members on every config move and reports the rev its view holds.
          // The media stores follow the same moves.
          onConfigMove:
            services.storage || services.mediaHomes
              ? async () => {
                  const stores = (await services.mediaHomes?.reload()) ?? true;
                  const pool = await services.storage?.reload();
                  return stores && pool !== false;
                }
              : undefined,
          storageReport: services.storage ? () => services.storage!.report() : undefined,
          ...options.providers,
        })
      : null;
  await providers?.start();
  // Before any queue worker writes a picture, a voice or a video.
  await services.mediaHomes?.start();
  services.mediaBackup?.start();
  // app: a clip that a killed process was working on; its job runs again and reads the upload anew.
  await removeLeftTempDirs().catch((error: unknown) => logger.warn({ err: error }, 'the temporary directories of a killed process were not removed'));
  // app: the storage pool before any queue worker takes a job: its view, the deployment store's mark, places and
  // verdicts (D5), the outbound guard's blocked set. Bounded; what does not finish is tried again by the tick.
  if (services.storage) {
    await services.storage.guard.refreshBlocked().catch((error: unknown) => logger.warn({ err: error }, 'storage: the blocked addresses were not read'));
    const primary = await services.storage.startPrimary();
    services.storage.notePrimaryStart(primary);
    if (primary !== 'ready') await services.storage.refresh();
    logger.info({ primary }, 'storage: pool loaded');
  }

  const workers: Worker[] = [];
  const schedulerQueues: Queue[] = [];
  const consumers: { stop(): Promise<void> }[] = [];
  const consumerConnections: Redis[] = [];

  for (const definition of definitions) {
    const retention = retentionOf(definition.name);
    const worker = new Worker(
      definition.name,
      async (job, token) => definition.process(job, { ...context, token, log: logger.child({ queue: definition.name, jobId: job.id, job: job.name }) }),
      {
        connection: shared,
        prefix: config.queuePrefix,
        concurrency: definition.concurrency ?? config.concurrency,
        name: config.workerId,
        // Finished jobs are evidence for a short while, then they make room (noeviction Valkey).
        removeOnComplete: retention.removeOnComplete,
        removeOnFail: retention.removeOnFail,
      },
    );
    worker.on('failed', (job, error) =>
      logger.error({ err: error, queue: definition.name, jobId: job?.id, job: job?.name, attempts: job?.attemptsMade }, 'job failed'),
    );
    worker.on('error', (error) => logger.error({ err: error, queue: definition.name }, 'queue worker error'));
    workers.push(worker);

    if (definition.schedules && definition.schedules.length > 0) {
      const queue = new Queue(definition.name, { connection: shared, prefix: config.queuePrefix });
      for (const schedule of definition.schedules) {
        await queue.upsertJobScheduler(schedule.id, schedule.repeat, {
          name: schedule.name,
          data: schedule.data ?? {},
          opts: { removeOnComplete: retention.removeOnComplete, removeOnFail: retention.removeOnFail, ...schedule.opts },
        });
      }
      schedulerQueues.push(queue);
    }
  }

  for (const definition of consumerDefinitions) {
    // The blocking read needs a connection of its own.
    const connection = shared.duplicate({ connectionName: `stream:${definition.stream}:${config.workerId}` });
    consumerConnections.push(connection);
    const log = logger.child({ stream: definition.stream, group: definition.group });
    const probeOf = definition.probe;
    const probe = probeOf ? () => probeOf({ ...context, log }) : undefined;
    if (definition.kind === 'batch') {
      consumers.push(
        startBatchConsumer({
          ...definition,
          redis: connection,
          consumer: config.workerId,
          log,
          handler: (entries) => definition.handler(entries, { ...context, log }),
          outside: definition.outside ? (entries) => definition.outside!(entries, { ...context, log }) : undefined,
          probe,
        }),
      );
    } else {
      consumers.push(
        startStreamConsumer({
          ...definition,
          redis: connection,
          consumer: config.workerId,
          log,
          handler: (entry) => definition.handler(entry, { ...context, log }),
          probe,
        }),
      );
    }
  }

  // dashboard
  // The test-account set before the first message batch (the message counter leaves them out).
  void services.testAccounts?.ids();

  // content

  // revenue

  // growth

  // app

  // support

  // system
  // The outcome of each scheduled or hand-started job, for the jobs page.
  for (const worker of workers) attachRunRecorder(worker, { redis: shared, keys: services.keys, log: logger.child({ component: 'run-recorder' }) });
  // Config moves announced on the shared realtime channel: every process looks, the floor in Valkey lets one publish.
  const realtime = services.realtime;
  const announcer =
    realtime && (!options.services || options.announcer)
      ? new ConfigAnnouncer({
          redis: shared,
          keys: services.keys,
          realtime,
          nextId: () => services.ids.nextId(),
          log: logger.child({ component: 'config-broadcast' }),
          ...options.announcer,
        })
      : null;
  announcer?.start();
  // The run-time settings as this process judges them: what is closed, and what went back by itself since.
  const settings = deckSettingsOf(services, shared, logger);
  const ends = owned
    ? new EndTidier({ pg: services.pg, redis: shared, keys: services.keys, settings, nextId: () => services.ids.nextId(), log: logger.child({ component: 'ends' }) })
    : null;
  ends?.start();
  // Alerts: once a minute here and in every API process; the lease holder checks, any process says kv_down. Its
  // database read has a pool of its own (one connection), so busy jobs never make it time out into a db_down.
  const alertPool = createAlertReadPool({
    connectionString: config.database.url,
    applicationName: `${config.database.applicationName}-alerts`,
    target: config.database.target,
    statementTimeoutMs: config.database.statementTimeoutMs,
    idleInTransactionTimeoutMs: config.database.idleInTransactionTimeoutMs,
    connectTimeoutMs: config.database.connectTimeoutMs,
    onError: (error) => logger.warn({ errorKind: error.name }, 'alerts: idle database connection failed'),
  });
  const alerts = new AlertChecker({
    redis: shared,
    keys: services.keys,
    settings: config.alerts,
    queuePrefix: config.queuePrefix,
    role: 'worker',
    readDb: async (nowMs) => alertDbReadsOf(await alertReads(alertPool, nowMs)),
    brakes: async () => (await settings.get()).closed,
    log: logger.child({ component: 'alerts' }),
    ...options.alerts,
  });
  alerts.start();

  logger.info(
    { queues: definitions.map((q) => q.name), streams: consumerDefinitions.map((c) => c.stream) },
    'worker started',
  );

  let stopping: Promise<void> | undefined;
  return {
    workers,
    alerts,
    stop() {
      stopping ??= (async () => {
        // app: storage runs end at their next provider call and give back their permits and leases.
        services.storage?.stopping();
        // Workers finish their active jobs before close() resolves.
        await Promise.allSettled([...workers.map((w) => w.close()), ...consumers.map((c) => c.stop())]);
        await Promise.allSettled(schedulerQueues.map((q) => q.close()));

        // dashboard
        await closeStatsQueues(shared);

        // content

        // revenue

        // growth

        // app
        await providers?.stop();
        await services.storage?.close();

        // support

        // system
        await announcer?.stop();
        await ends?.stop();
        await alerts.stop();
        await alertPool.end().catch(() => undefined);

        await closeSocialQueues(shared);
        if (owned) await owned.close().catch((error: unknown) => logger.error({ err: error }, 'closing services failed'));
        await Promise.allSettled([...consumerConnections, shared].map((c) => c.quit()));
        logger.info('worker stopped');
      })();
      return stopping;
    },
  };
}
