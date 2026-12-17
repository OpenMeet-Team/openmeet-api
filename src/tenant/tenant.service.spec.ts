import { Test, TestingModule } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { TenantConnectionService } from './tenant.service';
import { randomUUID } from 'crypto';
import { AppDataSource } from '../database/data-source';

// No database: what matters is whether a connection is even attempted.
jest.mock('../database/data-source', () => ({ AppDataSource: jest.fn() }));
const mockAppDataSource = AppDataSource as jest.MockedFunction<
  typeof AppDataSource
>;

describe('TenantConnectionService', () => {
  let service: TenantConnectionService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [TenantConnectionService],
    }).compile();

    service = module.get<TenantConnectionService>(TenantConnectionService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it.skip('should close the database connection', async () => {
    const tenantId = randomUUID();
    await service.closeDatabaseConnection(tenantId);
    expect(service['connections'].has(tenantId)).toBeFalsy();
  });

  it.skip('should create a tenant connection', async () => {
    const connection = await service.getTenantConnection('1');
    expect(connection).toBeDefined();
    await service.closeDatabaseConnection('1');
  });

  it.skip('should use the tenant connection when a query is made', async () => {
    const connection = await service.getTenantConnection('1');
    expect(connection.driver.schema).toEqual('tenant_1');
    await service.closeDatabaseConnection('1');
  });

  it.skip('should create a schema if it does not exist and remove it', async () => {
    const tenantId = randomUUID();
    const connection = await service.getTenantConnection(tenantId);
    expect(connection.driver.schema).toEqual(`tenant_${tenantId}`);
    await service.removeTenantSchema(tenantId);
    expect(service['connections'].has(tenantId)).toBeFalsy();
  });

  describe('which tenant ids get a connection', () => {
    const saved = process.env.TENANTS_B64;
    const refused = new UnauthorizedException('Tenant ID is required');
    let dataSource: {
      isInitialized: boolean;
      initialize: jest.Mock;
      query: jest.Mock;
      destroy: jest.Mock;
    };

    beforeEach(() => {
      process.env.TENANTS_B64 = Buffer.from(
        JSON.stringify([
          { id: '', name: 'Public' },
          { id: 'tenantA', name: 'A' },
          { id: 'bad"id', name: 'Malformed but configured' },
        ]),
      ).toString('base64');
      dataSource = {
        isInitialized: false,
        initialize: jest.fn().mockResolvedValue(undefined),
        query: jest.fn().mockResolvedValue(undefined),
        destroy: jest.fn().mockResolvedValue(undefined),
      };
      mockAppDataSource.mockReset();
      mockAppDataSource.mockReturnValue(dataSource as any);
    });

    afterAll(() => {
      if (saved === undefined) delete process.env.TENANTS_B64;
      else process.env.TENANTS_B64 = saved;
    });

    it('should connect a configured tenant, as before', async () => {
      await expect(service.getTenantConnection('tenantA')).resolves.toBe(
        dataSource,
      );
      expect(mockAppDataSource).toHaveBeenCalledWith('tenantA');
      expect(dataSource.initialize).toHaveBeenCalled();
      expect(dataSource.query).toHaveBeenCalledTimes(1);
    });

    it('should use the public schema for the empty id, as before', async () => {
      await expect(service.getTenantConnection('')).resolves.toBe(dataSource);
      expect(mockAppDataSource).toHaveBeenCalledWith('');
      expect(dataSource.query).not.toHaveBeenCalled();
    });

    it('should refuse a tenant that is not configured before any connection', async () => {
      await expect(service.getTenantConnection('probe123')).rejects.toThrow(
        refused,
      );
      expect(mockAppDataSource).not.toHaveBeenCalled();
      expect(dataSource.initialize).not.toHaveBeenCalled();
      expect(dataSource.query).not.toHaveBeenCalled();
    });

    it('should refuse a malformed id before any connection', async () => {
      for (const tenantId of ['a;b', '../x', 'bad"id', ' tenantA']) {
        await expect(service.getTenantConnection(tenantId)).rejects.toThrow(
          refused,
        );
      }
      expect(mockAppDataSource).not.toHaveBeenCalled();
      expect(dataSource.query).not.toHaveBeenCalled();
    });

    it('should refuse to remove the schema of a malformed id', async () => {
      await expect(service.removeTenantSchema('a"b')).rejects.toThrow(refused);
      expect(mockAppDataSource).not.toHaveBeenCalled();
      expect(dataSource.query).not.toHaveBeenCalled();
    });

    it('should still remove the schema of a well-formed id', async () => {
      dataSource.isInitialized = true;
      await service.removeTenantSchema('tenantA');
      expect(mockAppDataSource).toHaveBeenCalledWith('tenantA');
      expect(dataSource.query).toHaveBeenCalledTimes(1);
      expect(dataSource.destroy).toHaveBeenCalled();
    });
  });
});
