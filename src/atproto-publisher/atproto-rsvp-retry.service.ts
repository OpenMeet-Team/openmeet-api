import { Injectable, Logger } from '@nestjs/common';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import { Counter } from 'prom-client';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { ElastiCacheService } from '../elasticache/elasticache.service';
import { EventAttendeesEntity } from '../event-attendee/infrastructure/persistence/relational/entities/event-attendee.entity';
import { UserAtprotoIdentityEntity } from '../user-atproto-identity/infrastructure/persistence/relational/entities/user-atproto-identity.entity';
import { EventStatus, EventVisibility } from '../core/constants/constant';
import {
  AtprotoPublisherService,
  PUBLISHABLE_ATTENDEE_STATUSES,
} from './atproto-publisher.service';
import { PublishResult } from './interfaces/publish-result.interface';
import { markAtprotoSynced } from './atproto-sync.utils';
import {
  PdsApiError,
  PdsSessionError,
  SessionUnavailableError,
} from '../pds/pds.errors';

/*
 * RSVP retry and backfill: publish RSVP records that never got out.
 *
 * Switches (read at call time, default off):
 *   ATPROTO_RSVP_RETRY=true        the 5-minute scheduler also retries RSVPs
 *   ATPROTO_PUBLISH_ALLOWLIST=did,did  when set, retry and backfill write only
 *                                  for attendees whose identity DID is listed
 * Tuning:
 *   ATPROTO_RSVP_RETRY_MAX_PER_RUN          publish attempts per run (default 20,
 *                                           i.e. 20 per 5 minutes)
 *   ATPROTO_RSVP_RETRY_BACKOFF_BASE_SECONDS first backoff after a failure
 *                                           (default 3600; doubles per failure,
 *                                           capped at 7 days)
 *
 * Status mapping, OpenMeet attendee status -> community.lexicon.calendar.rsvp.
 * The code that applies it is PUBLISHABLE_ATTENDEE_STATUSES and
 * ATTENDEE_STATUS_TO_RSVP in atproto-publisher.service.ts; this table only
 * writes it down:
 *
 *   | attendee status | RSVP record |
 *   |-----------------|-------------|
 *   | confirmed       | going       |
 *   | attended        | going       |
 *   | maybe           | interested  |
 *   | cancelled       | notgoing    |
 *   | pending         | no record   |
 *   | waitlist        | no record   |
 *   | invited         | no record   |
 *   | rejected        | no record   |
 *
 * Never creates an atproto identity: rows are selected only when the user
 * already has a userAtprotoIdentities row, and publishing goes through
 * AtprotoPublisherService.publishRsvp, which only asks PdsSessionService for
 * an existing session (getSessionForUser). ensureIdentityForUser is never
 * called from here.
 */

export const RSVP_RETRY_SWITCH_ENV = 'ATPROTO_RSVP_RETRY';
export const PUBLISH_ALLOWLIST_ENV = 'ATPROTO_PUBLISH_ALLOWLIST';
export const RSVP_RETRY_MAX_PER_RUN_ENV = 'ATPROTO_RSVP_RETRY_MAX_PER_RUN';
export const RSVP_RETRY_BACKOFF_BASE_ENV =
  'ATPROTO_RSVP_RETRY_BACKOFF_BASE_SECONDS';

export const DEFAULT_RSVP_RETRY_MAX_PER_RUN = 20;
export const DEFAULT_RSVP_RETRY_BACKOFF_BASE_SECONDS = 60 * 60;
export const MAX_RSVP_RETRY_BACKOFF_SECONDS = 7 * 24 * 60 * 60;
/** How long a backoff entry (with its failure count) is kept in Redis. */
export const RSVP_RETRY_BACKOFF_KEY_TTL_SECONDS = 30 * 24 * 60 * 60;

export const RSVP_PUBLISH_TOTAL_METRIC = 'atproto_rsvp_publish_total';
export const RSVP_PUBLISH_FAILURES_METRIC =
  'atproto_rsvp_publish_failures_total';

export type RsvpPublishFailureReason =
  | 'no_session'
  | 'scope_mismatch'
  | 'pds_error'
  | 'other';

export const RSVP_PUBLISH_FAILURE_REASONS: RsvpPublishFailureReason[] = [
  'no_session',
  'scope_mismatch',
  'pds_error',
  'other',
];

type Env = Record<string, string | undefined>;

export function isRsvpRetryEnabled(env: Env = process.env): boolean {
  return env[RSVP_RETRY_SWITCH_ENV] === 'true';
}

/**
 * Parse a comma-separated DID allowlist.
 * Returns null when unset or blank (no restriction). A value that holds no
 * DIDs after trimming (e.g. ",") returns [] and so allows nobody.
 */
export function parsePublishAllowlist(
  raw: string | undefined = process.env[PUBLISH_ALLOWLIST_ENV],
): string[] | null {
  if (raw === undefined || raw.trim() === '') {
    return null;
  }
  return raw
    .split(',')
    .map((did) => did.trim())
    .filter((did) => did.length > 0);
}

function readPositiveInt(value: string | undefined, fallback: number): number {
  const parsed = value === undefined ? NaN : parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getRsvpRetryMaxPerRun(env: Env = process.env): number {
  return readPositiveInt(
    env[RSVP_RETRY_MAX_PER_RUN_ENV],
    DEFAULT_RSVP_RETRY_MAX_PER_RUN,
  );
}

export function getRsvpRetryBackoffBaseSeconds(env: Env = process.env): number {
  return readPositiveInt(
    env[RSVP_RETRY_BACKOFF_BASE_ENV],
    DEFAULT_RSVP_RETRY_BACKOFF_BASE_SECONDS,
  );
}

/** Backoff after the n-th consecutive failure: base * 2^(n-1), capped. */
export function computeRsvpBackoffSeconds(
  failures: number,
  baseSeconds: number,
): number {
  const exponent = Math.max(0, failures - 1);
  return Math.min(
    baseSeconds * Math.pow(2, exponent),
    MAX_RSVP_RETRY_BACKOFF_SECONDS,
  );
}

export interface RsvpRetrySelectionOptions {
  /** Only events starting after this instant. */
  now: Date;
  /** null = no restriction; [] = nobody. */
  allowlist: string[] | null;
  /** Resume cursor: only attendee ids greater than this. */
  afterId?: number;
}

/**
 * The selection shared by the scheduler, the backfill and its dry run.
 * Joins event and user (selected) and the user's atproto identity (joined
 * only; callers that need its columns add them).
 *
 * An attendee row is a candidate when:
 * - it has no atprotoUri (never published) and no sourceId (not ingested
 *   from the network, so no record exists for it elsewhere);
 * - its status maps to an RSVP record (PUBLISHABLE_ATTENDEE_STATUSES);
 * - its event is native (sourceType NULL), public, published, has an
 *   atprotoUri, and starts in the future;
 * - its user already has an atproto identity (inner join; nobody gets one
 *   created here);
 * - with an allowlist, that identity's DID is on it.
 */
export function createRsvpRetryCandidateQuery(
  repository: Repository<EventAttendeesEntity>,
  options: RsvpRetrySelectionOptions,
): SelectQueryBuilder<EventAttendeesEntity> {
  const qb = repository
    .createQueryBuilder('attendee')
    .innerJoinAndSelect('attendee.event', 'event')
    .innerJoinAndSelect('attendee.user', 'user')
    .innerJoin(
      UserAtprotoIdentityEntity,
      'identity',
      'identity.userUlid = user.ulid',
    )
    .where('attendee.atprotoUri IS NULL')
    .andWhere('attendee.sourceId IS NULL')
    .andWhere('attendee.status IN (:...rsvpStatuses)', {
      rsvpStatuses: [...PUBLISHABLE_ATTENDEE_STATUSES],
    })
    .andWhere('event.sourceType IS NULL')
    .andWhere('event.visibility = :publicVisibility', {
      publicVisibility: EventVisibility.Public,
    })
    .andWhere('event.status = :publishedStatus', {
      publishedStatus: EventStatus.Published,
    })
    .andWhere('event.atprotoUri IS NOT NULL')
    .andWhere('event.startDate > :now', { now: options.now });

  if (options.afterId !== undefined && options.afterId > 0) {
    qb.andWhere('attendee.id > :afterId', { afterId: options.afterId });
  }

  if (options.allowlist !== null) {
    if (options.allowlist.length === 0) {
      qb.andWhere('1 = 0');
    } else {
      qb.andWhere('identity.did IN (:...allowlist)', {
        allowlist: options.allowlist,
      });
    }
  }

  return qb;
}

/**
 * Classify a thrown publish error.
 * - no_session: the saved login could not be restored.
 * - scope_mismatch: the PDS refused for a missing OAuth scope (sessions
 *   granted before the rsvp scope existed).
 * - pds_error: the PDS or the network answered with an error.
 * - other: anything else.
 */
export function classifyRsvpPublishError(
  error: unknown,
): RsvpPublishFailureReason {
  if (error instanceof SessionUnavailableError) {
    return 'no_session';
  }
  const err = (error ?? {}) as {
    message?: unknown;
    error?: unknown;
    status?: unknown;
    name?: unknown;
    code?: unknown;
  };
  const message = typeof err.message === 'string' ? err.message : '';
  const xrpcError = typeof err.error === 'string' ? err.error : '';

  if (/scope/i.test(message) || /scope/i.test(xrpcError)) {
    return 'scope_mismatch';
  }
  if (error instanceof PdsApiError || error instanceof PdsSessionError) {
    return 'pds_error';
  }
  if (typeof err.status === 'number' || err.name === 'XRPCError') {
    return 'pds_error';
  }
  if (
    (typeof err.code === 'string' &&
      ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND'].includes(
        err.code,
      )) ||
    /fetch failed|network|timed? ?out/i.test(message)
  ) {
    return 'pds_error';
  }
  return 'other';
}

/**
 * Classify a returned (not thrown) publish result.
 * Returns null for a successful publish.
 */
export function classifyRsvpPublishResult(
  result: PublishResult,
): RsvpPublishFailureReason | null {
  switch (result.action) {
    case 'published':
    case 'updated':
      return null;
    case 'error':
      // publishRsvp returns 'error' only for SessionUnavailableError.
      return result.needsOAuthLink === undefined || result.needsOAuthLink
        ? 'no_session'
        : 'other';
    case 'skipped':
      // Eligibility is already checked by the selection, so 'skipped' here
      // means getSessionForUser returned no session (e.g. an OpenMeet-held
      // account with no saved password).
      return 'no_session';
    default:
      return 'other';
  }
}

interface RsvpBackoffEntry {
  failures: number;
  nextAttemptAt: number;
  reason: RsvpPublishFailureReason;
}

type RsvpPublisher = Pick<AtprotoPublisherService, 'publishRsvp'>;

export interface RsvpRetryRunParams {
  tenantId: string;
  attendeeRepository: Repository<EventAttendeesEntity>;
  /** Resolved lazily, only when there is something to publish. */
  getPublisher: () => Promise<RsvpPublisher>;
  /** Publish attempts allowed in this run (the rate cap). */
  maxAttempts: number;
  allowlist: string[] | null;
  afterId?: number;
  now?: Date;
  pageSize?: number;
  /** Rows looked at per run, so a long tail in backoff can't stall the run. */
  maxScan?: number;
  /** Called before each publish attempt (the backfill paces itself here). */
  beforeAttempt?: () => Promise<void>;
}

export interface RsvpRetryRunStats {
  scanned: number;
  attempted: number;
  published: number;
  failed: number;
  failuresByReason: Record<RsvpPublishFailureReason, number>;
  skippedBackoff: number;
  skippedStale: number;
  /** Last attendee id looked at: pass as afterId to resume. */
  lastScannedId: number | null;
  capReached: boolean;
}

function emptyStats(): RsvpRetryRunStats {
  return {
    scanned: 0,
    attempted: 0,
    published: 0,
    failed: 0,
    failuresByReason: {
      no_session: 0,
      scope_mismatch: 0,
      pds_error: 0,
      other: 0,
    },
    skippedBackoff: 0,
    skippedStale: 0,
    lastScannedId: null,
    capReached: false,
  };
}

@Injectable()
export class AtprotoRsvpRetryService {
  private readonly logger = new Logger(AtprotoRsvpRetryService.name);

  constructor(
    private readonly elasticacheService: ElastiCacheService,
    @InjectMetric(RSVP_PUBLISH_TOTAL_METRIC)
    private readonly publishCounter: Counter<string>,
    @InjectMetric(RSVP_PUBLISH_FAILURES_METRIC)
    private readonly failureCounter: Counter<string>,
  ) {}

  /**
   * Retry unpublished RSVPs for one tenant, up to maxAttempts publishes.
   * Rows in backoff are skipped and don't count against the cap.
   */
  async retryTenant(params: RsvpRetryRunParams): Promise<RsvpRetryRunStats> {
    const {
      tenantId,
      attendeeRepository,
      maxAttempts,
      allowlist,
      pageSize = 100,
      maxScan = 1000,
    } = params;
    const now = params.now ?? new Date();
    const stats = emptyStats();
    let cursor = params.afterId ?? 0;
    let publisher: RsvpPublisher | null = null;

    if (maxAttempts <= 0) {
      stats.capReached = true;
      return stats;
    }

    while (stats.scanned < maxScan) {
      const page = await createRsvpRetryCandidateQuery(attendeeRepository, {
        now,
        allowlist,
        afterId: cursor,
      })
        .orderBy('attendee.id', 'ASC')
        .limit(Math.min(pageSize, maxScan - stats.scanned))
        .getMany();

      if (page.length === 0) {
        break;
      }

      for (const attendee of page) {
        if (stats.attempted >= maxAttempts) {
          stats.capReached = true;
          return stats;
        }

        stats.scanned++;
        stats.lastScannedId = attendee.id;
        cursor = attendee.id;

        if (await this.isInBackoff(tenantId, attendee.id, now)) {
          stats.skippedBackoff++;
          continue;
        }

        // Re-read the row: the person may have changed their RSVP (and the
        // live path published it) since the page was read.
        const fresh = await attendeeRepository.findOne({
          where: { id: attendee.id },
          select: { id: true, status: true, atprotoUri: true },
        });
        if (
          !fresh ||
          fresh.atprotoUri ||
          !PUBLISHABLE_ATTENDEE_STATUSES.has(fresh.status)
        ) {
          stats.skippedStale++;
          continue;
        }
        attendee.status = fresh.status;

        if (params.beforeAttempt) {
          await params.beforeAttempt();
        }

        publisher = publisher ?? (await params.getPublisher());
        stats.attempted++;
        await this.attemptOne(tenantId, attendeeRepository, publisher, attendee, now, stats);
      }

      if (page.length < pageSize) {
        break;
      }
    }

    if (stats.attempted >= maxAttempts) {
      stats.capReached = true;
    }
    return stats;
  }

  private async attemptOne(
    tenantId: string,
    attendeeRepository: Repository<EventAttendeesEntity>,
    publisher: RsvpPublisher,
    attendee: EventAttendeesEntity,
    now: Date,
    stats: RsvpRetryRunStats,
  ): Promise<void> {
    let reason: RsvpPublishFailureReason | null;
    let result: PublishResult | undefined;
    try {
      result = await publisher.publishRsvp(attendee, tenantId);
      reason = classifyRsvpPublishResult(result);
    } catch (error) {
      reason = classifyRsvpPublishError(error);
      this.logger.warn(
        `RSVP retry: publish threw for attendee ${attendee.id} (event ${attendee.event?.slug}): ${reason}`,
        { tenantId, attendeeId: attendee.id, reason },
      );
    }

    if (reason === null && result && result.atprotoUri) {
      // Same fields event-attendee.service saves after a live publish
      // (eventAttendees has no CID column; markAtprotoSynced sets syncedAt).
      await markAtprotoSynced(attendeeRepository, attendee.id, {
        atprotoUri: result.atprotoUri,
        atprotoRkey: result.atprotoRkey,
      });
      await this.clearBackoff(tenantId, attendee.id);
      stats.published++;
      this.publishCounter.inc({ result: 'published' });
      this.logger.log(
        `RSVP retry: published attendee ${attendee.id} (event ${attendee.event?.slug})`,
        { tenantId, attendeeId: attendee.id },
      );
      return;
    }

    const failureReason: RsvpPublishFailureReason = reason ?? 'other';
    stats.failed++;
    stats.failuresByReason[failureReason]++;
    this.publishCounter.inc({ result: 'failed' });
    this.failureCounter.inc({ reason: failureReason });
    await this.recordFailure(tenantId, attendee.id, failureReason, now);
  }

  private backoffKey(tenantId: string, attendeeId: number): string {
    return `atproto-rsvp-retry:backoff:${tenantId}:${attendeeId}`;
  }

  private async isInBackoff(
    tenantId: string,
    attendeeId: number,
    now: Date,
  ): Promise<boolean> {
    const entry = await this.elasticacheService.get<RsvpBackoffEntry>(
      this.backoffKey(tenantId, attendeeId),
    );
    return !!entry && entry.nextAttemptAt > now.getTime();
  }

  private async recordFailure(
    tenantId: string,
    attendeeId: number,
    reason: RsvpPublishFailureReason,
    now: Date,
  ): Promise<void> {
    const key = this.backoffKey(tenantId, attendeeId);
    const previous = await this.elasticacheService.get<RsvpBackoffEntry>(key);
    const failures = (previous?.failures ?? 0) + 1;
    const delaySeconds = computeRsvpBackoffSeconds(
      failures,
      getRsvpRetryBackoffBaseSeconds(),
    );
    const entry: RsvpBackoffEntry = {
      failures,
      nextAttemptAt: now.getTime() + delaySeconds * 1000,
      reason,
    };
    await this.elasticacheService.set(
      key,
      entry,
      RSVP_RETRY_BACKOFF_KEY_TTL_SECONDS,
    );
  }

  private async clearBackoff(
    tenantId: string,
    attendeeId: number,
  ): Promise<void> {
    await this.elasticacheService.del(this.backoffKey(tenantId, attendeeId));
  }
}
