import { fileDetectorReport, sharedDeviceAccounts, type SharedDeviceGroup } from '@app/db';
import { moderationReason, reportContext, reportReason, sharedDeviceDetails, type ReportReason, type SpamDetector } from '@app/shared';
import {
  DETECTOR_PRIORITY,
  SHARED_DEVICE_PRIORITY,
  claimDetectorFiring,
  copiedSample,
  likeBurstCrossed,
  releaseDetectorFiring,
  type HourOfSwipes,
  type SwipeCounts,
} from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { auditedTransaction, type AdminActor } from '../admin/audit.js';
import { adminModeration } from '../admin/effects.js';
import { recordPenalty } from '../admin/penalties.js';
import { englishReason } from '../admin/reasons.js';
import { nextId, type AfterSignUp } from '../auth/sessions.js';

/**
 * The automatic spam detectors' filing. The swipe, send and request paths
 * count in Valkey with what they already send there; only when a count
 * crosses its threshold do they call in here: the firing check (one script:
 * nothing during the quiet period after a no-violation close, at most once a
 * day), then the report (one statement, which files nothing while an open
 * report of the same detector exists or for a test account). A sign-up
 * reads once whether enough other accounts made lately used its device key,
 * and whether one of them already has an open shared-device report (the
 * shared-device check), then fires the same way unless one has. With
 * `spam.autoShadowban` a like burst also shadowbans the person, as the
 * system, in the report's transaction (its audit row signed by no admin),
 * until the report is decided (a close other than a shadowban lifts it).
 * Nobody is told; a failure here is logged and never reaches the person's
 * request.
 */

const SYSTEM: AdminActor = { adminId: null, sessionId: null, ip: null };

/** The shared-device read's client-side limit: past it the read has failed, and the sign-up goes on. */
export const SHARED_DEVICE_READ_TIMEOUT_MS = 500;

function budget(request: FastifyRequest, statements: number): void {
  if (request.pgTally?.budget !== undefined) request.pgTally.budget += statements;
}

interface Filing {
  detector: SpamDetector;
  userId: string;
  context: 'profile' | 'chat';
  reason: ReportReason;
  priority: number;
  details: string;
  evidence: Record<string, unknown>;
  shadowban: boolean;
  /**
   * The route's own budget already counts the report's insert (the sign-in
   * routes' fixed budget); otherwise the firing adds its statements to it.
   */
  budgeted?: true;
}

/** The sign-up's shared-device check, as `signIn` runs it once a new account committed. */
export function afterSignUp(app: FastifyInstance, request: FastifyRequest): AfterSignUp {
  return (userId, fingerprints) => new SpamDetectors(app, request).signedUp(userId, fingerprints);
}

export class SpamDetectors {
  constructor(
    private readonly app: FastifyInstance,
    private readonly request: FastifyRequest,
  ) {}

  /** After a swipe batch counted: a like burst when this batch took the hour over the line. */
  async swiped(userId: string, hour: HourOfSwipes, batch: SwipeCounts): Promise<void> {
    const cfg = this.app.cfg.get().app.spam;
    if (!likeBurstCrossed(hour, batch, cfg.likeBurst)) return;
    await this.fire({
      detector: 'like_burst',
      userId,
      context: 'profile',
      reason: 'spam',
      priority: DETECTOR_PRIORITY,
      details: `like_burst: ${hour.likes} likes of ${hour.swipes} swipes in one hour`,
      evidence: { detector: 'like_burst', window: '1h', counts: { swipes: hour.swipes, likes: hour.likes } },
      shadowban: cfg.autoShadowban,
    });
  }

  /** After a text was sent: copied messages when it has now gone to as many conversations as the threshold, or more. */
  async sent(userId: string, copies: number, text: string): Promise<void> {
    const threshold = this.app.cfg.get().app.spam.copied.conversations;
    if (copies < threshold) return;
    await this.fire({
      detector: 'copied_messages',
      userId,
      context: 'chat',
      reason: 'spam',
      priority: DETECTOR_PRIORITY,
      details: `copied_messages: the same text in ${copies} conversations in 24 hours`,
      evidence: { detector: 'copied_messages', window: '24h', counts: { conversations: copies }, sample: copiedSample(text) },
      shadowban: false,
    });
  }

  /**
   * After a text with a link or a contact went into a new conversation, as
   * a message request or as a like's comment: early links when it took the
   * person's count of such people (the other person of the conversation, the
   * request's or the like's target) to the threshold, or past it.
   */
  async earlyLinks(userId: string, conversations: number, text: string): Promise<void> {
    const threshold = this.app.cfg.get().app.spam.earlyLinks.conversations;
    if (conversations < threshold) return;
    await this.fire({
      detector: 'early_links',
      userId,
      context: 'chat',
      reason: 'scam',
      priority: DETECTOR_PRIORITY,
      details: `early_links: links or contacts in ${conversations} new conversations in 24 hours`,
      evidence: { detector: 'early_links', window: '24h', counts: { conversations }, sample: copiedSample(text) },
      shadowban: false,
    });
  }

  /**
   * After a sign-up committed (never a test account's): one read finds up to
   * as many other accounts made lately that used the same device key as the
   * threshold needs, and whether one of the key's accounts already has an
   * open shared-device report; a shared device when this account and those
   * reach the threshold, unless that report exists (a device's later
   * sign-ups add to it, they file nothing of their own). The count is a
   * lower bound, and the report names no other account. A failed or
   * timed-out read is logged and files nothing.
   */
  async signedUp(userId: string, fingerprints: readonly Buffer[]): Promise<void> {
    const { app, request } = this;
    const rule = app.cfg.get().app.spam.sharedDevice;
    let group: SharedDeviceGroup;
    try {
      group = await sharedDeviceAccounts(app.pg, { userId, fingerprints, days: rule.days, limit: rule.accounts - 1, timeoutMs: SHARED_DEVICE_READ_TIMEOUT_MS });
    } catch (error) {
      request.log.warn({ err: error }, 'spam: shared-device check failed');
      return;
    }
    const accounts = group.others + 1;
    if (accounts < rule.accounts || group.reported) return;
    await this.fire({
      detector: 'shared_device',
      userId,
      context: 'profile',
      reason: 'fake',
      priority: SHARED_DEVICE_PRIORITY,
      details: sharedDeviceDetails(accounts, rule.days),
      evidence: { detector: 'shared_device', window: `${rule.days}d`, counts: { accounts } },
      shadowban: false,
      budgeted: true,
    });
  }

  private async fire(filing: Filing): Promise<void> {
    const { app, request } = this;
    const log = request.log;
    try {
      if (!(await claimDetectorFiring(app.redis, app.keys, filing.detector, filing.userId))) return;
    } catch (error) {
      log.warn({ err: error, detector: filing.detector }, 'spam: firing check failed');
      return;
    }
    try {
      const reportId = nextId(app);
      const report = {
        reportId,
        targetId: filing.userId,
        detector: filing.detector,
        context: reportContext.code(filing.context),
        reason: reportReason.code(filing.reason),
        priority: filing.priority,
        details: filing.details,
        evidence: filing.evidence,
      };
      if (!filing.shadowban) {
        if (!filing.budgeted) budget(request, 1);
        const filed = await fileDetectorReport(app.pg, report);
        if (filed) log.info({ detector: filing.detector, reportId }, 'spam: report filed');
        return;
      }
      // The report, the shadowban and its audit row: one transaction.
      const actionId = nextId(app);
      budget(request, filing.budgeted ? 2 : 3);
      const written = await auditedTransaction(app, SYSTEM, async (tx, trail) => {
        const filed = await fileDetectorReport(tx, report);
        if (!filed) {
          trail.unchanged();
          return null;
        }
        const reasonText = englishReason(app.cfg.get(), 'moderation', moderationReason.code('spam'));
        return recordPenalty(tx, trail, { actionId, userId: filing.userId, kind: 'shadowban', reason: 'spam', reasonText, adminId: null, reportId });
      });
      if (!written) return;
      log.info({ detector: filing.detector, reportId, actionId }, 'spam: report filed, shadowbanned until it is decided');
      await adminModeration(app)
        .effects(written.outcome)
        .catch((error: unknown) => log.error({ err: error, actionId }, 'spam: shadowban committed, its effects failed'));
    } catch (error) {
      log.warn({ err: error, detector: filing.detector }, 'spam: report not filed');
      await releaseDetectorFiring(app.redis, app.keys, filing.detector, filing.userId).catch(() => undefined);
    }
  }
}
