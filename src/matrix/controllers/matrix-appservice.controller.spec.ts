import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MatrixAppServiceController } from './matrix-appservice.controller';
import { EventQueryService } from '../../event/services/event-query.service';
import { GroupService } from '../../group/group.service';
import { MatrixRoomService } from '../services/matrix-room.service';
import { TenantConnectionService } from '../../tenant/tenant.service';
import { EventAttendeeQueryService } from '../../event-attendee/event-attendee-query.service';
import { EventManagementService } from '../../event/services/event-management.service';
import { GlobalMatrixValidationService } from '../services/global-matrix-validation.service';
import { GroupMemberQueryService } from '../../group-member/group-member-query.service';
import { GroupRoleService } from '../../group-role/group-role.service';

describe('MatrixAppServiceController', () => {
  let controller: MatrixAppServiceController;

  const mockMatrixConfig = {
    appservice: {
      token: 'test-as-token',
      hsToken: 'test-hs-token',
      id: 'test-appservice-id',
      url: 'http://test.example.com/appservice',
    },
  };

  const mockEventQueryService = {
    showEventBySlugWithTenant: jest.fn().mockResolvedValue(null),
  };

  const mockGroupService = {
    findOne: jest.fn().mockResolvedValue(null),
  };

  const mockMatrixRoomService = {
    createRoom: jest
      .fn()
      .mockResolvedValue({ roomId: '!test:matrix.example.com' }),
    createEntityRoom: jest
      .fn()
      .mockResolvedValue({ roomId: '!test:matrix.example.com' }),
    resolveRoomAlias: jest.fn().mockResolvedValue('!test:matrix.example.com'),
  };

  const mockEventAttendeeQueryService = {
    showConfirmedEventAttendeesByEventId: jest.fn().mockResolvedValue([]),
    isUserAllowedToChat: jest.fn().mockResolvedValue(false),
  };

  const mockGlobalMatrixValidationService = {
    getMatrixHandleForUser: jest.fn().mockResolvedValue(null),
  };

  const mockTenantConnectionService = {
    getTenantConnection: jest.fn().mockResolvedValue(null),
  };

  const mockEventManagementService = {
    findOne: jest.fn(),
    update: jest.fn(),
    create: jest.fn(),
    updateMatrixRoomIdWithTenant: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [MatrixAppServiceController],
      providers: [
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue(mockMatrixConfig),
          },
        },
        {
          provide: EventQueryService,
          useValue: mockEventQueryService,
        },
        {
          provide: GroupService,
          useValue: mockGroupService,
        },
        {
          provide: MatrixRoomService,
          useValue: mockMatrixRoomService,
        },
        {
          provide: TenantConnectionService,
          useValue: mockTenantConnectionService,
        },
        {
          provide: EventAttendeeQueryService,
          useValue: mockEventAttendeeQueryService,
        },
        {
          provide: EventManagementService,
          useValue: mockEventManagementService,
        },
        {
          provide: GlobalMatrixValidationService,
          useValue: mockGlobalMatrixValidationService,
        },
        {
          provide: GroupMemberQueryService,
          useValue: {
            getConfirmedGroupMembersForMatrix: jest.fn(),
            findGroupMemberByUserId: jest.fn(),
            findGroupMemberByUserSlugAndGroupSlug: jest.fn(),
            createGroupOwner: jest.fn(),
            updateGroupMemberRole: jest.fn(),
            leaveGroup: jest.fn(),
            removeGroupMember: jest.fn(),
            findGroupDetailsMembers: jest.fn(),
            approveMember: jest.fn(),
            rejectMember: jest.fn(),
            createGroupMember: jest.fn(),
            getGroupMembersCount: jest.fn(),
            getMailServiceGroupMember: jest.fn(),
            getMailServiceGroupMembersByPermission: jest.fn(),
            getSpecificGroupMembers: jest.fn(),
            showGroupDetailsMember: jest.fn(),
          },
        },
        {
          provide: GroupRoleService,
          useValue: {
            // Mock methods if needed by the service
          },
        },
      ],
    }).compile();

    controller = module.get<MatrixAppServiceController>(
      MatrixAppServiceController,
    );

    // Clear all mocks before each test
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('token validation', () => {
    it('should accept valid homeserver token', async () => {
      const result = await controller.queryUser(
        '@openmeet-bot-test:matrix.example.com',
        'Bearer test-hs-token',
      );
      expect(result).toEqual({});
    });

    it('should reject invalid tokens', async () => {
      const result = await controller.queryUser(
        '@openmeet-bot-test:matrix.example.com',
        'Bearer invalid-token',
      );
      expect(result).toEqual({ error: 'Invalid token' });
    });
  });

  describe('namespace validation', () => {
    it('should accept all users (Matrix-native approach)', async () => {
      const result = await controller.queryUser(
        '@any-user:matrix.example.com',
        'Bearer test-hs-token',
      );
      expect(result).toEqual({});
    });

    it('should accept openmeet users', async () => {
      const result = await controller.queryUser(
        '@openmeet-bot-test:matrix.example.com',
        'Bearer test-hs-token',
      );
      expect(result).toEqual({});
    });
  });

  describe('transaction handling', () => {
    it('should process valid transactions', async () => {
      const events = [{ type: 'm.room.message', sender: '@user:example.com' }];
      const result = await controller.handleTransaction(
        'txn123',
        { events },
        'Bearer test-hs-token',
      );
      expect(result).toEqual({});
    });

    it('should handle member join events (Matrix-native logging)', async () => {
      const memberJoinEvent = {
        type: 'm.room.member',
        sender: '@user:example.com',
        state_key: '@user:example.com',
        content: { membership: 'join' },
      };

      const result = await controller.handleTransaction(
        'txn456',
        { events: [memberJoinEvent] },
        'Bearer test-hs-token',
      );

      expect(result).toEqual({});
    });

    it('should handle message events (Matrix-native logging)', async () => {
      const messageEvent = {
        type: 'm.room.message',
        sender: '@user:example.com',
        content: { msgtype: 'm.text', body: 'Hello' },
      };

      const result = await controller.handleTransaction(
        'txn789',
        { events: [messageEvent] },
        'Bearer test-hs-token',
      );

      expect(result).toEqual({});
    });
  });

  describe('room alias conflict handling', () => {
    const mockEvent = {
      id: 123,
      slug: 'test-event',
      name: 'Test Event',
    };

    beforeEach(() => {
      mockEventQueryService.showEventBySlugWithTenant.mockResolvedValue(
        mockEvent,
      );
    });

    it('should return success when room creation succeeds', async () => {
      mockMatrixRoomService.createRoom.mockResolvedValue({
        roomId: '!test:matrix.example.com',
      });

      const result = await controller.queryRoomStandard(
        '#event-test-event-tenant123:matrix.openmeet.net',
        'Bearer test-hs-token',
      );

      expect(result).toEqual({});
      expect(mockMatrixRoomService.createEntityRoom).toHaveBeenCalled();
    });

    it('should treat "Room alias already taken" as success', async () => {
      const roomAlreadyTakenError = new Error('Room alias already taken');
      mockMatrixRoomService.createEntityRoom.mockRejectedValue(
        roomAlreadyTakenError,
      );

      const result = await controller.queryRoomStandard(
        '#event-test-event-tenant123:matrix.openmeet.net',
        'Bearer test-hs-token',
      );

      expect(result).toEqual({});
      expect(mockMatrixRoomService.createEntityRoom).toHaveBeenCalled();
    });

    it('should treat "MatrixError: [400]" as success', async () => {
      const matrix400Error = new Error(
        'MatrixError: [400] Room alias already taken',
      );
      mockMatrixRoomService.createEntityRoom.mockRejectedValue(matrix400Error);

      const result = await controller.queryRoomStandard(
        '#event-test-event-tenant123:matrix.openmeet.net',
        'Bearer test-hs-token',
      );

      expect(result).toEqual({});
    });

    it('should treat "MatrixError: [409]" as success', async () => {
      const matrix409Error = new Error(
        'MatrixError: [409] Room alias already exists',
      );
      mockMatrixRoomService.createEntityRoom.mockRejectedValue(matrix409Error);

      const result = await controller.queryRoomStandard(
        '#event-test-event-tenant123:matrix.openmeet.net',
        'Bearer test-hs-token',
      );

      expect(result).toEqual({});
    });

    it('should treat "alias already taken" as success', async () => {
      const aliasConflictError = new Error(
        'M_ROOM_IN_USE: alias already taken',
      );
      mockMatrixRoomService.createEntityRoom.mockRejectedValue(
        aliasConflictError,
      );

      const result = await controller.queryRoomStandard(
        '#event-test-event-tenant123:matrix.openmeet.net',
        'Bearer test-hs-token',
      );

      expect(result).toEqual({});
    });

    it('should treat "already exists" as success', async () => {
      const existsError = new Error('Room already exists');
      mockMatrixRoomService.createEntityRoom.mockRejectedValue(existsError);

      const result = await controller.queryRoomStandard(
        '#event-test-event-tenant123:matrix.openmeet.net',
        'Bearer test-hs-token',
      );

      expect(result).toEqual({});
    });

    it('should return error for genuine Matrix failures', async () => {
      const genuineError = new Error(
        'MatrixError: [500] Internal server error',
      );
      mockMatrixRoomService.createEntityRoom.mockRejectedValue(genuineError);

      const result = await controller.queryRoomStandard(
        '#event-test-event-tenant123:matrix.openmeet.net',
        'Bearer test-hs-token',
      );

      expect(result).toEqual({ error: 'Room not found' });
    });

    it('should return error for network failures', async () => {
      const networkError = new Error('ECONNREFUSED');
      mockMatrixRoomService.createEntityRoom.mockRejectedValue(networkError);

      const result = await controller.queryRoomStandard(
        '#event-test-event-tenant123:matrix.openmeet.net',
        'Bearer test-hs-token',
      );

      expect(result).toEqual({ error: 'Room not found' });
    });
  });

  describe('with SINGLE_TENANT_ID set', () => {
    const saved = {
      single: process.env.SINGLE_TENANT_ID,
      tenants: process.env.TENANTS_B64,
    };
    const mockRoomService = mockMatrixRoomService as any;
    const mockValidation = mockGlobalMatrixValidationService as any;

    beforeEach(() => {
      process.env.SINGLE_TENANT_ID = 'tenantB';
      // tenantA is listed first, so a loop over every tenant reaches it first.
      process.env.TENANTS_B64 = Buffer.from(
        JSON.stringify([
          { id: 'tenantA', name: 'A' },
          { id: 'tenantB', name: 'B' },
        ]),
      ).toString('base64');
      mockEventQueryService.showEventBySlugWithTenant.mockResolvedValue(null);
      mockValidation.getUserByMatrixHandle = jest.fn().mockResolvedValue(null);
      mockRoomService.getRoomCanonicalAlias = jest.fn();
    });

    afterAll(() => {
      if (saved.single === undefined) delete process.env.SINGLE_TENANT_ID;
      else process.env.SINGLE_TENANT_ID = saved.single;
      if (saved.tenants === undefined) delete process.env.TENANTS_B64;
      else process.env.TENANTS_B64 = saved.tenants;
    });

    const tenantsAskedFor = (mock: jest.Mock, tenantArg: number) =>
      mock.mock.calls.map((args) => args[tenantArg]);

    describe('room alias queries', () => {
      it('should look up an event of the configured tenant', async () => {
        await controller.queryRoomStandard(
          '#event-my-event-tenantB:matrix.openmeet.net',
          'Bearer test-hs-token',
        );

        expect(
          mockEventQueryService.showEventBySlugWithTenant,
        ).toHaveBeenCalledWith('my-event', 'tenantB');
      });

      it('should answer "Room not found" for an alias of another tenant, without looking it up', async () => {
        for (const alias of [
          '#event-my-event-tenantA:matrix.openmeet.net',
          '#group-my-group-tenantA:matrix.openmeet.net',
          '#dm-alice-bob-tenantA:matrix.openmeet.net',
          '#event-my-event-no-such-tenant:matrix.openmeet.net',
        ]) {
          const result = await controller.queryRoomStandard(
            alias,
            'Bearer test-hs-token',
          );
          expect(result).toEqual({ error: 'Room not found' });
        }

        expect(
          mockEventQueryService.showEventBySlugWithTenant,
        ).not.toHaveBeenCalled();
        expect(
          mockTenantConnectionService.getTenantConnection,
        ).not.toHaveBeenCalled();
        expect(mockValidation.getUserByMatrixHandle).not.toHaveBeenCalled();
        expect(mockMatrixRoomService.createEntityRoom).not.toHaveBeenCalled();
      });
    });

    describe('canonical alias events', () => {
      const aliasEvent = (alias: string) => ({
        type: 'm.room.canonical_alias',
        room_id: '!room:matrix.openmeet.net',
        sender: '@someone:matrix.openmeet.net',
        content: { alias },
      });

      it('should configure the room of the configured tenant', async () => {
        await controller.handleTransaction(
          'txn-1',
          {
            events: [aliasEvent('#event-my-event-tenantB:matrix.openmeet.net')],
          },
          'Bearer test-hs-token',
        );

        expect(
          mockEventQueryService.showEventBySlugWithTenant,
        ).toHaveBeenCalledWith('my-event', 'tenantB');
      });

      it('should ignore an alias of another tenant', async () => {
        const result = await controller.handleTransaction(
          'txn-2',
          {
            events: [aliasEvent('#event-my-event-tenantA:matrix.openmeet.net')],
          },
          'Bearer test-hs-token',
        );

        expect(result).toEqual({});
        expect(
          mockEventQueryService.showEventBySlugWithTenant,
        ).not.toHaveBeenCalled();
      });
    });

    describe('room joins', () => {
      const joinEvent = {
        type: 'm.room.member',
        room_id: '!room:matrix.openmeet.net',
        sender: '@alice:matrix.openmeet.net',
        state_key: '@alice:matrix.openmeet.net',
        content: { membership: 'join' },
      };

      it("should look for the room only with the configured tenant's bot", async () => {
        mockRoomService.getRoomCanonicalAlias.mockResolvedValue(
          '#event-my-event-tenantB:matrix.openmeet.net',
        );

        await controller.handleTransaction(
          'txn-3',
          { events: [joinEvent] },
          'Bearer test-hs-token',
        );

        expect(
          tenantsAskedFor(mockRoomService.getRoomCanonicalAlias, 1),
        ).not.toContain('tenantA');
        expect(
          tenantsAskedFor(mockEventQueryService.showEventBySlugWithTenant, 1),
        ).toEqual(['tenantB', 'tenantB']);
      });

      it('should do nothing for a room whose alias names another tenant', async () => {
        mockRoomService.getRoomCanonicalAlias.mockResolvedValue(
          '#event-my-event-tenantA:matrix.openmeet.net',
        );

        const result = await controller.handleTransaction(
          'txn-4',
          { events: [joinEvent] },
          'Bearer test-hs-token',
        );

        expect(result).toEqual({});
        expect(
          mockEventQueryService.showEventBySlugWithTenant,
        ).not.toHaveBeenCalled();
      });
    });
  });
});
