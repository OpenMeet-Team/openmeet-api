import { UnauthorizedException } from '@nestjs/common';
import { SessionService } from './session.service';
import { TenantConnectionService } from '../tenant/tenant.service';
import { AppDataSource } from '../database/data-source';

// No database: what matters is whether a connection is even attempted.
jest.mock('../database/data-source', () => ({ AppDataSource: jest.fn() }));
const mockAppDataSource = AppDataSource as jest.MockedFunction<
  typeof AppDataSource
>;

// The OIDC handlers are tenant-public: they pass the tenant named in the
// oidc_tenant cookie to findBySecureId, and no guard has checked it.
describe('SessionService tenant checks', () => {
  const saved = process.env.TENANTS_B64;
  const refused = new UnauthorizedException('Tenant ID is required');
  let service: SessionService;

  beforeEach(() => {
    process.env.TENANTS_B64 = Buffer.from(
      JSON.stringify([
        { id: '', name: 'Public' },
        { id: 'tenantA', name: 'A' },
      ]),
    ).toString('base64');
    mockAppDataSource.mockReset();
    service = new SessionService({}, new TenantConnectionService());
  });

  afterAll(() => {
    if (saved === undefined) delete process.env.TENANTS_B64;
    else process.env.TENANTS_B64 = saved;
  });

  it('should refuse a session lookup for a tenant that is not configured', async () => {
    await expect(service.findBySecureId('1', 'probe123')).rejects.toThrow(
      refused,
    );
    expect(mockAppDataSource).not.toHaveBeenCalled();
  });

  it('should refuse a session lookup for a malformed tenant id', async () => {
    for (const tenantId of ['a"b', 'a;b', 'a b', '../x']) {
      await expect(service.findBySecureId('1', tenantId)).rejects.toThrow(
        refused,
      );
    }
    expect(mockAppDataSource).not.toHaveBeenCalled();
  });

  it('should look up a session of a configured tenant, as before', async () => {
    const findOne = jest.fn().mockResolvedValue(null);
    mockAppDataSource.mockReturnValue({
      isInitialized: true,
      getRepository: () => ({ findOne }),
    } as any);

    await expect(service.findBySecureId('1', 'tenantA')).resolves.toBeNull();
    expect(mockAppDataSource).toHaveBeenCalledWith('tenantA');
    expect(findOne).toHaveBeenCalledWith({
      where: { secureId: '1' },
      relations: ['user'],
    });
  });
});
