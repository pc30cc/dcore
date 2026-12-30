import { configValuesDelete, configValuesForUpdate, controlRowsPut, controlsLock, insertAuditRows, withTransaction, type AuditRow, type Pool } from '@app/db';
import { auditTarget, controlEndKey, controlIds, controlKey, controlOf, stateIn, tidyRows, type ControlId } from '@app/shared';
import { ConfigPublisher, type KeyBuilder } from '@app/shared/server';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { DeckSettingsSource } from '../deck/settings.js';

/**
 * Tidies the rows of the switches that went back by themselves: a brake that
 * was closed for three hours, a switch that was published until midnight.
 *
 * Nothing waits for it. Every process judges the rows as it reads them
 * (`controlEnds.ts`), so what was closed is open at its minute whether this
 * runs, comes late, or never does. It makes the rows say so as well, and
 * leaves the history's row of it, which names no admin.
 *
 * Every worker process looks every {@link ENDS_LOOK_MS}, in the settings it
 * holds. Only when one is over does it open a transaction, under the lock
 * every publish of controls takes, and judge the rows again there: two
 * processes, or an admin who closed it once more in the same second, are one
 * after the other. Looks never overlap and never throw.
 */

export const ENDS_LOOK_MS = 30_000;

/** The rows an end may lie in: the switches' and those of their ends. */
const switches = controlIds.filter((id) => controlOf(id).kind === 'switch');
const KEYS = [...new Set(switches.flatMap((id) => [controlKey(id), controlEndKey(id)]))];

export interface EndTidierOptions {
  pg: Pool;
  redis: Redis;
  keys: KeyBuilder;
  settings: Pick<DeckSettingsSource, 'get'>;
  /** A new id (the process's id generator). */
  nextId: () => string;
  log: Logger;
  everyMs?: number | undefined;
  now?: (() => number) | undefined;
}

export class EndTidier {
  private readonly publisher: ConfigPublisher;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<readonly ControlId[]> | null = null;

  constructor(private readonly options: EndTidierOptions) {
    this.publisher = new ConfigPublisher(options);
    this.now = options.now ?? Date.now;
  }

  start(): void {
    this.publisher.start();
    this.timer = setInterval(() => void this.look(), this.options.everyMs ?? ENDS_LOOK_MS);
    this.timer.unref();
  }

  /** Stops the timer and waits for a look under way. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.publisher.stop();
    await this.running;
  }

  /** One look; the switches it tidied. */
  look(): Promise<readonly ControlId[]> {
    this.running ??= this.tidy()
      .catch((error: unknown) => {
        this.options.log.warn({ err: error }, 'ends: what is over was not tidied; tried again at the next look');
        return [];
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async tidy(): Promise<readonly ControlId[]> {
    const { pg, settings, nextId, log } = this.options;
    if ((await settings.get()).over.length === 0) return [];
    const over = await withTransaction(pg, async (tx) => {
      await controlsLock(tx);
      const stored = Object.fromEntries(await configValuesForUpdate(tx, KEYS));
      const { over, save, remove } = tidyRows(stored, this.now());
      if (over.length === 0) return over;
      if (save.length > 0) await controlRowsPut(tx, save, null);
      if (remove.length > 0) await configValuesDelete(tx, remove);
      const after = new Map(save.map(({ key, value }) => [key, value]));
      // One change of the history, as every publish is: its id first, then its rows'.
      const batch = nextId();
      const rows = [...new Set(over.map(controlKey))].map((key): AuditRow => {
        const ends = over.filter((id) => controlKey(id) === key).map((id) => [id, { before: stateIn(stored, id).until }]);
        return {
          id: nextId(),
          adminId: null,
          sessionId: null,
          ip: null,
          targetType: auditTarget.code('config'),
          targetId: null,
          action: 'config.update',
          detail: { key, before: stored[key] ?? null, after: after.get(key) ?? null, batch, ends: Object.fromEntries(ends) },
        };
      });
      await insertAuditRows(tx, rows);
      return over;
    });
    if (over.length > 0) {
      log.info({ controls: over }, 'ends: over, and tidied');
      await this.publisher.announce();
    }
    return over;
  }
}
