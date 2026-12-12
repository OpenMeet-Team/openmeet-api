import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Agent } from '@atproto/api';
import { AtprotoPublisherService } from './atproto-publisher.service';
import { PdsSessionService, SessionResult } from '../pds/pds-session.service';
import { BlueskyService } from '../bluesky/bluesky.service';
import { BlueskyRsvpService } from '../bluesky/bluesky-rsvp.service';
import { AtprotoIdentityService } from '../atproto-identity/atproto-identity.service';
import { TenantConnectionService } from '../tenant/tenant.service';
import { EventEntity } from '../event/infrastructure/persistence/relational/entities/event.entity';
import { EventAttendeesEntity } from '../event-attendee/infrastructure/persistence/relational/entities/event-attendee.entity';
import { UserEntity } from '../user/infrastructure/persistence/relational/entities/user.entity';
import { GroupEntity } from '../group/infrastructure/persistence/relational/entities/group.entity';
import {
  EventAttendeeStatus,
  EventStatus,
  EventVisibility,
  GroupVisibility,
} from '../core/constants/constant';
import { PUBLISH_RULE_V2_ENV } from './atproto-publish-rule';

const ORGANIZER_DID = 'did:plc:organizer';
const ATTENDEE_DID = 'did:plc:attendee';
const EVENT_URI = `at://${ORGANIZER_DID}/community.lexicon.calendar.event/rkey-event`;
const RSVP_URI = `at://${ATTENDEE_DID}/community.lexicon.calendar.rsvp/rkey-rsvp`;

function makeEvent(overrides: Partial<EventEntity> = {}): EventEntity {
  const event = new EventEntity();
  Object.assign(event, {
    id: 10,
    slug: 'meetup-abc',
    name: 'Meetup',
    status: EventStatus.Published,
    visibility: EventVisibility.Public,
    requireGroupMembership: false,
    sourceType: null,
    sourceId: null,
    sourceData: null,
    atprotoUri: null,
    atprotoRkey: null,
    atprotoSyncedAt: null,
    group: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
    startDate: new Date('2027-01-01T10:00:00Z'),
    user: { id: 1, ulid: 'organizer-ulid', slug: 'org' } as UserEntity,
    ...overrides,
  });
  return event;
}

function publishedPrivateEvent(overrides: Partial<EventEntity> = {}) {
  return makeEvent({
    visibility: EventVisibility.Private,
    atprotoUri: EVENT_URI,
    atprotoRkey: 'rkey-event',
    atprotoSyncedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  });
}

function session(did: string): SessionResult {
  return {
    agent: {
      com: {
        atproto: { repo: { deleteRecord: jest.fn(), putRecord: jest.fn() } },
      },
    } as unknown as Agent,
    did,
    isCustodial: true,
    source: 'fresh',
  };
}

describe('AtprotoPublisherService, publish rule v2', () => {
  let service: AtprotoPublisherService;
  let pdsSessionService: { getSessionForUser: jest.Mock };
  let blueskyService: {
    createEventRecord: jest.Mock;
    deleteEventRecord: jest.Mock;
  };
  let blueskyRsvpService: { createRsvp: jest.Mock };
  let unpublishCounter: { inc: jest.Mock };
  let eventEmitter: { emit: jest.Mock };

  // Repositories behind the tenant connection
  let updateSet: jest.Mock;
  let updateBuilder: Record<string, jest.Mock>;
  let eventRepo: Record<string, jest.Mock | unknown>;
  let attendeeRepo: Record<string, jest.Mock | unknown>;
  let userRepo: { count: jest.Mock };
  let groupRepo: { findOne: jest.Mock };

  const tenantId = 't1';
  const originalSwitch = process.env[PUBLISH_RULE_V2_ENV];

  beforeEach(async () => {
    process.env[PUBLISH_RULE_V2_ENV] = 'true';

    updateSet = jest.fn().mockReturnThis();
    updateBuilder = {
      update: jest.fn().mockReturnThis(),
      set: updateSet,
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue(undefined),
    };
    eventRepo = {
      target: EventEntity,
      createQueryBuilder: jest.fn(() => updateBuilder),
      count: jest.fn().mockResolvedValue(0),
      findOne: jest.fn(),
      remove: jest.fn(),
      softRemove: jest.fn(),
      delete: jest.fn(),
      save: jest.fn(),
    };
    attendeeRepo = {
      target: EventAttendeesEntity,
      createQueryBuilder: jest.fn(() => updateBuilder),
      find: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      save: jest.fn(),
    };
    userRepo = { count: jest.fn().mockResolvedValue(0) };
    groupRepo = { findOne: jest.fn() };

    const connection = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === EventEntity) return eventRepo;
        if (entity === EventAttendeesEntity) return attendeeRepo;
        if (entity === UserEntity) return userRepo;
        if (entity === GroupEntity) return groupRepo;
        throw new Error('unexpected repository');
      }),
    };

    pdsSessionService = { getSessionForUser: jest.fn() };
    blueskyService = {
      createEventRecord: jest.fn().mockResolvedValue({
        rkey: 'rkey-new',
        cid: 'cid-new',
      }),
      deleteEventRecord: jest.fn().mockResolvedValue({ success: true }),
    };
    blueskyRsvpService = { createRsvp: jest.fn() };
    unpublishCounter = { inc: jest.fn() };
    eventEmitter = { emit: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AtprotoPublisherService,
        { provide: PdsSessionService, useValue: pdsSessionService },
        { provide: BlueskyService, useValue: blueskyService },
        { provide: BlueskyRsvpService, useValue: blueskyRsvpService },
        {
          provide: AtprotoIdentityService,
          useValue: {
            ensureIdentityForUser: jest
              .fn()
              .mockResolvedValue({ did: ORGANIZER_DID }),
          },
        },
        {
          provide: TenantConnectionService,
          useValue: {
            getTenantConnection: jest.fn().mockResolvedValue(connection),
          },
        },
        {
          provide: 'PROM_METRIC_ATPROTO_UNPUBLISH_TOTAL',
          useValue: unpublishCounter,
        },
        // Not a dependency of the publisher. Provided so the test can prove the
        // take-down never reaches the event emitter that drives cancellation emails.
        { provide: EventEmitter2, useValue: eventEmitter },
      ],
    }).compile();

    service = module.get(AtprotoPublisherService);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    if (originalSwitch === undefined) delete process.env[PUBLISH_RULE_V2_ENV];
    else process.env[PUBLISH_RULE_V2_ENV] = originalSwitch;
    jest.clearAllMocks();
  });

  describe('which events publish', () => {
    it('should skip a members-only event, without touching the PDS', async () => {
      const result = await service.publishEvent(
        makeEvent({ requireGroupMembership: true }),
        tenantId,
      );
      expect(result.action).toBe('skipped');
      expect(pdsSessionService.getSessionForUser).not.toHaveBeenCalled();
      expect(blueskyService.createEventRecord).not.toHaveBeenCalled();
    });

    it.each([GroupVisibility.Private, GroupVisibility.Unlisted])(
      'should skip a public event in a %s group',
      async (visibility) => {
        const result = await service.publishEvent(
          makeEvent({ group: { id: 3, visibility } as GroupEntity }),
          tenantId,
        );
        expect(result.action).toBe('skipped');
        expect(blueskyService.createEventRecord).not.toHaveBeenCalled();
      },
    );

    it('should load the group when only its id is known, and fail closed if it is missing', async () => {
      groupRepo.findOne.mockResolvedValue(null);
      const result = await service.publishEvent(
        makeEvent({ group: { id: 3 } as GroupEntity }),
        tenantId,
      );
      expect(groupRepo.findOne).toHaveBeenCalledWith({ where: { id: 3 } });
      expect(result.action).toBe('skipped');
      expect(blueskyService.createEventRecord).not.toHaveBeenCalled();
    });

    it('should still publish a public event in a public group', async () => {
      pdsSessionService.getSessionForUser.mockResolvedValue(
        session(ORGANIZER_DID),
      );
      await service.publishEvent(
        makeEvent({
          group: { id: 3, visibility: GroupVisibility.Public } as GroupEntity,
        }),
        tenantId,
      );
      expect(blueskyService.createEventRecord).toHaveBeenCalled();
    });

    it('should skip an RSVP to a members-only event', async () => {
      const attendee = new EventAttendeesEntity();
      Object.assign(attendee, {
        id: 5,
        status: EventAttendeeStatus.Confirmed,
        user: { ulid: 'attendee-ulid' },
        event: makeEvent({
          requireGroupMembership: true,
          atprotoUri: EVENT_URI,
        }),
      });
      const result = await service.publishRsvp(attendee, tenantId);
      expect(result.action).toBe('skipped');
      expect(blueskyRsvpService.createRsvp).not.toHaveBeenCalled();
    });
  });

  describe('take-down of an event that has a record and is no longer eligible', () => {
    it('should delete only the record, never through the normal delete path, so no cancellation email goes out', async () => {
      pdsSessionService.getSessionForUser.mockResolvedValue(
        session(ORGANIZER_DID),
      );

      const result = await service.publishEvent(
        publishedPrivateEvent(),
        tenantId,
      );

      expect(result.action).toBe('unpublished');
      // The record goes through the PDS record delete...
      expect(blueskyService.deleteEventRecord).toHaveBeenCalledTimes(1);
      // ...and nothing that deletes or cancels the OpenMeet event runs.
      expect(eventEmitter.emit).not.toHaveBeenCalled();
      expect(eventRepo.remove).not.toHaveBeenCalled();
      expect(eventRepo.softRemove).not.toHaveBeenCalled();
      expect(eventRepo.delete).not.toHaveBeenCalled();
      expect(eventRepo.save).not.toHaveBeenCalled();
      // The only write to the row clears its atproto fields: status and the
      // rest of the event stay as they are.
      expect(updateSet).toHaveBeenCalledWith({
        atprotoUri: null,
        atprotoRkey: null,
        atprotoCid: null,
        atprotoRecord: null,
        atprotoSyncedAt: null,
      });
      expect(unpublishCounter.inc).toHaveBeenCalledWith({
        reason: 'visibility',
        record: 'event',
        outcome: 'deleted',
      });
    });

    it('should take down a public event in a private group', async () => {
      pdsSessionService.getSessionForUser.mockResolvedValue(
        session(ORGANIZER_DID),
      );
      const result = await service.publishEvent(
        publishedPrivateEvent({
          visibility: EventVisibility.Public,
          group: { id: 3, visibility: GroupVisibility.Private } as GroupEntity,
        }),
        tenantId,
      );
      expect(result.action).toBe('unpublished');
      expect(unpublishCounter.inc).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'group_not_public',
          outcome: 'deleted',
        }),
      );
    });

    it('should delete an RSVP record when its delete echo is harmless', async () => {
      const attendeeSession = session(ATTENDEE_DID);
      pdsSessionService.getSessionForUser.mockImplementation(
        (_t: string, ulid: string) =>
          Promise.resolve(
            ulid === 'attendee-ulid' ? attendeeSession : session(ORGANIZER_DID),
          ),
      );
      (attendeeRepo.find as jest.Mock).mockResolvedValue([
        { id: 7, atprotoUri: RSVP_URI, user: { ulid: 'attendee-ulid' } },
      ]);

      await service.publishEvent(publishedPrivateEvent(), tenantId);

      expect(
        attendeeSession.agent.com.atproto.repo.deleteRecord,
      ).toHaveBeenCalledWith({
        repo: ATTENDEE_DID,
        collection: 'community.lexicon.calendar.rsvp',
        rkey: 'rkey-rsvp',
      });
      expect(unpublishCounter.inc).toHaveBeenCalledWith(
        expect.objectContaining({ record: 'rsvp', outcome: 'deleted' }),
      );
    });

    it("should keep an RSVP record whose delete echo would cancel the person's OpenMeet RSVPs (user found by DID)", async () => {
      const attendeeSession = session(ATTENDEE_DID);
      pdsSessionService.getSessionForUser.mockImplementation(
        (_t: string, ulid: string) =>
          Promise.resolve(
            ulid === 'attendee-ulid' ? attendeeSession : session(ORGANIZER_DID),
          ),
      );
      (attendeeRepo.find as jest.Mock).mockResolvedValue([
        { id: 7, atprotoUri: RSVP_URI, user: { ulid: 'attendee-ulid' } },
      ]);
      userRepo.count.mockResolvedValue(1);

      const result = await service.publishEvent(
        publishedPrivateEvent(),
        tenantId,
      );

      expect(userRepo.count).toHaveBeenCalledWith({
        where: { socialId: ATTENDEE_DID },
      });
      expect(
        attendeeSession.agent.com.atproto.repo.deleteRecord,
      ).not.toHaveBeenCalled();
      expect(unpublishCounter.inc).toHaveBeenCalledWith(
        expect.objectContaining({ record: 'rsvp', outcome: 'kept_echo_risk' }),
      );
      // The event record itself still comes down.
      expect(result.action).toBe('unpublished');
    });

    it('should keep an RSVP record when an attendee row carries it as its source', async () => {
      pdsSessionService.getSessionForUser.mockResolvedValue(
        session(ATTENDEE_DID),
      );
      (attendeeRepo.find as jest.Mock).mockResolvedValue([
        { id: 7, atprotoUri: RSVP_URI, user: { ulid: 'attendee-ulid' } },
      ]);
      (attendeeRepo.count as jest.Mock).mockResolvedValue(1);

      await service.publishEvent(publishedPrivateEvent(), tenantId);

      expect(attendeeRepo.count).toHaveBeenCalledWith({
        where: { sourceId: RSVP_URI },
      });
      expect(unpublishCounter.inc).toHaveBeenCalledWith(
        expect.objectContaining({ record: 'rsvp', outcome: 'kept_echo_risk' }),
      );
    });

    it('should keep the event record when an imported copy carries it (its delete echo would remove that row)', async () => {
      pdsSessionService.getSessionForUser.mockResolvedValue(
        session(ORGANIZER_DID),
      );
      (eventRepo.count as jest.Mock).mockResolvedValue(1);

      const result = await service.publishEvent(
        publishedPrivateEvent(),
        tenantId,
      );

      expect(eventRepo.count).toHaveBeenCalledWith({
        where: { sourceType: 'bluesky', sourceId: EVENT_URI },
      });
      expect(blueskyService.deleteEventRecord).not.toHaveBeenCalled();
      expect(result.action).toBe('skipped');
      // Marked synced so the scheduler stops re-selecting it.
      expect(updateSet).toHaveBeenCalledWith(
        expect.objectContaining({ atprotoSyncedAt: expect.any(Function) }),
      );
      expect(unpublishCounter.inc).toHaveBeenCalledWith(
        expect.objectContaining({ record: 'event', outcome: 'kept_echo_risk' }),
      );
    });

    it('should keep the record and mark the event synced when the organizer session is gone', async () => {
      pdsSessionService.getSessionForUser.mockResolvedValue(null);

      const result = await service.publishEvent(
        publishedPrivateEvent(),
        tenantId,
      );

      expect(result.action).toBe('error');
      expect(blueskyService.deleteEventRecord).not.toHaveBeenCalled();
      expect(updateSet).toHaveBeenCalledWith(
        expect.objectContaining({ atprotoSyncedAt: expect.any(Function) }),
      );
      expect(updateSet).not.toHaveBeenCalledWith(
        expect.objectContaining({ atprotoUri: null }),
      );
    });

    it("should refuse to delete from a repo that is not the organizer's", async () => {
      pdsSessionService.getSessionForUser.mockResolvedValue(
        session('did:plc:someone-else'),
      );
      const result = await service.publishEvent(
        publishedPrivateEvent(),
        tenantId,
      );
      expect(result.action).toBe('error');
      expect(blueskyService.deleteEventRecord).not.toHaveBeenCalled();
    });

    it('should refuse a record URI outside the standard event collection', async () => {
      pdsSessionService.getSessionForUser.mockResolvedValue(
        session(ORGANIZER_DID),
      );
      const result = await service.publishEvent(
        publishedPrivateEvent({
          atprotoUri: `at://${ORGANIZER_DID}/community.lexicon.calendar.eventdev/rkey-event`,
        }),
        tenantId,
      );
      expect(result.action).toBe('error');
      expect(blueskyService.deleteEventRecord).not.toHaveBeenCalled();
    });
  });

  describe('with the switch off', () => {
    beforeEach(() => {
      delete process.env[PUBLISH_RULE_V2_ENV];
    });

    it('should publish a members-only event as before', async () => {
      pdsSessionService.getSessionForUser.mockResolvedValue(
        session(ORGANIZER_DID),
      );
      await service.publishEvent(
        makeEvent({ requireGroupMembership: true }),
        tenantId,
      );
      expect(blueskyService.createEventRecord).toHaveBeenCalled();
    });

    it('should take nothing down: an ineligible event with a record is only skipped', async () => {
      const result = await service.publishEvent(
        publishedPrivateEvent(),
        tenantId,
      );
      expect(result.action).toBe('skipped');
      expect(blueskyService.deleteEventRecord).not.toHaveBeenCalled();
      expect(updateSet).not.toHaveBeenCalled();
    });
  });
});
