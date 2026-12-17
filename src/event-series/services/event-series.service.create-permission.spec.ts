import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { EventSeriesService } from './event-series.service';
import { RecurrencePatternService } from './recurrence-pattern.service';
import { EventManagementService } from '../../event/services/event-management.service';
import { EventQueryService } from '../../event/services/event-query.service';
import { TenantConnectionService } from '../../tenant/tenant.service';
import { GroupMemberService } from '../../group-member/group-member.service';
import { EventSeriesEntity } from '../infrastructure/persistence/relational/entities/event-series.entity';
import { EventEntity } from '../../event/infrastructure/persistence/relational/entities/event.entity';
import { EventAttendeesEntity } from '../../event-attendee/infrastructure/persistence/relational/entities/event-attendee.entity';

/**
 * Permissions when creating an event series.
 *
 * A series is created from an event by someone who may manage that event: its
 * owner, an attendee holding MANAGE_EVENT, or a member holding MANAGE_EVENTS in
 * the event's group (the same rule as editing the event). A series attached to
 * a group also needs CREATE_EVENT (or MANAGE_EVENTS) in that group. Otherwise
 * the request is refused with 403 Forbidden, before anything is written.
 *
 * Exercises the REAL service (event-series.service.spec.ts auto-mocks it).
 */
describe('EventSeriesService — create permissions', () => {
  let service: EventSeriesService;
  let module: TestingModule;

  const OWNER_ID = 100;
  const OTHER_ID = 200;
  const TEMPLATE_GROUP = { id: 5, slug: 'template-group' };
  const OTHER_GROUP_ID = 77;
  const RULE = { frequency: 'WEEKLY', interval: 1 };

  let templateEvent: any;
  let eventRepo: any;
  let seriesRepo: any;
  let attendeeRepo: any;
  let transaction: jest.Mock;
  let mockEventQueryService: { findEventBySlug: jest.Mock };
  let mockGroupMemberService: { findGroupMemberByUserId: jest.Mock };

  const memberWith = (perms: string[]) => ({
    groupRole: { groupPermissions: perms.map((name) => ({ name })) },
  });

  // Group lookups return a member only for the group ids in `byGroup`.
  const membersIn = (byGroup: Record<number, string[]>) =>
    mockGroupMemberService.findGroupMemberByUserId.mockImplementation(
      (groupId: number) =>
        Promise.resolve(byGroup[groupId] ? memberWith(byGroup[groupId]) : null),
    );

  const attendeeWith = (perms: string[]) => ({
    role: { permissions: perms.map((name) => ({ name })) },
  });

  const createDto = (extra: Record<string, unknown> = {}) =>
    ({
      name: 'A series',
      templateEventSlug: 'the-event',
      recurrenceRule: RULE,
      ...extra,
    }) as any;

  const fromEventDto = () => ({ recurrenceRule: RULE }) as any;

  beforeEach(async () => {
    templateEvent = {
      id: 10,
      slug: 'the-event',
      name: 'The Event',
      description: 'About the event',
      user: { id: OWNER_ID },
      group: null,
      visibility: 'public',
    };

    eventRepo = {
      findOne: jest.fn().mockImplementation(() => ({ ...templateEvent })),
      save: jest.fn().mockImplementation((e) => e),
    };
    seriesRepo = {
      create: jest.fn().mockImplementation((e) => e),
      save: jest.fn().mockImplementation((e) => ({ id: 1, ...e })),
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 1, slug: 'the-event-series' } as any),
    };
    attendeeRepo = { findOne: jest.fn().mockResolvedValue(null) };

    const manager = {
      getRepository: (entity: unknown) =>
        entity === EventEntity ? eventRepo : seriesRepo,
    };
    transaction = jest.fn().mockImplementation((cb) => cb(manager));
    const dataSource = {
      transaction,
      getRepository: (entity: unknown) => {
        if (entity === EventAttendeesEntity) return attendeeRepo;
        if (entity === EventEntity) return eventRepo;
        if (entity === EventSeriesEntity) return seriesRepo;
        return {};
      },
    };

    mockEventQueryService = {
      findEventBySlug: jest.fn().mockImplementation(() =>
        Promise.resolve({
          ...templateEvent,
          seriesSlug: eventRepo.save.mock.calls.length
            ? 'the-event-series'
            : templateEvent.seriesSlug,
        }),
      ),
    };
    mockGroupMemberService = { findGroupMemberByUserId: jest.fn() };
    mockGroupMemberService.findGroupMemberByUserId.mockResolvedValue(null);

    module = await Test.createTestingModule({
      providers: [
        EventSeriesService,
        {
          provide: RecurrencePatternService,
          useValue: { validateRecurrenceRule: jest.fn().mockReturnValue(true) },
        },
        {
          provide: EventManagementService,
          useValue: { update: jest.fn(), remove: jest.fn() },
        },
        { provide: EventQueryService, useValue: mockEventQueryService },
        { provide: REQUEST, useValue: { tenantId: 'test-tenant' } },
        {
          provide: TenantConnectionService,
          useValue: {
            getTenantConnection: jest.fn().mockResolvedValue(dataSource),
          },
        },
        { provide: GroupMemberService, useValue: mockGroupMemberService },
      ],
    }).compile();

    service = await module.resolve<EventSeriesService>(EventSeriesService);
  });

  afterEach(async () => {
    if (module) {
      await module.close();
    }
    jest.restoreAllMocks();
  });

  const expectNothingWritten = () => {
    expect(transaction).not.toHaveBeenCalled();
    expect(eventRepo.save).not.toHaveBeenCalled();
    expect(seriesRepo.save).not.toHaveBeenCalled();
  };

  describe('create() with a template event slug', () => {
    it('should allow the owner of the event', async () => {
      await expect(
        service.create(createDto(), OWNER_ID),
      ).resolves.toBeDefined();
      expect(seriesRepo.save).toHaveBeenCalled();
      expect(eventRepo.save).toHaveBeenCalled();
    });

    it('should reject a user who cannot manage the event', async () => {
      await expect(service.create(createDto(), OTHER_ID)).rejects.toThrow(
        ForbiddenException,
      );
      expectNothingWritten();
    });

    it('should reject a user who only attends the event with a view-only role', async () => {
      attendeeRepo.findOne.mockResolvedValue(attendeeWith(['VIEW_EVENT']));
      await expect(service.create(createDto(), OTHER_ID)).rejects.toThrow(
        ForbiddenException,
      );
      expect(attendeeRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { event: { id: templateEvent.id }, user: { id: OTHER_ID } },
        }),
      );
      expectNothingWritten();
    });

    it('should allow an attendee whose role holds MANAGE_EVENT', async () => {
      attendeeRepo.findOne.mockResolvedValue(attendeeWith(['MANAGE_EVENT']));
      await expect(
        service.create(createDto(), OTHER_ID),
      ).resolves.toBeDefined();
      expect(attendeeRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { event: { id: templateEvent.id }, user: { id: OTHER_ID } },
        }),
      );
      expect(seriesRepo.save).toHaveBeenCalled();
    });

    it('should allow a holder of MANAGE_EVENTS in the group of the event', async () => {
      templateEvent.group = TEMPLATE_GROUP;
      membersIn({ [TEMPLATE_GROUP.id]: ['MANAGE_EVENTS'] });
      await expect(
        service.create(createDto(), OTHER_ID),
      ).resolves.toBeDefined();
      expect(
        mockGroupMemberService.findGroupMemberByUserId,
      ).toHaveBeenCalledWith(TEMPLATE_GROUP.id, OTHER_ID);
      expect(seriesRepo.save).toHaveBeenCalled();
    });

    it('should reject a group member who lacks MANAGE_EVENTS', async () => {
      templateEvent.group = TEMPLATE_GROUP;
      membersIn({ [TEMPLATE_GROUP.id]: ['CREATE_EVENT'] });
      await expect(service.create(createDto(), OTHER_ID)).rejects.toThrow(
        ForbiddenException,
      );
      expectNothingWritten();
    });

    it('should check permissions before returning an existing series', async () => {
      templateEvent.seriesSlug = 'existing-series';
      const findBySlug = jest
        .spyOn(service, 'findBySlug')
        .mockResolvedValue({ id: 9, slug: 'existing-series' } as any);
      await expect(service.create(createDto(), OTHER_ID)).rejects.toThrow(
        ForbiddenException,
      );
      expect(findBySlug).not.toHaveBeenCalled();
      expectNothingWritten();
    });

    it('should return the existing series to a user who can manage the event', async () => {
      templateEvent.seriesSlug = 'existing-series';
      jest
        .spyOn(service, 'findBySlug')
        .mockResolvedValue({ id: 9, slug: 'existing-series' } as any);
      await expect(service.create(createDto(), OWNER_ID)).resolves.toEqual(
        expect.objectContaining({ slug: 'existing-series' }),
      );
    });
  });

  describe('create() with a group id', () => {
    it('should reject an event owner who is not a member of that group', async () => {
      await expect(
        service.create(createDto({ groupId: OTHER_GROUP_ID }), OWNER_ID),
      ).rejects.toThrow(ForbiddenException);
      expect(
        mockGroupMemberService.findGroupMemberByUserId,
      ).toHaveBeenCalledWith(OTHER_GROUP_ID, OWNER_ID);
      expectNothingWritten();
    });

    it('should reject a group member who cannot create events in that group', async () => {
      membersIn({ [OTHER_GROUP_ID]: ['MESSAGE_DISCUSSION'] });
      await expect(
        service.create(createDto({ groupId: OTHER_GROUP_ID }), OWNER_ID),
      ).rejects.toThrow(ForbiddenException);
      expectNothingWritten();
    });

    it('should allow a group member who holds CREATE_EVENT', async () => {
      membersIn({ [OTHER_GROUP_ID]: ['CREATE_EVENT'] });
      await expect(
        service.create(createDto({ groupId: OTHER_GROUP_ID }), OWNER_ID),
      ).resolves.toBeDefined();
      expect(seriesRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ group: { id: OTHER_GROUP_ID } }),
      );
    });

    it('should allow a group member who holds MANAGE_EVENTS', async () => {
      membersIn({ [OTHER_GROUP_ID]: ['MANAGE_EVENTS'] });
      await expect(
        service.create(createDto({ groupId: OTHER_GROUP_ID }), OWNER_ID),
      ).resolves.toBeDefined();
    });

    it('should reject a group member who cannot manage the template event', async () => {
      membersIn({ [OTHER_GROUP_ID]: ['CREATE_EVENT'] });
      await expect(
        service.create(createDto({ groupId: OTHER_GROUP_ID }), OTHER_ID),
      ).rejects.toThrow(ForbiddenException);
      expectNothingWritten();
    });

    it('should reject a member of a different group than the one given', async () => {
      membersIn({ [TEMPLATE_GROUP.id]: ['CREATE_EVENT', 'MANAGE_EVENTS'] });
      await expect(
        service.create(createDto({ groupId: OTHER_GROUP_ID }), OWNER_ID),
      ).rejects.toThrow(ForbiddenException);
      expectNothingWritten();
    });
  });

  describe('createFromExistingEvent() (event update with a recurrence rule)', () => {
    const update = (userId: number) =>
      service.createFromExistingEvent(
        'the-event',
        RULE,
        userId,
        undefined,
        undefined,
        'UTC',
        { generateOccurrences: false },
      );

    it('should allow the owner of the event', async () => {
      await expect(update(OWNER_ID)).resolves.toBeDefined();
      expect(seriesRepo.save).toHaveBeenCalled();
    });

    it('should reject a user who cannot manage the event', async () => {
      await expect(update(OTHER_ID)).rejects.toThrow(ForbiddenException);
      expectNothingWritten();
    });
  });

  describe('createSeriesFromEventDto()', () => {
    it('should allow the owner of the event', async () => {
      await expect(
        service.createSeriesFromEventDto('the-event', fromEventDto(), OWNER_ID),
      ).resolves.toBeDefined();
      expect(seriesRepo.save).toHaveBeenCalled();
    });

    it('should reject a user who cannot manage the event', async () => {
      await expect(
        service.createSeriesFromEventDto('the-event', fromEventDto(), OTHER_ID),
      ).rejects.toThrow(ForbiddenException);
      expectNothingWritten();
    });

    it('should allow an attendee whose role holds MANAGE_EVENT', async () => {
      attendeeRepo.findOne.mockResolvedValue(attendeeWith(['MANAGE_EVENT']));
      await expect(
        service.createSeriesFromEventDto('the-event', fromEventDto(), OTHER_ID),
      ).resolves.toBeDefined();
      expect(attendeeRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { event: { id: templateEvent.id }, user: { id: OTHER_ID } },
        }),
      );
    });

    it('should allow a holder of MANAGE_EVENTS in the group of the event', async () => {
      templateEvent.group = TEMPLATE_GROUP;
      membersIn({ [TEMPLATE_GROUP.id]: ['MANAGE_EVENTS'] });
      await expect(
        service.createSeriesFromEventDto('the-event', fromEventDto(), OTHER_ID),
      ).resolves.toBeDefined();
      expect(
        mockGroupMemberService.findGroupMemberByUserId,
      ).toHaveBeenCalledWith(TEMPLATE_GROUP.id, OTHER_ID);
    });
  });
});
