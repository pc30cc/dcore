import { randomBytes } from 'node:crypto';
import { BROADCAST_CHANNEL, realtimeEnvelope } from '@app/shared';
import {
  CONFIG_BROADCAST_FLOOR_MS,
  CONFIG_BROADCAST_LOOK_MS,
  CONFIG_BROADCAST_SETTLE_MS,
  claimConfigBroadcast,
  configBroadcastVersions,
  confirmConfigBroadcast,
  releaseConfigBroadcast,
  type KeyBuilder,
  type RealtimePublisher,
} from '@app/shared/server';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

/**
 * Announces config moves on the shared realtime channel (`config` with the
 * current `cfg:v`). Every worker process runs it; the floor in Valkey
 * (`claimConfigBroadcast`) lets one of them publish a version, at most once
 * per floor per deployment.
 *
 * A move is seen two ways: a message on the config pub/sub channel (its own
 * subscriber connection), or the look every `lookMs` that finds `cfg:v`
 * above the last version announced (a message missed, a process that
 * claimed and died). The announcement is due `settleMs` after the first move
 * seen; moves meanwhile fold into it. When it is due the floor is claimed:
 * held means due again when it ends, nothing newer means done. A publish
 * that fails gives the floor back and is tried again at the next look or
 * move, with the same event id for the same version. Steps never overlap
 * and never throw. No statement.
 */

export interface ConfigAnnouncerOptions {
  /** kv-core (commands); the subscriber is a duplicate of it. */
  redis: Redis;
  keys: KeyBuilder;
  realtime: RealtimePublisher;
  /** A new event id (the process's id generator). */
  nextId: () => string;
  log: Logger;
  settleMs?: number | undefined;
  floorMs?: number | undefined;
  lookMs?: number | undefined;
  /** Listens to the config pub/sub channel (default true; without it only the look sees moves). */
  listen?: boolean | undefined;
  now?: (() => number) | undefined;
}

export class ConfigAnnouncer {
  private readonly options: ConfigAnnouncerOptions;
  private readonly settleMs: number;
  private readonly floorMs: number;
  private readonly lookMs: number;
  private readonly now: () => number;
  /** When the announcement is due (null: nothing to announce). */
  private dueAt: number | null = null;
  /** The event id of the version last tried, so a retried publish is delivered once. */
  private event: { version: number; id: string } | null = null;
  private running: Promise<void> | null = null;
  private look: NodeJS.Timeout | null = null;
  private wake: NodeJS.Timeout | null = null;
  private subscriber: Redis | null = null;
  private stopped = false;

  constructor(options: ConfigAnnouncerOptions) {
    this.options = options;
    this.settleMs = options.settleMs ?? CONFIG_BROADCAST_SETTLE_MS;
    this.floorMs = options.floorMs ?? CONFIG_BROADCAST_FLOOR_MS;
    this.lookMs = options.lookMs ?? CONFIG_BROADCAST_LOOK_MS;
    this.now = options.now ?? Date.now;
  }

  /** When the next announcement is due (null: none). */
  due(): number | null {
    return this.dueAt;
  }

  /** Starts the subscriber, the look every `lookMs`, and a first look. */
  start(): void {
    this.stopped = false;
    if (this.options.listen ?? true) this.listen();
    this.look = setInterval(() => void this.check(), this.lookMs);
    this.look.unref();
    void this.check();
  }

  /** Stops the timers, waits briefly for a step in flight and closes the subscriber. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.look) clearInterval(this.look);
    if (this.wake) clearTimeout(this.wake);
    this.look = null;
    this.wake = null;
    const subscriber = this.subscriber;
    this.subscriber = null;
    if (subscriber) {
      // quit() on a connection that never came up would wait for it (offline queue): drop it instead.
      if (subscriber.status === 'ready') {
        await Promise.race([subscriber.quit().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 1_000).unref())]);
      }
      subscriber.disconnect();
    }
    // A step waiting for Valkey (commands wait for a reconnect) must not hold the shutdown.
    if (this.running) await Promise.race([this.running, new Promise((resolve) => setTimeout(resolve, 2_000).unref())]);
  }

  /** A move seen: due `settleMs` from now unless one is due already; one whose publish failed is tried again now. */
  moved(): void {
    if (this.stopped) return;
    const now = this.now();
    if (this.dueAt === null) this.open(now);
    else if (now >= this.dueAt) void this.check();
  }

  /** One step: the look when nothing is due, the claim and publish once due. Never throws; steps never overlap. */
  check(): Promise<void> {
    this.running ??= this.step()
      .catch((error: unknown) => this.options.log.warn({ err: error }, 'config broadcast: step failed; tried again at the next look'))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private open(now: number): void {
    if (this.dueAt !== null) return;
    this.dueAt = now + this.settleMs;
    this.schedule(this.settleMs);
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.wake) clearTimeout(this.wake);
    this.wake = setTimeout(() => {
      this.wake = null;
      void this.check();
    }, Math.max(0, ms));
    this.wake.unref();
  }

  private async step(): Promise<void> {
    if (this.stopped) return;
    const { redis, keys } = this.options;
    if (this.dueAt === null) {
      const { version, announced } = await configBroadcastVersions(redis, keys);
      if (version > announced) this.open(this.now());
      return;
    }
    if (this.now() < this.dueAt) return;
    await this.announce();
  }

  private async announce(): Promise<void> {
    const { redis, keys, realtime, log } = this.options;
    const token = randomBytes(12).toString('base64url');
    const claim = await claimConfigBroadcast(redis, keys, token, this.floorMs);
    if (claim.state === 'current') {
      this.dueAt = null;
      return;
    }
    if (claim.state === 'floor') {
      this.dueAt = this.now() + claim.waitMs;
      this.schedule(claim.waitMs);
      return;
    }
    const version = claim.version;
    try {
      if (this.stopped) throw new Error('stopping');
      const id = this.event?.version === version ? this.event.id : this.options.nextId();
      this.event = { version, id };
      await realtime.publish(BROADCAST_CHANNEL, realtimeEnvelope('config', id, this.now(), { v: version }));
    } catch (error) {
      // Due at once: the next look or move tries again (the floor is given back first).
      this.dueAt = this.now();
      await releaseConfigBroadcast(redis, keys, token).catch((releaseError: unknown) =>
        log.warn({ err: releaseError }, 'config broadcast: the floor was not given back; it ends on its own'),
      );
      if (!this.stopped) log.warn({ err: error, version }, 'config broadcast: not published; tried again at the next look or move');
      return;
    }
    this.dueAt = null;
    log.info({ version }, 'config broadcast: published');
    // Not recorded: the floor keeps a repeat away until it ends, then the version goes out once more (harmless).
    await confirmConfigBroadcast(redis, keys, version).catch((error: unknown) => log.warn({ err: error, version }, 'config broadcast: the version announced was not recorded'));
  }

  private listen(): void {
    const { redis, keys, log } = this.options;
    // A connection of its own (subscriber mode), which waits for Valkey instead of failing fast.
    const subscriber = redis.duplicate({
      connectionName: `${redis.options.connectionName ?? 'worker'}:cfg-broadcast`,
      lazyConnect: true,
      enableOfflineQueue: true,
      maxRetriesPerRequest: null,
    });
    this.subscriber = subscriber;
    subscriber.on('error', (error: Error) => log.warn({ err: error }, 'config broadcast: subscriber connection error'));
    subscriber.on('message', () => this.moved());
    // After a reconnect ioredis restores the subscription; a move missed meanwhile is found by a look.
    subscriber.on('ready', () => void this.check());
    subscriber.subscribe(keys.configChannel()).catch((error: unknown) => {
      if (!this.stopped) log.warn({ err: error }, 'config broadcast: subscribe failed; the look still finds moves');
    });
  }
}
