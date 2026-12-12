import { Test, TestingModule } from '@nestjs/testing';
import { ModuleRef } from '@nestjs/core';
import { AtprotoSyncScheduler } from './atproto-sync-scheduler';
import { TenantConnectionService } from '../tenant/tenant.service';
import { AtprotoPublisherService } from './atproto-publisher.service';
import { ElastiCacheService } from '../elasticache/elasticache.service';
import { EventEntity } from '../event/infrastructure/persistence/relational/entities/event.entity';
import { UserEntity } from '../user/infrastructure/persistence/relational/entities/user.entity';
import { EventStatus, EventVisibility } from '../core/constants/constant';
import { PUBLISH_RULE_V2_ENV } from './atproto-publish-rule';

// Helper to create a mock stale event
function createMockStaleEvent(
  overrides: Partial<EventEntity> = {},
): EventEntity {
  const event = new EventEntity();
  event.id = 1;
  event.slug = 'stale-event';
  event.name = 'Stale Event';
  event.status = EventStatus.Published;
  event.visibility = EventVisibility.Public;
  event.sourceType = null;
  event.atprotoUri = 'at://did:plc:abc/community.lexicon.calendar.event/rkey1';
  event.atprotoRkey = 'rkey1';
  event.atprotoCid = 'cid-old';
  event.atprotoSyncedAt = new Date('2026-02-15T10:00:00Z');
  event.updatedAt = new Date('2026-02-15T12:00:00Z'); // Updated AFTER sync
  event.user = {
    id: 1,
    ulid: 'user-ulid-123',
    slug: 'test-user',
    email: 'test@example.com',
  } as UserEntity;

  Object.assign(event, overrides);
  return event;
}

describe('AtprotoSyncScheduler', () => {
  let scheduler: AtprotoSyncScheduler;
  let tenantConnectionService: jest.Mocked<TenantConnectionService>;
  let mockPublisherService: { publishEvent: jest.Mock };
  let mockModuleRef: { resolve: jest.Mock };
  let mockEventRepository: {
    createQueryBuilder: jest.Mock;
    update: jest.Mock;
    target: typeof EventEntity;
  };
  let mockQueryBuilder: Record<string, jest.Mock>;
  let mockUpdateQueryBuilder: Record<string, jest.Mock>;
  let mockElastiCacheService: { withLock: jest.Mock };

  beforeEach(async () => {
    // Set up SELECT query builder chain mock (called with alias 'event')
    mockQueryBuilder = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };

    // Set up UPDATE query builder chain mock (called with no arguments)
    mockUpdateQueryBuilder = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue(undefined),
    };

    mockEventRepository = {
      createQueryBuilder: jest.fn().mockImplementation((alias?: string) => {
        if (alias === 'event') {
          return mockQueryBuilder;
        }
        // No alias = update query builder
        return mockUpdateQueryBuilder;
      }),
      update: jest.fn().mockResolvedValue(undefined),
      target: EventEntity,
    };

    const mockTenantConnectionService = {
      getAllTenantIds: jest.fn().mockResolvedValue([]),
      getTenantConnection: jest.fn().mockResolvedValue({
        getRepository: jest.fn().mockReturnValue(mockEventRepository),
      }),
    };

    mockPublisherService = {
      publishEvent: jest.fn(),
    };

    mockModuleRef = {
      resolve: jest.fn().mockResolvedValue(mockPublisherService),
      registerRequestByContextId: jest.fn(),
    };

    // Default: withLock executes the callback (lock acquired)
    mockElastiCacheService = {
      withLock: jest.fn().mockImplementation((_key, fn, _ttl) => fn()),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AtprotoSyncScheduler,
        {
          provide: ModuleRef,
          useValue: mockModuleRef,
        },
        {
          provide: TenantConnectionService,
          useValue: mockTenantConnectionService,
        },
        {
          provide: ElastiCacheService,
          useValue: mockElastiCacheService,
        },
      ],
    }).compile();

    scheduler = module.get<AtprotoSyncScheduler>(AtprotoSyncScheduler);
    tenantConnectionService = module.get(TenantConnectionService);
  });

  describe('handlePendingSyncRetry', () => {
    it('should find events with updatedAt > atprotoSyncedAt and republish', async () => {
      const staleEvent = createMockStaleEvent();
      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([staleEvent]);

      mockPublisherService.publishEvent.mockResolvedValue({
        action: 'updated',
        atprotoUri:
          'at://did:plc:abc/community.lexicon.calendar.event/rkey-new',
        atprotoRkey: 'rkey-new',
        atprotoCid: 'cid-new',
      });

      await scheduler.handlePendingSyncRetry();

      // Verify ModuleRef.resolve was called to get a fresh publisher instance
      expect(mockModuleRef.resolve).toHaveBeenCalledWith(
        AtprotoPublisherService,
        expect.any(Object),
      );

      // Verify publishEvent was called with the stale event
      expect(mockPublisherService.publishEvent).toHaveBeenCalledWith(
        staleEvent,
        'tenant1',
      );

      // Verify QueryBuilder update was called with fresh metadata
      expect(mockUpdateQueryBuilder.update).toHaveBeenCalledWith(EventEntity);
      expect(mockUpdateQueryBuilder.set).toHaveBeenCalledWith(
        expect.objectContaining({
          atprotoUri:
            'at://did:plc:abc/community.lexicon.calendar.event/rkey-new',
          atprotoRkey: 'rkey-new',
          atprotoCid: 'cid-new',
        }),
      );
      expect(mockUpdateQueryBuilder.where).toHaveBeenCalledWith('id = :id', {
        id: staleEvent.id,
      });
      expect(mockUpdateQueryBuilder.execute).toHaveBeenCalled();
    });

    it('should not crash if publishEvent throws for one event', async () => {
      const event1 = createMockStaleEvent({ id: 1, slug: 'event-1' });
      const event2 = createMockStaleEvent({ id: 2, slug: 'event-2' });

      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([event1, event2]);

      // First event fails, second succeeds
      mockPublisherService.publishEvent
        .mockRejectedValueOnce(new Error('PDS timeout'))
        .mockResolvedValueOnce({
          action: 'updated',
          atprotoUri: 'at://did:plc:abc/community.lexicon.calendar.event/rkey2',
          atprotoRkey: 'rkey2',
          atprotoCid: 'cid2',
        });

      // Should not throw
      await expect(scheduler.handlePendingSyncRetry()).resolves.not.toThrow();

      // Both events should have been attempted
      expect(mockPublisherService.publishEvent).toHaveBeenCalledTimes(2);

      // Only the second event should have been updated in the DB via QueryBuilder
      expect(mockUpdateQueryBuilder.execute).toHaveBeenCalledTimes(1);
      expect(mockUpdateQueryBuilder.set).toHaveBeenCalledWith(
        expect.objectContaining({
          atprotoRkey: 'rkey2',
        }),
      );
      expect(mockUpdateQueryBuilder.where).toHaveBeenCalledWith('id = :id', {
        id: event2.id,
      });
    });

    it('should skip tenant if no stale events found', async () => {
      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([]);

      await scheduler.handlePendingSyncRetry();

      expect(mockPublisherService.publishEvent).not.toHaveBeenCalled();
      expect(mockUpdateQueryBuilder.execute).not.toHaveBeenCalled();
    });

    it('should update atprotoSyncedAt on conflict to stop retry loop', async () => {
      const staleEvent = createMockStaleEvent();
      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([staleEvent]);

      mockPublisherService.publishEvent.mockResolvedValue({
        action: 'conflict',
      });

      await scheduler.handlePendingSyncRetry();

      expect(mockPublisherService.publishEvent).toHaveBeenCalledTimes(1);
      // On conflict, should update atprotoSyncedAt via QueryBuilder to stop the retry loop.
      // The firehose will deliver the PDS version for reconciliation.
      expect(mockUpdateQueryBuilder.update).toHaveBeenCalledWith(EventEntity);
      expect(mockUpdateQueryBuilder.where).toHaveBeenCalledWith('id = :id', {
        id: staleEvent.id,
      });
      expect(mockUpdateQueryBuilder.execute).toHaveBeenCalled();
    });

    it('should continue processing other tenants if one tenant fails', async () => {
      tenantConnectionService.getAllTenantIds.mockResolvedValue([
        'tenant1',
        'tenant2',
      ]);

      const staleEvent = createMockStaleEvent();

      // First tenant: getTenantConnection throws
      // Second tenant: succeeds
      const mockConnection = {
        getRepository: jest.fn().mockReturnValue(mockEventRepository),
      };

      tenantConnectionService.getTenantConnection
        .mockRejectedValueOnce(new Error('DB connection failed'))
        .mockResolvedValueOnce(mockConnection as any);

      mockQueryBuilder.getMany.mockResolvedValue([staleEvent]);

      mockPublisherService.publishEvent.mockResolvedValue({
        action: 'updated',
        atprotoUri:
          'at://did:plc:abc/community.lexicon.calendar.event/rkey-new',
        atprotoRkey: 'rkey-new',
        atprotoCid: 'cid-new',
      });

      // Should not throw
      await expect(scheduler.handlePendingSyncRetry()).resolves.not.toThrow();

      // publishEvent should have been called for the second tenant's event
      expect(mockPublisherService.publishEvent).toHaveBeenCalledTimes(1);
    });

    it('should skip events with null user and continue processing remaining events', async () => {
      const orphanEvent = createMockStaleEvent({
        id: 10,
        slug: 'orphan-event',
        user: null as any,
      });
      const normalEvent = createMockStaleEvent({
        id: 11,
        slug: 'normal-event',
      });

      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([orphanEvent, normalEvent]);

      mockPublisherService.publishEvent.mockResolvedValue({
        action: 'updated',
        atprotoUri:
          'at://did:plc:abc/community.lexicon.calendar.event/rkey-normal',
        atprotoRkey: 'rkey-normal',
        atprotoCid: 'cid-normal',
      });

      // Spy on logger to verify warning was emitted
      const loggerWarnSpy = jest.spyOn(scheduler['logger'], 'warn');

      await scheduler.handlePendingSyncRetry();

      // Should warn about the orphan event with tenantId context
      expect(loggerWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('orphan-event'),
        expect.objectContaining({ tenantId: 'tenant1' }),
      );
      expect(loggerWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('user'),
        expect.objectContaining({ tenantId: 'tenant1' }),
      );

      // publishEvent should only be called for the normal event, not the orphan
      expect(mockPublisherService.publishEvent).toHaveBeenCalledTimes(1);
      expect(mockPublisherService.publishEvent).toHaveBeenCalledWith(
        normalEvent,
        'tenant1',
      );

      // Only the normal event should be updated in the DB via QueryBuilder
      expect(mockUpdateQueryBuilder.execute).toHaveBeenCalledTimes(1);
      expect(mockUpdateQueryBuilder.set).toHaveBeenCalledWith(
        expect.objectContaining({
          atprotoRkey: 'rkey-normal',
        }),
      );
      expect(mockUpdateQueryBuilder.where).toHaveBeenCalledWith('id = :id', {
        id: normalEvent.id,
      });
    });

    it('should query with correct filters', async () => {
      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([]);

      await scheduler.handlePendingSyncRetry();

      // Verify the query builder was configured correctly
      expect(mockEventRepository.createQueryBuilder).toHaveBeenCalledWith(
        'event',
      );
      expect(mockQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
        'event.user',
        'user',
      );
      expect(mockQueryBuilder.where).toHaveBeenCalledWith(
        'event.atprotoUri IS NOT NULL',
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'event.sourceType IS NULL',
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'event.updatedAt > event.atprotoSyncedAt',
      );
    });

    it('should acquire a distributed lock with correct key and TTL', async () => {
      tenantConnectionService.getAllTenantIds.mockResolvedValue([]);

      await scheduler.handlePendingSyncRetry();

      expect(mockElastiCacheService.withLock).toHaveBeenCalledWith(
        'atproto-sync-scheduler:pending-retry',
        expect.any(Function),
        10 * 60 * 1000, // 10 minute TTL
      );
    });

    it('should not perform sync work when lock is not acquired', async () => {
      // withLock returns null when lock is not acquired
      mockElastiCacheService.withLock.mockResolvedValue(null);

      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([createMockStaleEvent()]);

      await scheduler.handlePendingSyncRetry();

      // Lock was attempted
      expect(mockElastiCacheService.withLock).toHaveBeenCalledTimes(1);

      // But no sync work should have been performed
      expect(tenantConnectionService.getAllTenantIds).not.toHaveBeenCalled();
      expect(mockPublisherService.publishEvent).not.toHaveBeenCalled();
    });

    it('should run sync logic inside the lock callback when lock is acquired', async () => {
      const staleEvent = createMockStaleEvent();
      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([staleEvent]);

      mockPublisherService.publishEvent.mockResolvedValue({
        action: 'updated',
        atprotoUri:
          'at://did:plc:abc/community.lexicon.calendar.event/rkey-new',
        atprotoRkey: 'rkey-new',
        atprotoCid: 'cid-new',
      });

      await scheduler.handlePendingSyncRetry();

      // withLock should have been called and its callback executed
      expect(mockElastiCacheService.withLock).toHaveBeenCalledTimes(1);

      // The sync work should have been performed inside the lock
      expect(tenantConnectionService.getAllTenantIds).toHaveBeenCalled();
      expect(mockPublisherService.publishEvent).toHaveBeenCalledWith(
        staleEvent,
        'tenant1',
      );
    });

    it('should use database now() for atprotoSyncedAt on successful sync to avoid timestamp race', async () => {
      const staleEvent = createMockStaleEvent();
      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([staleEvent]);

      mockPublisherService.publishEvent.mockResolvedValue({
        action: 'updated',
        atprotoUri:
          'at://did:plc:abc/community.lexicon.calendar.event/rkey-new',
        atprotoRkey: 'rkey-new',
        atprotoCid: 'cid-new',
      });

      await scheduler.handlePendingSyncRetry();

      // Should use QueryBuilder update (not repository.update) so we can use raw SQL for atprotoSyncedAt
      expect(mockUpdateQueryBuilder.update).toHaveBeenCalledWith(EventEntity);
      expect(mockUpdateQueryBuilder.set).toHaveBeenCalledWith(
        expect.objectContaining({
          atprotoUri:
            'at://did:plc:abc/community.lexicon.calendar.event/rkey-new',
          atprotoRkey: 'rkey-new',
          atprotoCid: 'cid-new',
        }),
      );
      // Verify atprotoSyncedAt is a function (raw SQL expression), not a Date
      const setArg = mockUpdateQueryBuilder.set.mock.calls[0][0];
      expect(typeof setArg.atprotoSyncedAt).toBe('function');
      expect(setArg.atprotoSyncedAt()).toBe('now()');

      expect(mockUpdateQueryBuilder.where).toHaveBeenCalledWith('id = :id', {
        id: staleEvent.id,
      });
      expect(mockUpdateQueryBuilder.execute).toHaveBeenCalled();

      // Should NOT use the old repository.update approach
      expect(mockEventRepository.update).not.toHaveBeenCalled();
    });

    it('should use database now() for atprotoSyncedAt on conflict to avoid timestamp race', async () => {
      const staleEvent = createMockStaleEvent();
      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([staleEvent]);

      mockPublisherService.publishEvent.mockResolvedValue({
        action: 'conflict',
      });

      await scheduler.handlePendingSyncRetry();

      // Should use QueryBuilder update with raw SQL for atprotoSyncedAt
      expect(mockUpdateQueryBuilder.update).toHaveBeenCalledWith(EventEntity);
      const setArg = mockUpdateQueryBuilder.set.mock.calls[0][0];
      expect(typeof setArg.atprotoSyncedAt).toBe('function');
      expect(setArg.atprotoSyncedAt()).toBe('now()');

      expect(mockUpdateQueryBuilder.where).toHaveBeenCalledWith('id = :id', {
        id: staleEvent.id,
      });
      expect(mockUpdateQueryBuilder.execute).toHaveBeenCalled();

      // Should NOT use the old repository.update approach
      expect(mockEventRepository.update).not.toHaveBeenCalled();
    });
  });
  describe('publish rule v2 (ATPROTO_PUBLISH_RULE_V2)', () => {
    const original = process.env[PUBLISH_RULE_V2_ENV];
    afterEach(() => {
      if (original === undefined) delete process.env[PUBLISH_RULE_V2_ENV];
      else process.env[PUBLISH_RULE_V2_ENV] = original;
    });

    // An event that had a record and became private: before the fix the
    // scheduler re-selected it every 5 minutes forever, because publishEvent
    // returned 'skipped' and nothing marked it synced.
    const becamePrivate = () =>
      createMockStaleEvent({ visibility: EventVisibility.Private });

    it('should leave a skipped event as it is with the switch off (the old loop)', async () => {
      delete process.env[PUBLISH_RULE_V2_ENV];
      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([becamePrivate()]);
      mockPublisherService.publishEvent.mockResolvedValue({
        action: 'skipped',
      });

      await scheduler.handlePendingSyncRetry();

      expect(mockUpdateQueryBuilder.execute).not.toHaveBeenCalled();
      expect(mockQueryBuilder.leftJoinAndSelect).not.toHaveBeenCalledWith(
        'event.group',
        'group',
      );
    });

    it('should load the group for the rule with the switch on', async () => {
      process.env[PUBLISH_RULE_V2_ENV] = 'true';
      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);

      await scheduler.handlePendingSyncRetry();

      expect(mockQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
        'event.group',
        'group',
      );
    });

    it('should mark a skipped event synced with the switch on, so it is not re-selected every 5 minutes', async () => {
      process.env[PUBLISH_RULE_V2_ENV] = 'true';
      const event = becamePrivate();
      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([event]);
      mockPublisherService.publishEvent.mockResolvedValue({
        action: 'skipped',
      });

      await scheduler.handlePendingSyncRetry();

      expect(mockUpdateQueryBuilder.set).toHaveBeenCalledWith(
        expect.objectContaining({ atprotoSyncedAt: expect.any(Function) }),
      );
      expect(mockUpdateQueryBuilder.where).toHaveBeenCalledWith('id = :id', {
        id: event.id,
      });
      expect(mockUpdateQueryBuilder.execute).toHaveBeenCalled();
    });

    it('should not write an unpublished event again with the switch on (the publisher cleared it)', async () => {
      process.env[PUBLISH_RULE_V2_ENV] = 'true';
      tenantConnectionService.getAllTenantIds.mockResolvedValue(['tenant1']);
      mockQueryBuilder.getMany.mockResolvedValue([becamePrivate()]);
      mockPublisherService.publishEvent.mockResolvedValue({
        action: 'unpublished',
      });

      await scheduler.handlePendingSyncRetry();

      expect(mockUpdateQueryBuilder.execute).not.toHaveBeenCalled();
    });
  });
});
