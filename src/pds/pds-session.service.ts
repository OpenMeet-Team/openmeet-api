import {
  Injectable,
  Inject,
  Scope,
  Logger,
  forwardRef,
  NotFoundException,
} from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { Agent, CredentialSession } from '@atproto/api';
import { PdsCredentialService } from './pds-credential.service';
import {
  PdsAccountService,
  CreateSessionResponse,
} from './pds-account.service';
import { UserAtprotoIdentityService } from '../user-atproto-identity/user-atproto-identity.service';
import { TakeOwnershipStatus } from '../user-atproto-identity/infrastructure/persistence/relational/entities/user-atproto-identity.entity';
import { BlueskyService } from '../bluesky/bluesky.service';
import { ElastiCacheService } from '../elasticache/elasticache.service';
import {
  PdsApiError,
  SessionUnavailableError,
  isStoredPasswordRefused,
} from './pds.errors';

/**
 * Result of a successful session retrieval.
 */
export interface SessionResult {
  /** The authenticated AT Protocol agent */
  agent: Agent;
  /** The user's DID */
  did: string;
  /** Whether this is a custodial (OpenMeet-managed) account */
  isCustodial: boolean;
  /** Source of the session: 'cache' (Redis), 'fresh' (new PDS login), or 'oauth' (BlueskyService) */
  source: 'cache' | 'fresh' | 'oauth';
}

/** Options for getting a session. */
export interface SessionLookupOptions {
  /**
   * Called when the PDS refuses the password OpenMeet holds for this account
   * (the case that marks it signed out). A caller about to save acts on this
   * directly: the mark lives in the cache, which may drop it.
   */
  onPasswordRefused?: () => void;
}

/** What checkHeldAccountSession found. */
export interface HeldAccountSession {
  session: SessionResult | null;
  /** The PDS refused the password OpenMeet holds. */
  refused: boolean;
}

/** Cache TTL for PDS sessions: 15 minutes */
const SESSION_CACHE_TTL_SECONDS = 900;

/**
 * How long a signed-out mark lasts without a new refusal: 7 days. The mark
 * only tells /auth/me; a lost one is set again by the next refused login.
 */
const SIGNED_OUT_MARK_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * Redis key marking that the PDS refused the password OpenMeet holds for
 * this account (see PdsSessionService.createFreshCustodialSession).
 */
export function signedOutMarkKey(tenantId: string, did: string): string {
  return `pds:signed-out:${tenantId}:${did}`;
}

/**
 * Unified service for obtaining authenticated AT Protocol sessions.
 *
 * Handles three user types:
 * 1. **Custodial** (isCustodial=true, has pdsCredentials):
 *    Decrypt credentials -> create session -> cache in Redis
 *
 * 2. **OAuth/Bluesky** (isCustodial=false):
 *    Delegate to BlueskyService.resumeSession()
 *
 * 3. **Orphan** (isCustodial=true, pdsCredentials=null):
 *    Return null (account needs password reset)
 *
 * @example
 * ```typescript
 * const result = await pdsSessionService.getSessionForUser(tenantId, userUlid);
 * if (result) {
 *   // Use result.agent to make AT Protocol calls
 *   await result.agent.com.atproto.repo.createRecord(...);
 * }
 * ```
 */
@Injectable({ scope: Scope.REQUEST, durable: true })
export class PdsSessionService {
  private readonly logger = new Logger(PdsSessionService.name);

  constructor(
    @Inject(REQUEST) private readonly request: any,
    private readonly userAtprotoIdentityService: UserAtprotoIdentityService,
    private readonly pdsCredentialService: PdsCredentialService,
    private readonly pdsAccountService: PdsAccountService,
    @Inject(forwardRef(() => BlueskyService))
    private readonly blueskyService: BlueskyService,
    private readonly elastiCacheService: ElastiCacheService,
  ) {}

  /**
   * Get an authenticated session for a user by their ULID.
   *
   * @param tenantId - The tenant ID
   * @param userUlid - The user's ULID
   * @returns SessionResult if successful, null if no session available
   */
  async getSessionForUser(
    tenantId: string,
    userUlid: string,
    options?: SessionLookupOptions,
  ): Promise<SessionResult | null> {
    // Look up the user's AT Protocol identity
    const identity = await this.userAtprotoIdentityService.findByUserUlid(
      tenantId,
      userUlid,
    );

    if (!identity) {
      this.logger.debug(`No AT Protocol identity found for user ${userUlid}`);
      return null;
    }

    return this.getSessionForIdentity(tenantId, identity, options);
  }

  /**
   * The DID of the user's AT Protocol identity now, or null if they have none.
   */
  async currentDidForUser(
    tenantId: string,
    userUlid: string,
  ): Promise<string | null> {
    const identity = await this.userAtprotoIdentityService.findByUserUlid(
      tenantId,
      userUlid,
    );
    return identity?.did ?? null;
  }

  /**
   * Get an authenticated session for a user by their DID.
   *
   * @param tenantId - The tenant ID
   * @param did - The user's DID
   * @returns SessionResult if successful, null if no session available
   */
  async getSessionForDid(
    tenantId: string,
    did: string,
  ): Promise<SessionResult | null> {
    // Look up the user's AT Protocol identity by DID
    const identity = await this.userAtprotoIdentityService.findByDid(
      tenantId,
      did,
    );

    if (!identity) {
      this.logger.debug(`No AT Protocol identity found for DID ${did}`);
      return null;
    }

    return this.getSessionForIdentity(tenantId, identity);
  }

  /**
   * Before saving an action that will write a record for this person, when
   * OpenMeet holds their password: the session to write it with, and whether
   * the PDS refused that password. Null when OpenMeet does not hold the
   * account. No session and not refused is a passing error, such as the PDS
   * being down (the action goes ahead, as before).
   */
  async checkHeldAccountSession(
    tenantId: string,
    userUlid: string,
  ): Promise<HeldAccountSession | null> {
    const identity = await this.userAtprotoIdentityService.findByUserUlid(
      tenantId,
      userUlid,
    );
    if (!identity?.isCustodial || !identity.pdsCredentials) {
      return null;
    }
    const result: HeldAccountSession = { session: null, refused: false };
    result.session = await this.getSessionForIdentity(tenantId, identity, {
      onPasswordRefused: () => {
        result.refused = true;
      },
    });
    return result;
  }

  /**
   * Invalidate a cached session for a DID.
   *
   * Call this when you know a session is invalid (e.g., after password change)
   * to force a fresh session on the next request.
   *
   * @param tenantId - The tenant ID
   * @param did - The user's DID
   */
  async invalidateSession(tenantId: string, did: string): Promise<void> {
    const cacheKey = this.getCacheKey(tenantId, did);
    await this.elastiCacheService.del(cacheKey);
    this.logger.debug(`Invalidated cached session for DID ${did}`);
  }

  /**
   * Disconnect (logout) a user's AT Protocol session.
   *
   * For OAuth users: revokes the OAuth session.
   * For custodial users: creates a session then deletes it on the PDS.
   * Always invalidates the cached session in Redis.
   *
   * @param tenantId - The tenant ID
   * @param userUlid - The user's ULID
   * @returns Success result with message
   * @throws NotFoundException if no AT Protocol identity found
   */
  async disconnectSession(
    tenantId: string,
    userUlid: string,
  ): Promise<{ success: boolean; message: string }> {
    const identity = await this.userAtprotoIdentityService.findByUserUlid(
      tenantId,
      userUlid,
    );
    if (!identity) {
      throw new NotFoundException('No AT Protocol identity found');
    }

    if (!identity.isCustodial) {
      // OAuth: revoke via the BlueskyService
      try {
        await this.blueskyService.revokeOAuthSession(tenantId, identity.did);
      } catch (error) {
        this.logger.warn(
          `Failed to revoke OAuth session for ${identity.did}: ${error.message}`,
        );
      }
    } else if (identity.pdsCredentials) {
      // Custodial: create a session then delete it on the PDS
      try {
        const password = this.pdsCredentialService.decrypt(
          identity.pdsCredentials,
        );
        const session = await this.pdsAccountService.createSession(
          identity.did,
          password,
        );
        await this.pdsAccountService.deleteSession(
          identity.pdsUrl,
          session.refreshJwt,
        );
      } catch (error) {
        this.logger.warn(
          `Failed to delete custodial session for ${identity.did}: ${error.message}`,
        );
      }
    }

    // Always invalidate the cached session
    await this.invalidateSession(tenantId, identity.did);

    return {
      success: true,
      message:
        'AT Protocol session disconnected. You can reconnect from Settings.',
    };
  }

  /**
   * Get session for an identity entity.
   * Internal method that handles the three user types.
   */
  private async getSessionForIdentity(
    tenantId: string,
    identity: {
      id: number;
      did: string;
      handle: string | null;
      pdsUrl: string;
      pdsCredentials: string | null;
      isCustodial: boolean;
      takeOwnershipStatus: TakeOwnershipStatus | null;
    },
    options?: SessionLookupOptions,
  ): Promise<SessionResult | null> {
    // Case 1: OAuth user (non-custodial) - delegate to BlueskyService
    if (!identity.isCustodial) {
      return this.handleOAuthSession(tenantId, identity.did);
    }

    // Case 2: Orphan account (custodial but no credentials)
    if (!identity.pdsCredentials) {
      this.logger.debug(
        `Orphan account detected for DID ${identity.did} - no credentials available`,
      );
      return null;
    }

    // Case 3: Custodial account with credentials
    // TypeScript knows pdsCredentials is not null at this point
    return this.handleCustodialSession(
      tenantId,
      {
        id: identity.id,
        did: identity.did,
        handle: identity.handle,
        pdsUrl: identity.pdsUrl,
        pdsCredentials: identity.pdsCredentials,
        takeOwnershipStatus: identity.takeOwnershipStatus,
      },
      options,
    );
  }

  /**
   * Handle OAuth session restoration via BlueskyService.
   *
   * @throws SessionUnavailableError if OAuth session cannot be restored
   */
  private async handleOAuthSession(
    tenantId: string,
    did: string,
  ): Promise<SessionResult> {
    try {
      const agent = await this.blueskyService.resumeSession(tenantId, did);

      return {
        agent,
        did,
        isCustodial: false,
        source: 'oauth',
      };
    } catch (error) {
      this.logger.warn(
        `OAuth session restoration failed for DID ${did}: ${error.message}`,
      );
      throw new SessionUnavailableError(
        'Your AT Protocol session has expired. Please link your AT Protocol account again to continue publishing.',
        true,
        did,
      );
    }
  }

  /**
   * Handle custodial session creation with caching.
   */
  private async handleCustodialSession(
    tenantId: string,
    identity: {
      id: number;
      did: string;
      handle: string | null;
      pdsUrl: string;
      pdsCredentials: string;
      takeOwnershipStatus: TakeOwnershipStatus | null;
    },
    options?: SessionLookupOptions,
  ): Promise<SessionResult | null> {
    const cacheKey = this.getCacheKey(tenantId, identity.did);

    // Check cache first
    const cachedSession =
      await this.elastiCacheService.get<CreateSessionResponse>(cacheKey);

    if (cachedSession) {
      this.logger.debug(`Cache hit for session ${identity.did}`);

      try {
        const agent = await this.createAgentFromSession(
          identity.pdsUrl,
          cachedSession,
        );

        return {
          agent,
          did: identity.did,
          isCustodial: true,
          source: 'cache',
        };
      } catch (error) {
        // Cache might be stale, continue to create fresh session
        this.logger.warn(
          `Failed to restore cached session for ${identity.did}, creating fresh: ${error.message}`,
        );
      }
    }

    // No cache hit or stale cache - create fresh session
    return this.createFreshCustodialSession(tenantId, identity, options);
  }

  /**
   * Create a fresh custodial session by decrypting credentials and logging in.
   */
  private async createFreshCustodialSession(
    tenantId: string,
    identity: {
      id: number;
      did: string;
      handle: string | null;
      pdsUrl: string;
      pdsCredentials: string;
      takeOwnershipStatus: TakeOwnershipStatus | null;
    },
    options?: SessionLookupOptions,
  ): Promise<SessionResult | null> {
    try {
      // Decrypt the credentials
      const password = this.pdsCredentialService.decrypt(
        identity.pdsCredentials,
      );

      // Create session with PDS
      let session: CreateSessionResponse;
      try {
        session = await this.pdsAccountService.createSession(
          identity.did,
          password,
        );
      } catch (error) {
        // A 401 here MAY mean the user reset the PDS password themselves
        // (take-ownership step 1) and custody was never ended. But a 401
        // alone is ambiguous: the PDS returns the identical 401 for unknown
        // accounts to prevent enumeration, so wrong PDS URL, incomplete PDS
        // restore, or a deleted account all look the same. Only identities
        // whose marker shows the PDS actually saw a reset may have custody
        // ended here — completeOrphanedTakeOwnership checks the marker.
        // Strictly 401 only: network errors and 5xx never qualify.
        if (error instanceof PdsApiError && error.statusCode === 401) {
          await this.completeOrphanedTakeOwnership(tenantId, identity.did);
        }
        // The PDS refused the password itself, and no take-over through
        // OpenMeet explains it: the person changed it (or turned on email
        // sign-in codes) outside OpenMeet. Tell the caller, so a write that
        // needs a record is refused, and mark them signed out, so /auth/me
        // says so. The password is kept: a later login that works clears
        // the mark.
        if (
          isStoredPasswordRefused(error) &&
          identity.takeOwnershipStatus === null
        ) {
          options?.onPasswordRefused?.();
          await this.elastiCacheService.set(
            signedOutMarkKey(tenantId, identity.did),
            new Date().toISOString(),
            SIGNED_OUT_MARK_TTL_SECONDS,
          );
          this.logger.warn(
            `PDS refused the stored password for DID ${identity.did} (${(error as PdsApiError).atError}); marked signed out, password kept`,
            { tenantId },
          );
        }
        throw error;
      }

      // The stored password works: OpenMeet can act for this person again.
      await this.elastiCacheService.del(
        signedOutMarkKey(tenantId, identity.did),
      );

      // The stored credentials just authenticated, which is proof that no
      // password reset had committed when this identity was read. Sweep
      // away a leftover marker from a reset attempt that was prepared but
      // never confirmed ('pending') or whose outcome was lost ('ambiguous')
      // — without this, a stale marker would linger indefinitely. The
      // compare-and-set only clears the exact state that was read: if the
      // marker advanced while this login was in flight (e.g. the reset
      // confirmed meanwhile), the proof predates the change and the
      // stronger marker survives. 'confirmed' is never swept: the PDS
      // acknowledged that reset, so a still-working old password is an
      // anomaly to investigate, not proof.
      if (
        identity.takeOwnershipStatus === 'pending' ||
        identity.takeOwnershipStatus === 'ambiguous'
      ) {
        try {
          const swept =
            await this.userAtprotoIdentityService.transitionTakeOwnershipStatus(
              tenantId,
              identity.id,
              [identity.takeOwnershipStatus],
              null,
            );
          if (swept) {
            this.logger.log(
              `Cleared stale '${identity.takeOwnershipStatus}' take-ownership marker for DID ${identity.did}: stored credentials still authenticate`,
              { tenantId },
            );
          } else {
            this.logger.warn(
              `Take-ownership marker for DID ${identity.did} advanced past '${identity.takeOwnershipStatus}' during login; keeping the stronger state`,
              { tenantId },
            );
          }
        } catch (sweepError) {
          this.logger.warn(
            `Failed to clear stale take-ownership marker for DID ${identity.did}`,
            { tenantId, error: sweepError.message },
          );
        }
      } else if (identity.takeOwnershipStatus === 'confirmed') {
        this.logger.error(
          `Stored credentials for DID ${identity.did} still authenticate despite a 'confirmed' password reset — possible PDS restore from backup; leaving the marker`,
          { tenantId },
        );
      }

      // Cache the session
      const cacheKey = this.getCacheKey(tenantId, identity.did);
      await this.elastiCacheService.set(
        cacheKey,
        session,
        SESSION_CACHE_TTL_SECONDS,
      );

      // Create and return agent
      const agent = await this.createAgentFromSession(identity.pdsUrl, session);

      return {
        agent,
        did: identity.did,
        isCustodial: true,
        source: 'fresh',
      };
    } catch (error) {
      this.logger.error(
        `Failed to create custodial session for DID ${identity.did}`,
        { tenantId, error: error.message },
      );
      return null;
    }
  }

  /**
   * Finish a take-ownership handoff that was recorded but never completed:
   * clear the stale credentials, mark the identity non-custodial, and drop
   * any cached session.
   *
   * Guarded by the takeOwnershipStatus marker: only 'confirmed' — the PDS
   * acknowledged a reset but custody was never flipped — authorizes this
   * destructive repair. 'pending' records intent only, and even 'ambiguous'
   * includes "the request never reached the PDS", so a 401 against either
   * could still be systemic (wrong PDS URL, incomplete restore);
   * 'ambiguous' is logged for reconciliation instead. Identities without a
   * qualifying marker are left untouched no matter what the PDS said — a
   * 401 without recorded provenance is not evidence of a handoff.
   *
   * Never throws: repair failure must not mask the original session error.
   */
  private async completeOrphanedTakeOwnership(
    tenantId: string,
    did: string,
  ): Promise<void> {
    try {
      const identity = await this.userAtprotoIdentityService.findByDid(
        tenantId,
        did,
      );
      if (!identity || !identity.isCustodial) {
        return;
      }
      if (identity.takeOwnershipStatus === 'ambiguous') {
        // Ambiguity includes "the reset request never reached the PDS", so
        // this 401 could still be systemic (wrong PDS URL, incomplete
        // restore) rather than proof of a committed reset. Destroying
        // credentials needs certainty; flag for reconciliation instead.
        this.logger.error(
          `Custodial login 401 for DID ${did} with an 'ambiguous' take-ownership marker; not auto-repairing — needs reconciliation (the reset may have committed, or the 401 may be systemic)`,
          { tenantId },
        );
        return;
      }
      if (identity.takeOwnershipStatus !== 'confirmed') {
        return;
      }

      await this.userAtprotoIdentityService.update(tenantId, identity.id, {
        pdsCredentials: null,
        isCustodial: false,
        takeOwnershipStatus: null,
      });
      await this.invalidateSession(tenantId, did);

      this.logger.warn(
        `Completed orphaned take-ownership for DID ${did}: stored credentials were stale, account is now non-custodial`,
        { tenantId },
      );
    } catch (repairError) {
      this.logger.error(
        `Failed to repair orphaned custodial identity for DID ${did}`,
        { tenantId, error: repairError.message },
      );
    }
  }

  /**
   * Create an Agent instance from a session response.
   *
   * Uses CredentialSession to properly restore the session state.
   * The CredentialSession handles token refresh and session management.
   */
  private async createAgentFromSession(
    pdsUrl: string,
    session: CreateSessionResponse,
  ): Promise<Agent> {
    // Create a CredentialSession pointing to the PDS URL
    const credentialSession = new CredentialSession(new URL(pdsUrl));

    // Resume the session with the stored credentials
    // active: true is required by AtpSessionData interface
    await credentialSession.resumeSession({
      did: session.did,
      handle: session.handle,
      accessJwt: session.accessJwt,
      refreshJwt: session.refreshJwt,
      active: true,
    });

    // Create and return an Agent using the authenticated session
    return new Agent(credentialSession);
  }

  /**
   * Generate the Redis cache key for a session.
   */
  private getCacheKey(tenantId: string, did: string): string {
    return `pds:session:${tenantId}:${did}`;
  }
}
