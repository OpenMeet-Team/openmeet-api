import { Injectable, Logger, Inject, forwardRef } from '@nestjs/common';
import { PdsSessionService } from '../pds/pds-session.service';
import { BlueskyService } from '../bluesky/bluesky.service';
import { BlueskyRsvpService } from '../bluesky/bluesky-rsvp.service';
import { AtprotoIdentityService } from '../atproto-identity/atproto-identity.service';
import { EventEntity } from '../event/infrastructure/persistence/relational/entities/event.entity';
import { EventAttendeesEntity } from '../event-attendee/infrastructure/persistence/relational/entities/event-attendee.entity';
import {
  EventStatus,
  EventVisibility,
  EventAttendeeStatus,
} from '../core/constants/constant';
import { PublishResult } from './interfaces/publish-result.interface';
import { SessionUnavailableError } from '../pds/pds.errors';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import { Counter } from 'prom-client';
import { DataSource, IsNull, Not } from 'typeorm';
import { TenantConnectionService } from '../tenant/tenant.service';
import { GroupEntity } from '../group/infrastructure/persistence/relational/entities/group.entity';
import {
  ATPROTO_UNPUBLISH_METRIC,
  ATTENDEE_ATPROTO_FIELDS,
  EVENT_ATPROTO_FIELDS,
  PublishRuleRejection,
  RuleGroup,
  UNPUBLISH_REASONS,
  clearAtprotoFields,
  isPublishRuleV2Enabled,
  parseAtUri,
  publishRuleV2Rejection,
} from './atproto-publish-rule';
import { markAtprotoSynced } from './atproto-sync.utils';
import { UserEntity } from '../user/infrastructure/persistence/relational/entities/user.entity';
import { EventSourceType } from '../core/constants/source-type.constant';
import { BLUESKY_COLLECTIONS } from '../bluesky/BlueskyTypes';

// AT Protocol RSVP status mapping
type RsvpStatusShort = 'going' | 'interested' | 'notgoing';

// Map OpenMeet attendee status to AT Protocol RSVP status
const ATTENDEE_STATUS_TO_RSVP: Partial<
  Record<EventAttendeeStatus, RsvpStatusShort>
> = {
  [EventAttendeeStatus.Confirmed]: 'going',
  [EventAttendeeStatus.Attended]: 'going',
  [EventAttendeeStatus.Maybe]: 'interested',
  [EventAttendeeStatus.Cancelled]: 'notgoing',
};

// Statuses that should be published to AT Protocol
const PUBLISHABLE_ATTENDEE_STATUSES = new Set([
  EventAttendeeStatus.Confirmed,
  EventAttendeeStatus.Attended,
  EventAttendeeStatus.Maybe,
  EventAttendeeStatus.Cancelled,
]);

// Event statuses that should be published (Published and Cancelled are both valid)
const PUBLISHABLE_EVENT_STATUSES = new Set([
  EventStatus.Published,
  EventStatus.Cancelled,
]);

const BLUESKY_EVENT_COLLECTION = 'community.lexicon.calendar.event';

/**
 * Service for publishing events and RSVPs to AT Protocol (user's PDS).
 *
 * This service is "PDS first" - it publishes to AT Protocol and returns results.
 * The calling service is responsible for saving to the local database.
 *
 * Returns typed results for recoverable cases (e.g., optimistic concurrency
 * conflicts via swapRecord, validation errors). Throws for unrecoverable
 * errors (e.g., network failures, invalid credentials).
 *
 * AT Protocol is the source of truth. The AtprotoSyncScheduler retries
 * failed publishes periodically.
 */
@Injectable()
export class AtprotoPublisherService {
  private readonly logger = new Logger(AtprotoPublisherService.name);

  constructor(
    private readonly pdsSessionService: PdsSessionService,
    @Inject(forwardRef(() => BlueskyService))
    private readonly blueskyService: BlueskyService,
    @Inject(forwardRef(() => BlueskyRsvpService))
    private readonly blueskyRsvpService: BlueskyRsvpService,
    private readonly atprotoIdentityService: AtprotoIdentityService,
    private readonly tenantConnectionService: TenantConnectionService,
    @InjectMetric(ATPROTO_UNPUBLISH_METRIC)
    private readonly unpublishCounter: Counter<string>,
  ) {}

  /**
   * Pre-flight check to ensure a user can publish to AT Protocol.
   *
   * This method:
   * 1. Attempts lazy identity creation if user doesn't have one
   * 2. Verifies we can get a session for the identity
   *
   * Returns { did, required: true } if user has identity and can publish.
   * Returns { did, required: true } and throws if user HAS identity but can't get session (PDS down).
   * Returns null if user has no identity and creation failed (not required - user can still create events).
   *
   * The "required" flag indicates whether the user already had an AT Protocol identity,
   * meaning they've opted into AT Protocol publishing and failures should be fatal.
   *
   * @param tenantId - The tenant ID
   * @param user - User data (ulid, slug, email)
   * @returns The identity with required flag, or null if user has no identity
   */
  async ensurePublishingCapability(
    tenantId: string,
    user: { ulid: string; slug: string; email?: string | null },
  ): Promise<{ did: string; required: boolean } | null> {
    try {
      // Step 1: Try to ensure user has AT Protocol identity (may create lazily)
      const identity = await this.atprotoIdentityService.ensureIdentityForUser(
        tenantId,
        user,
      );

      if (!identity) {
        // User has no identity and we couldn't create one
        // This is fine - they can still create events, just won't publish to AT Protocol
        this.logger.debug(
          `Pre-flight check: No AT Protocol identity for user ${user.ulid} - events will not be published`,
        );
        return null;
      }

      // Step 2: Verify we can get a session
      const session = await this.pdsSessionService.getSessionForUser(
        tenantId,
        user.ulid,
      );

      if (!session) {
        this.logger.warn(
          `Pre-flight check failed: Could not get AT Protocol session for user ${user.ulid} (DID: ${identity.did})`,
        );
        return null;
      }

      this.logger.debug(
        `Pre-flight check passed: User ${user.ulid} can publish to AT Protocol (DID: ${identity.did})`,
      );

      return { did: identity.did, required: true };
    } catch (error) {
      // Don't let pre-flight check failures block event creation
      this.logger.warn(
        `Pre-flight check error for user ${user.ulid}: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
      return null;
    }
  }

  /**
   * Check if an event should be published to AT Protocol.
   *
   * Criteria:
   * - Public visibility
   * - Published or Cancelled status (both are valid AT Protocol statuses)
   * - User-created (not imported from external source)
   */
  private shouldPublishEvent(event: EventEntity): boolean {
    if (event.visibility !== EventVisibility.Public) {
      this.logger.debug(
        `[shouldPublishEvent] ${event.slug}: NOT eligible - visibility=${event.visibility} (need public)`,
      );
      return false;
    }

    if (!PUBLISHABLE_EVENT_STATUSES.has(event.status)) {
      this.logger.debug(
        `[shouldPublishEvent] ${event.slug}: NOT eligible - status=${event.status} (need published/cancelled)`,
      );
      return false;
    }

    if (event.sourceType !== null) {
      this.logger.debug(
        `[shouldPublishEvent] ${event.slug}: NOT eligible - sourceType=${event.sourceType} (need null)`,
      );
      return false;
    }

    this.logger.debug(
      `[shouldPublishEvent] ${event.slug}: ELIGIBLE for publishing`,
    );
    return true;
  }

  /**
   * Check if an RSVP should be published to AT Protocol.
   *
   * Criteria:
   * - Event must be published to AT Protocol (has atprotoUri)
   * - Event must be public
   * - Attendee status must map to AT Protocol (Confirmed, Maybe, Cancelled)
   */
  private shouldPublishRsvp(
    attendee: EventAttendeesEntity,
    event: EventEntity,
  ): boolean {
    if (!event.atprotoUri) {
      return false;
    }

    if (event.visibility !== EventVisibility.Public) {
      return false;
    }

    if (!PUBLISHABLE_ATTENDEE_STATUSES.has(attendee.status)) {
      return false;
    }

    return true;
  }

  /**
   * Check if an event needs to be republished.
   *
   * Returns true if:
   * - Never published (no atprotoUri)
   * - Updated since last sync (updatedAt > atprotoSyncedAt)
   */
  private needsRepublish(event: EventEntity): boolean {
    if (!event.atprotoUri) {
      return true;
    }

    if (!event.atprotoSyncedAt) {
      return true;
    }

    return event.updatedAt > event.atprotoSyncedAt;
  }

  /**
   * Publish an event to the organizer's PDS.
   *
   * Returns synchronously with 'skipped' if the event shouldn't be published.
   * Otherwise, publishes to PDS and returns the result (or throws on failure).
   *
   * The caller is responsible for saving atprotoUri/atprotoRkey/atprotoSyncedAt
   * to the database after a successful publish.
   *
   * @param event - The event to publish
   * @param tenantId - The tenant ID
   * @returns PublishResult with atprotoUri and atprotoRkey on success
   * @throws Error if PDS is unavailable or publish fails
   */
  publishEvent(
    event: EventEntity,
    tenantId: string,
    options?: { force?: boolean },
  ): PublishResult | Promise<PublishResult> {
    if (isPublishRuleV2Enabled()) {
      return this.publishEventRuleV2(event, tenantId, options);
    }

    // Synchronous eligibility checks - return immediately if not eligible
    if (!this.shouldPublishEvent(event)) {
      this.logger.debug(
        `Skipping publish for event ${event.slug}: not eligible`,
      );
      return { action: 'skipped' };
    }

    if (!options?.force && !this.needsRepublish(event)) {
      this.logger.debug(
        `Skipping publish for event ${event.slug}: already synced`,
      );
      return { action: 'skipped' };
    }

    // Async publish to PDS
    return this.doPublishEvent(event, tenantId);
  }

  /**
   * Internal async method to publish event to PDS.
   *
   * Lazy identity creation: If the user has no AT Protocol identity,
   * we create a custodial one before attempting to publish.
   */
  private async doPublishEvent(
    event: EventEntity,
    tenantId: string,
  ): Promise<PublishResult> {
    const isUpdate = !!event.atprotoUri;

    const user = event.user;
    const userUlid = user?.ulid;
    if (!userUlid) {
      throw new Error(`Event ${event.slug} has no organizer`);
    }

    // Lazy identity creation: ensure user has AT Protocol identity
    const identity = await this.atprotoIdentityService.ensureIdentityForUser(
      tenantId,
      {
        ulid: userUlid,
        slug: user.slug,
        email: user.email,
      },
    );

    if (!identity) {
      this.logger.debug(
        `Skipping publish for event ${event.slug}: could not ensure AT Protocol identity for user ${userUlid}`,
      );
      return { action: 'skipped' };
    }

    let session;
    try {
      session = await this.pdsSessionService.getSessionForUser(
        tenantId,
        userUlid,
      );
    } catch (error) {
      if (error instanceof SessionUnavailableError) {
        this.logger.warn(
          `Session unavailable for event ${event.slug}: ${error.message}`,
        );
        return {
          action: 'error',
          error:
            'Link your AT Protocol account to publish events. Go to Settings > Connected Accounts to connect.',
          needsOAuthLink: error.needsOAuthLink,
        };
      }
      throw error;
    }

    if (!session) {
      this.logger.debug(
        `Skipping publish for event ${event.slug}: no session available for organizer`,
      );
      return { action: 'skipped' };
    }

    let rkey: string;
    let cid: string;
    let publishedRecord: Record<string, unknown> | undefined;
    try {
      const result = await this.blueskyService.createEventRecord(
        event,
        session.did,
        session.did, // Use DID as handle fallback
        tenantId,
        session.agent, // Pass the agent from PdsSessionService
      );
      rkey = result.rkey;
      cid = result.cid;
      publishedRecord = result.record;
    } catch (error) {
      // Handle swapRecord conflict (InvalidSwap). The PDS rejects an
      // optimistic-concurrency mismatch with XRPC error code 'InvalidSwap' —
      // match on that code, it is the only reliable signal. @atproto maps the
      // HTTP 409 to ResponseType.InvalidRequest (400), so `.status === 409`
      // never holds, and the human message is 'Record was at <cid>' (no
      // 'InvalidSwap' substring). The status/message checks are kept only as
      // defensive fallbacks.
      if (
        error instanceof Error &&
        ((error as any).error === 'InvalidSwap' ||
          (error as any).status === 409 ||
          error.message?.includes('InvalidSwap'))
      ) {
        this.logger.warn(
          `Conflict publishing event ${event.slug}: PDS record was modified externally`,
        );
        return { action: 'conflict' };
      }

      if (
        error instanceof Error &&
        error.message?.startsWith('AT Protocol record validation failed:')
      ) {
        this.logger.warn(
          `Validation error publishing event ${event.slug}: ${error.message}`,
        );
        return {
          action: 'error',
          error: error.message,
          validationError: error.message,
        };
      }
      throw error; // Re-throw non-validation, non-conflict errors
    }

    const atprotoUri = `at://${session.did}/${BLUESKY_EVENT_COLLECTION}/${rkey}`;

    this.logger.debug(
      `Successfully ${isUpdate ? 'updated' : 'published'} event ${event.slug} to ${atprotoUri}`,
    );

    return {
      action: isUpdate ? 'updated' : 'published',
      atprotoUri,
      atprotoRkey: rkey,
      atprotoCid: cid,
      atprotoRecord: publishedRecord,
    };
  }

  /**
   * Delete an event from the organizer's PDS.
   *
   * Returns synchronously with 'skipped' if the event was never published.
   * Otherwise, deletes from PDS and returns the result (or throws on failure).
   *
   * @param event - The event to delete
   * @param tenantId - The tenant ID
   * @returns PublishResult indicating success
   * @throws Error if PDS is unavailable or delete fails
   */
  deleteEvent(
    event: EventEntity,
    tenantId: string,
  ): PublishResult | Promise<PublishResult> {
    // Nothing to delete if never published
    if (!event.atprotoUri || !event.atprotoRkey) {
      this.logger.debug(
        `Skipping delete for event ${event.slug}: not published`,
      );
      return { action: 'skipped' };
    }

    return this.doDeleteEvent(event, tenantId);
  }

  /**
   * Internal async method to delete event from PDS.
   */
  private async doDeleteEvent(
    event: EventEntity,
    tenantId: string,
  ): Promise<PublishResult> {
    const userUlid = event.user?.ulid;
    if (!userUlid) {
      throw new Error(`Event ${event.slug} has no organizer`);
    }

    const session = await this.pdsSessionService.getSessionForUser(
      tenantId,
      userUlid,
    );

    if (!session) {
      throw new Error(
        `No session available for organizer of event ${event.slug}`,
      );
    }

    await this.blueskyService.deleteEventRecord(
      event,
      session.did,
      tenantId,
      session.agent, // Use PDS session agent instead of legacy Bluesky OAuth
    );

    this.logger.debug(`Successfully deleted event ${event.slug} from PDS`);

    return { action: 'deleted' };
  }

  /**
   * Publish an RSVP to the attendee's PDS.
   *
   * Returns synchronously with 'skipped' if the RSVP shouldn't be published.
   * Otherwise, publishes to PDS and returns the result (or throws on failure).
   *
   * The caller is responsible for saving atprotoUri/atprotoRkey/atprotoSyncedAt
   * to the database after a successful publish.
   *
   * @param attendee - The attendee/RSVP to publish
   * @param tenantId - The tenant ID
   * @returns PublishResult with atprotoUri and atprotoRkey on success
   * @throws Error if PDS is unavailable or publish fails
   */
  publishRsvp(
    attendee: EventAttendeesEntity,
    tenantId: string,
  ): PublishResult | Promise<PublishResult> {
    const event = attendee.event;

    if (event && isPublishRuleV2Enabled()) {
      return this.publishRsvpRuleV2(attendee, event, tenantId);
    }

    // Validate event relation is loaded
    if (!event) {
      this.logger.debug(
        `Skipping publish for RSVP ${attendee.id}: event relation not loaded`,
      );
      return { action: 'skipped' };
    }

    if (!this.shouldPublishRsvp(attendee, event)) {
      this.logger.debug(
        `Skipping publish for RSVP ${attendee.id}: not eligible`,
      );
      return { action: 'skipped' };
    }

    return this.doPublishRsvp(attendee, tenantId);
  }

  /**
   * Internal async method to publish RSVP to PDS.
   */
  private async doPublishRsvp(
    attendee: EventAttendeesEntity,
    tenantId: string,
  ): Promise<PublishResult> {
    const event = attendee.event;

    const rsvpStatus = ATTENDEE_STATUS_TO_RSVP[attendee.status];
    if (!rsvpStatus) {
      throw new Error(
        `No AT Protocol mapping for attendee status ${attendee.status}`,
      );
    }

    const userUlid = attendee.user?.ulid;
    if (!userUlid) {
      throw new Error(`RSVP ${attendee.id} has no user`);
    }

    let session;
    try {
      session = await this.pdsSessionService.getSessionForUser(
        tenantId,
        userUlid,
      );
    } catch (error) {
      if (error instanceof SessionUnavailableError) {
        this.logger.warn(
          `Session unavailable for RSVP ${attendee.id}: ${error.message}`,
        );
        return {
          action: 'error',
          error:
            'Link your AT Protocol account to publish RSVPs. Go to Settings > Connected Accounts to connect.',
          needsOAuthLink: error.needsOAuthLink,
        };
      }
      throw error;
    }

    if (!session) {
      this.logger.debug(
        `Skipping publish for RSVP ${attendee.id}: no session available for attendee`,
      );
      return { action: 'skipped' };
    }

    const result = await this.blueskyRsvpService.createRsvp(
      event,
      rsvpStatus,
      session.did,
      tenantId,
      session.agent, // Pass the agent from PdsSessionService
    );

    if (!result.success) {
      throw new Error(`RSVP creation failed for attendee ${attendee.id}`);
    }

    // Extract rkey from URI (format: at://did:plc:xxx/collection/rkey)
    const rkey = result.rsvpUri?.split('/').pop();
    if (!rkey) {
      throw new Error(
        `Could not extract rkey from RSVP URI: ${result.rsvpUri}`,
      );
    }

    this.logger.debug(
      `Successfully published RSVP ${attendee.id} to ${result.rsvpUri}`,
    );

    return {
      action: 'published',
      atprotoUri: result.rsvpUri,
      atprotoRkey: rkey,
    };
  }

  // ---------------------------------------------------------------------------
  // Publish rule v2 (ATPROTO_PUBLISH_RULE_V2). Everything below runs only with
  // the switch on; with it off, publishEvent/publishRsvp take the paths above.
  // ---------------------------------------------------------------------------

  /**
   * publishEvent with the v2 rule: also rejects members-only events and events
   * in a non-public group, and takes down the record of an event that has one
   * but is no longer eligible.
   */
  private async publishEventRuleV2(
    event: EventEntity,
    tenantId: string,
    options?: { force?: boolean },
  ): Promise<PublishResult> {
    const rejection = await this.getRuleV2Rejection(event, tenantId);

    if (rejection) {
      if (this.shouldUnpublish(event, rejection)) {
        return this.unpublishEvent(event, tenantId, rejection);
      }
      this.logger.debug(
        `Skipping publish for event ${event.slug}: not eligible (${rejection})`,
      );
      return { action: 'skipped' };
    }

    if (!this.shouldPublishEvent(event)) {
      this.logger.debug(
        `Skipping publish for event ${event.slug}: not eligible`,
      );
      return { action: 'skipped' };
    }

    if (!options?.force && !this.needsRepublish(event)) {
      this.logger.debug(
        `Skipping publish for event ${event.slug}: already synced`,
      );
      return { action: 'skipped' };
    }

    return this.doPublishEvent(event, tenantId);
  }

  /**
   * publishRsvp with the v2 rule: no RSVP record for an event that fails it.
   */
  private async publishRsvpRuleV2(
    attendee: EventAttendeesEntity,
    event: EventEntity,
    tenantId: string,
  ): Promise<PublishResult> {
    if (!this.shouldPublishRsvp(attendee, event)) {
      this.logger.debug(
        `Skipping publish for RSVP ${attendee.id}: not eligible`,
      );
      return { action: 'skipped' };
    }

    const rejection = await this.getRuleV2Rejection(event, tenantId);
    if (rejection) {
      this.logger.debug(
        `Skipping publish for RSVP ${attendee.id}: event ${event.slug} not eligible (${rejection})`,
      );
      return { action: 'skipped' };
    }

    return this.doPublishRsvp(attendee, tenantId);
  }

  /**
   * Take down an event's record if it has one and fails the v2 rule.
   * Used by the one-off unpublish script; works whatever the switch says,
   * so the script decides when it may run.
   */
  async unpublishIfIneligible(
    event: EventEntity,
    tenantId: string,
  ): Promise<PublishResult & { reason?: PublishRuleRejection }> {
    const rejection = await this.getRuleV2Rejection(event, tenantId);
    if (!rejection || !this.shouldUnpublish(event, rejection)) {
      return { action: 'skipped', reason: rejection ?? undefined };
    }
    const result = await this.unpublishEvent(event, tenantId, rejection);
    return { ...result, reason: rejection };
  }

  /**
   * The v2 rule's privacy checks, loading the group when the caller did not.
   * Fails closed ('group_unknown') if the event has a group we cannot load.
   */
  private async getRuleV2Rejection(
    event: EventEntity,
    tenantId: string,
  ): Promise<PublishRuleRejection | null> {
    // Visibility and members-only are columns on the event; check them first
    // so no group lookup is needed for those.
    const own = publishRuleV2Rejection(event, null);
    if (own) {
      return own;
    }
    const group = await this.resolveGroupForRule(event, tenantId);
    return publishRuleV2Rejection(event, group);
  }

  /**
   * The event's group as the rule needs it.
   * - event.group === null: loaded, no group.
   * - event.group with visibility: loaded.
   * - event.group with only an id (e.g. from an update DTO): load by id.
   * - event.group undefined (relation not loaded): load via the event row.
   */
  private async resolveGroupForRule(
    event: EventEntity,
    tenantId: string,
  ): Promise<RuleGroup | 'unknown'> {
    if (event.group === null) {
      return null;
    }
    if (event.group && event.group.visibility !== undefined) {
      return event.group;
    }

    try {
      const connection =
        await this.tenantConnectionService.getTenantConnection(tenantId);

      if (event.group?.id !== undefined) {
        const group = await connection
          .getRepository(GroupEntity)
          .findOne({ where: { id: event.group.id } });
        return group ?? 'unknown';
      }

      if (!event.id) {
        return 'unknown';
      }
      const row = await connection.getRepository(EventEntity).findOne({
        where: { id: event.id },
        relations: ['group'],
      });
      if (!row) {
        return 'unknown';
      }
      return row.group ?? null;
    } catch (error) {
      this.logger.warn(
        `[publishRuleV2] Could not load group for event ${event.slug}: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
      return 'unknown';
    }
  }

  private shouldUnpublish(
    event: EventEntity,
    rejection: PublishRuleRejection,
  ): boolean {
    return (
      !!event.atprotoUri &&
      !event.sourceType &&
      UNPUBLISH_REASONS.has(rejection)
    );
  }

  /**
   * Delete an ineligible event's record and the RSVP records we wrote for it,
   * then clear the atproto fields on the rows we could clean up.
   *
   * This is NOT the normal event delete path: it never calls
   * EventManagementService.remove and never emits `event.deleted`, so no
   * cancellation email goes out. The OpenMeet event itself stays as it is;
   * only its public record is removed.
   *
   * Deleting a record makes the legacy firehose path send a delete for it back
   * to our integration API. Records whose delete echo would change OpenMeet
   * data are kept (see eventDeleteEchoRisk / rsvpDeleteEchoRisk) and counted.
   *
   * If the event record cannot be deleted (no organizer session, record in a
   * different repo, PDS error, echo risk), the fields are kept (the record is
   * still out there and the script can list it) and the event is marked
   * synced so the scheduler stops re-selecting it until its next edit.
   */
  private async unpublishEvent(
    event: EventEntity,
    tenantId: string,
    reason: PublishRuleRejection,
  ): Promise<PublishResult> {
    const connection =
      await this.tenantConnectionService.getTenantConnection(tenantId);
    const eventRepository = connection.getRepository(EventEntity);

    await this.unpublishRsvps(event, tenantId, reason, connection);

    const keep = async (
      outcome: 'failed' | 'kept_echo_risk',
      message: string,
    ): Promise<PublishResult> => {
      this.logger.warn(
        `[publishRuleV2] Kept record of event ${event.slug} (${reason}): ${message}`,
        { tenantId, slug: event.slug, reason, outcome },
      );
      this.unpublishCounter.inc({ reason, record: 'event', outcome });
      await markAtprotoSynced(eventRepository, event.id);
      return outcome === 'kept_echo_risk'
        ? { action: 'skipped', error: `Unpublish kept: ${message}` }
        : { action: 'error', error: `Unpublish failed: ${message}` };
    };

    const parsed = parseAtUri(event.atprotoUri);
    if (
      !parsed ||
      parsed.collection !== BLUESKY_COLLECTIONS.EVENT ||
      (event.atprotoRkey && parsed.rkey !== event.atprotoRkey)
    ) {
      return keep('failed', 'record URI is not a standard event record URI');
    }

    if (await this.eventDeleteEchoRisk(connection, event.atprotoUri!)) {
      return keep(
        'kept_echo_risk',
        'an imported row carries this record URI; its delete echo would remove that row',
      );
    }

    try {
      const userUlid = event.user?.ulid;
      if (!userUlid) {
        throw new Error('organizer missing');
      }
      const session = await this.pdsSessionService.getSessionForUser(
        tenantId,
        userUlid,
      );
      if (!session) {
        throw new Error('no session available for organizer');
      }
      if (session.did !== parsed.did) {
        throw new Error('record is in a different repo than the organizer');
      }

      await this.doDeleteEvent(event, tenantId);
    } catch (error) {
      return keep(
        'failed',
        error instanceof Error ? error.message : 'Unknown error',
      );
    }

    await clearAtprotoFields(eventRepository, event.id, EVENT_ATPROTO_FIELDS);
    event.atprotoUri = null;
    event.atprotoRkey = null;
    event.atprotoCid = null;
    event.atprotoRecord = null;
    event.atprotoSyncedAt = null;

    this.unpublishCounter.inc({ reason, record: 'event', outcome: 'deleted' });
    this.logger.log(
      `[publishRuleV2] Unpublished event ${event.slug} (${reason})`,
      { tenantId, slug: event.slug, reason },
    );
    return { action: 'unpublished' };
  }

  /**
   * Delete the RSVP records we wrote for an event, where we can still write
   * to the attendee's repo and the delete echo is harmless. Uses only existing
   * sessions: never creates an identity. Rows we don't clean up keep their
   * atprotoUri.
   */
  private async unpublishRsvps(
    event: EventEntity,
    tenantId: string,
    reason: PublishRuleRejection,
    connection: DataSource,
  ): Promise<void> {
    const attendeeRepository = connection.getRepository(EventAttendeesEntity);
    const attendees = await attendeeRepository.find({
      where: { event: { id: event.id }, atprotoUri: Not(IsNull()) },
      relations: ['user'],
    });

    for (const attendee of attendees) {
      const parsed = parseAtUri(attendee.atprotoUri);
      const userUlid = attendee.user?.ulid;
      if (!parsed || !userUlid) {
        this.unpublishCounter.inc({
          reason,
          record: 'rsvp',
          outcome: 'failed',
        });
        continue;
      }

      if (
        await this.rsvpDeleteEchoRisk(
          connection,
          attendee.atprotoUri!,
          parsed.did,
        )
      ) {
        this.unpublishCounter.inc({
          reason,
          record: 'rsvp',
          outcome: 'kept_echo_risk',
        });
        this.logger.warn(
          `[publishRuleV2] Kept RSVP record ${attendee.id} for event ${event.slug}: its delete echo would cancel OpenMeet RSVPs`,
        );
        continue;
      }

      let session;
      try {
        session = await this.pdsSessionService.getSessionForUser(
          tenantId,
          userUlid,
        );
      } catch (error) {
        session = null;
        this.logger.debug(
          `[publishRuleV2] No session for RSVP ${attendee.id}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        );
      }

      if (!session || session.did !== parsed.did) {
        this.unpublishCounter.inc({
          reason,
          record: 'rsvp',
          outcome: 'no_session',
        });
        continue;
      }

      try {
        await session.agent.com.atproto.repo.deleteRecord({
          repo: parsed.did,
          collection: parsed.collection,
          rkey: parsed.rkey,
        });
        await clearAtprotoFields(
          attendeeRepository,
          attendee.id,
          ATTENDEE_ATPROTO_FIELDS,
        );
        this.unpublishCounter.inc({
          reason,
          record: 'rsvp',
          outcome: 'deleted',
        });
      } catch (error) {
        this.unpublishCounter.inc({
          reason,
          record: 'rsvp',
          outcome: 'failed',
        });
        this.logger.warn(
          `[publishRuleV2] Could not delete RSVP record ${attendee.id} for event ${event.slug}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        );
      }
    }
  }

  /**
   * Would deleting this event record change OpenMeet data when its delete
   * comes back through the firehose? The integration API's
   * deleteExternalEvent removes every row with sourceType 'bluesky' and this
   * sourceId (cascading its attendees). Native rows never match (sourceType
   * null); an imported copy of our own record would.
   */
  private async eventDeleteEchoRisk(
    connection: DataSource,
    uri: string,
  ): Promise<boolean> {
    const imported = await connection.getRepository(EventEntity).count({
      where: { sourceType: EventSourceType.BLUESKY, sourceId: uri },
    });
    return imported > 0;
  }

  /**
   * Would deleting this RSVP record change OpenMeet data when its delete comes
   * back through the firehose? The integration API's deleteExternalRsvp
   * cancels attendee rows with this sourceId, and otherwise looks the user up
   * by DID (users.socialId) and cancels ALL their RSVPs on imported atproto
   * events. Either match means the record is kept.
   */
  private async rsvpDeleteEchoRisk(
    connection: DataSource,
    uri: string,
    did: string,
  ): Promise<boolean> {
    const bySource = await connection
      .getRepository(EventAttendeesEntity)
      .count({ where: { sourceId: uri } });
    if (bySource > 0) {
      return true;
    }
    const byDid = await connection
      .getRepository(UserEntity)
      .count({ where: { socialId: did } });
    return byDid > 0;
  }
}
