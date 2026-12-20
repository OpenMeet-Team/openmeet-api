import { UnauthorizedException } from '@nestjs/common';
import { GroupMemberQueryService } from './group-member-query.service';

// A missing user id must stop leaveGroup before the repository is touched.
describe('GroupMemberQueryService.leaveGroup', () => {
  const member = { id: 7, user: { id: 42 }, group: { id: 3 } };
  let repository: { findOne: jest.Mock; remove: jest.Mock };
  let tenantConnectionService: { getTenantConnection: jest.Mock };
  let service: GroupMemberQueryService;

  beforeEach(() => {
    repository = {
      findOne: jest.fn().mockResolvedValue(member),
      remove: jest.fn().mockResolvedValue(member),
    };
    tenantConnectionService = {
      getTenantConnection: jest
        .fn()
        .mockResolvedValue({ getRepository: () => repository }),
    };
    service = new GroupMemberQueryService(
      tenantConnectionService as any,
      {} as any,
      {} as any,
    );
  });

  it.each([undefined, null, 0])(
    'should refuse with no user id (%p) and delete nothing',
    async (userId) => {
      await expect(
        service.leaveGroup(userId as unknown as number, 3, 'a-tenant'),
      ).rejects.toThrow(UnauthorizedException);

      expect(
        tenantConnectionService.getTenantConnection,
      ).not.toHaveBeenCalled();
      expect(repository.findOne).not.toHaveBeenCalled();
      expect(repository.remove).not.toHaveBeenCalled();
    },
  );

  it("should remove only the caller's own membership", async () => {
    await service.leaveGroup(42, 3, 'a-tenant');

    expect(repository.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { user: { id: 42 }, group: { id: 3 } },
      }),
    );
    expect(repository.remove).toHaveBeenCalledWith(member);
  });
});
