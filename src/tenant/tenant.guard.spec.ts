// api/src/tenant/tests/tenant.guard.spec.ts
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { TenantGuard } from './tenant.guard';
import { Request } from 'express';
import { HttpArgumentsHost } from '@nestjs/common/interfaces';

describe('TenantGuard', () => {
  let guard: TenantGuard;
  let reflector: Reflector;

  const mockExecutionContext = (
    request: Partial<Request>,
  ): ExecutionContext => {
    const http: HttpArgumentsHost = {
      getRequest<T = any>(): T {
        return {
          ...request,
          route: request.route || { path: '/api/some-endpoint' },
        } as T;
      },
      getResponse<T = any>(): T {
        return {} as T;
      },
      getNext<T = any>(): T {
        return (() => {}) as T;
      },
    };

    return {
      switchToHttp: () => http,
      getHandler: () => jest.fn() as () => void,
      getClass: () => TenantGuard as any,
      getType: () => 'http' as const,
      getArgs: () => [] as any[],
      getArgByIndex: () => undefined,
      switchToRpc: () => {
        throw new Error('Not implemented');
      },
      switchToWs: () => {
        throw new Error('Not implemented');
      },
    } as ExecutionContext;
  };

  const savedTenants = process.env.TENANTS_B64;
  afterAll(() => {
    if (savedTenants === undefined) delete process.env.TENANTS_B64;
    else process.env.TENANTS_B64 = savedTenants;
  });

  beforeEach(async () => {
    // The tenants these tests name are configured; others are not.
    process.env.TENANTS_B64 = Buffer.from(
      JSON.stringify([
        { id: '', name: 'Public' },
        { id: 'valid-tenant', name: 'Valid' },
        { id: 'query-tenant', name: 'Query' },
        { id: 'tenantA', name: 'A' },
        { id: 'tenantB', name: 'B' },
      ]),
    ).toString('base64');

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TenantGuard,
        {
          provide: Reflector,
          useValue: {
            getAllAndOverride: jest.fn().mockReturnValue(false),
          },
        },
      ],
    }).compile();

    guard = module.get<TenantGuard>(TenantGuard);
    reflector = module.get<Reflector>(Reflector);
  });

  describe('canActivate', () => {
    it('should allow access to metrics endpoint', () => {
      const context = mockExecutionContext({
        route: { path: '/metrics' },
        headers: {},
      });

      const result = guard.canActivate(context);
      expect(result).toBe(true);
    });

    it('should throw UnauthorizedException when tenant ID is missing', () => {
      const context = mockExecutionContext({
        headers: {},
      });

      expect(() => guard.canActivate(context)).toThrow(
        new UnauthorizedException('Tenant ID is required'),
      );
    });

    it('should throw UnauthorizedException when tenant ID is empty', () => {
      const context = mockExecutionContext({
        headers: { 'x-tenant-id': '' },
      });

      expect(() => guard.canActivate(context)).toThrow(
        new UnauthorizedException('Tenant ID is required'),
      );
    });

    it('should allow access when valid tenant ID is provided', () => {
      const context = mockExecutionContext({
        headers: { 'x-tenant-id': 'valid-tenant' },
      });

      const result = guard.canActivate(context);
      expect(result).toBe(true);
    });

    it('should allow access when endpoint is marked as public', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);

      const context = mockExecutionContext({
        headers: {},
      });

      const result = guard.canActivate(context);
      expect(result).toBe(true);
    });

    it('should use tenantId from query params if header is missing', () => {
      const context = mockExecutionContext({
        headers: {},
        query: { tenantId: 'query-tenant' },
      });

      const result = guard.canActivate(context);
      expect(result).toBe(true);
    });

    it('should refuse a tenant that is not configured, as if it were missing', () => {
      const context = mockExecutionContext({
        headers: { 'x-tenant-id': 'probe123' },
      });

      expect(() => guard.canActivate(context)).toThrow(
        new UnauthorizedException('Tenant ID is required'),
      );
    });

    it('should refuse a tenant id with characters a tenant id cannot have', () => {
      const context = mockExecutionContext({
        headers: { 'x-tenant-id': 'a"b' },
      });

      expect(() => guard.canActivate(context)).toThrow(
        new UnauthorizedException('Tenant ID is required'),
      );
    });

    it('should refuse an unknown tenant given in the query', () => {
      const context = mockExecutionContext({
        headers: {},
        query: { tenantId: 'probe123' },
      });

      expect(() => guard.canActivate(context)).toThrow(
        new UnauthorizedException('Tenant ID is required'),
      );
    });
  });

  describe('canActivate with SINGLE_TENANT_ID unset', () => {
    const saved = process.env.SINGLE_TENANT_ID;
    beforeEach(() => delete process.env.SINGLE_TENANT_ID);
    afterAll(() => {
      if (saved === undefined) delete process.env.SINGLE_TENANT_ID;
      else process.env.SINGLE_TENANT_ID = saved;
    });

    it('should let any configured tenant through by header or query', () => {
      for (const request of [
        { headers: { 'x-tenant-id': 'tenantA' } },
        { headers: {}, query: { tenantId: 'tenantA' } },
        { headers: { 'x-tenant-id': 'tenantB' }, query: { tenantId: 'x' } },
      ]) {
        expect(guard.canActivate(mockExecutionContext(request))).toBe(true);
      }
    });

    it('should let any tenant in the path through on tenant-public routes', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);
      const context = mockExecutionContext({
        headers: {},
        params: { tenantId: 'tenantA' },
      });
      expect(guard.canActivate(context)).toBe(true);
    });
  });

  describe('canActivate with SINGLE_TENANT_ID set', () => {
    const saved = process.env.SINGLE_TENANT_ID;
    const refused = new UnauthorizedException('Tenant ID is required');

    beforeEach(() => {
      process.env.SINGLE_TENANT_ID = 'tenantB';
    });
    afterAll(() => {
      if (saved === undefined) delete process.env.SINGLE_TENANT_ID;
      else process.env.SINGLE_TENANT_ID = saved;
    });

    it('should let the configured tenant through by header', () => {
      const context = mockExecutionContext({
        headers: { 'x-tenant-id': 'tenantB' },
      });
      expect(guard.canActivate(context)).toBe(true);
    });

    it('should let the configured tenant through by query', () => {
      const context = mockExecutionContext({
        headers: {},
        query: { tenantId: 'tenantB' },
      });
      expect(guard.canActivate(context)).toBe(true);
    });

    it('should refuse another tenant named by header', () => {
      const context = mockExecutionContext({
        headers: { 'x-tenant-id': 'tenantA' },
      });
      expect(() => guard.canActivate(context)).toThrow(refused);
    });

    it('should refuse another tenant named by query', () => {
      const context = mockExecutionContext({
        headers: {},
        query: { tenantId: 'tenantA' },
      });
      expect(() => guard.canActivate(context)).toThrow(refused);
    });

    it('should refuse another tenant in the query even when the header is the configured one', () => {
      const context = mockExecutionContext({
        headers: { 'x-tenant-id': 'tenantB' },
        query: { tenantId: 'tenantA' },
      });
      expect(() => guard.canActivate(context)).toThrow(refused);
    });

    it('should refuse a padded or listed form of the configured tenant', () => {
      for (const headers of [
        { 'x-tenant-id': ' tenantB' },
        { 'x-tenant-id': 'tenantB, tenantA' },
      ]) {
        expect(() =>
          guard.canActivate(mockExecutionContext({ headers })),
        ).toThrow(refused);
      }
      expect(() =>
        guard.canActivate(
          mockExecutionContext({
            headers: {},
            query: { tenantId: ['tenantB', 'tenantA'] },
          }),
        ),
      ).toThrow(refused);
    });

    it('should refuse a tenant that is not configured at all, the same way', () => {
      const context = mockExecutionContext({
        headers: { 'x-tenant-id': 'no-such-tenant' },
      });
      expect(() => guard.canActivate(context)).toThrow(refused);
    });

    it('should still refuse a missing tenant as before', () => {
      expect(() =>
        guard.canActivate(mockExecutionContext({ headers: {} })),
      ).toThrow(new UnauthorizedException('Tenant ID is required'));
      expect(() =>
        guard.canActivate(
          mockExecutionContext({ headers: { 'x-tenant-id': '' } }),
        ),
      ).toThrow(new UnauthorizedException('Tenant ID is required'));
    });

    describe('on tenant-public routes', () => {
      beforeEach(() => {
        jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);
      });

      it('should let a request that names no tenant through, as before', () => {
        expect(guard.canActivate(mockExecutionContext({ headers: {} }))).toBe(
          true,
        );
      });

      it('should let the configured tenant through in the path', () => {
        const context = mockExecutionContext({
          headers: {},
          params: { tenantId: 'tenantB' },
        });
        expect(guard.canActivate(context)).toBe(true);
      });

      it('should refuse another tenant in the path (OAuth callback, client metadata)', () => {
        const context = mockExecutionContext({
          headers: {},
          params: { tenantId: 'tenantA' },
        });
        expect(() => guard.canActivate(context)).toThrow(refused);
      });

      it('should refuse another tenant in the query or header', () => {
        expect(() =>
          guard.canActivate(
            mockExecutionContext({
              headers: {},
              query: { tenantId: 'tenantA' },
            }),
          ),
        ).toThrow(refused);
        expect(() =>
          guard.canActivate(
            mockExecutionContext({ headers: { 'x-tenant-id': 'tenantA' } }),
          ),
        ).toThrow(refused);
      });
    });
  });
});
