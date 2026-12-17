import { ContextIdFactory, HostComponentInfo } from '@nestjs/core';
import { Request } from 'express';
import { AggregateByTenantContextIdStrategy } from './tenant.strategy';

describe('AggregateByTenantContextIdStrategy', () => {
  const saved = process.env.TENANTS_B64;
  const durable = { isTreeDurable: true } as HostComponentInfo;
  const notDurable = { isTreeDurable: false } as HostComponentInfo;
  let strategy: AggregateByTenantContextIdStrategy;

  const attach = (headers: Record<string, string>) => {
    const contextId = ContextIdFactory.create();
    const result = strategy.attach(contextId, { headers } as Request) as {
      resolve: (info: HostComponentInfo) => unknown;
      payload: unknown;
    };
    return { contextId, ...result };
  };

  beforeEach(() => {
    process.env.TENANTS_B64 = Buffer.from(
      JSON.stringify([
        { id: '', name: 'Public' },
        { id: 'tenantA', name: 'A' },
      ]),
    ).toString('base64');
    strategy = new AggregateByTenantContextIdStrategy();
  });

  afterAll(() => {
    if (saved === undefined) delete process.env.TENANTS_B64;
    else process.env.TENANTS_B64 = saved;
  });

  it('should share one durable context between requests of a configured tenant', () => {
    const first = attach({ 'x-tenant-id': 'tenantA' });
    const second = attach({ 'x-tenant-id': 'tenantA' });

    expect(first.resolve(durable)).toBe(second.resolve(durable));
    expect(first.resolve(durable)).not.toBe(first.contextId);
    expect(first.resolve(notDurable)).toBe(first.contextId);
    expect(first.payload).toEqual({ tenantId: 'tenantA' });
  });

  it('should keep no durable context for a tenant that is not configured', () => {
    for (const tenantId of ['probe123', 'a"b']) {
      const first = attach({ 'x-tenant-id': tenantId });
      const second = attach({ 'x-tenant-id': tenantId });

      expect(first.resolve(durable)).toBe(first.contextId);
      expect(second.resolve(durable)).toBe(second.contextId);
      expect(first.payload).toEqual({ tenantId });
    }
  });

  it('should still share one durable context between requests with no tenant, as before', () => {
    const first = attach({});
    const second = attach({});

    expect(first.resolve(durable)).toBe(second.resolve(durable));
    expect(first.resolve(durable)).not.toBe(first.contextId);
    expect(first.payload).toEqual({ tenantId: undefined });
  });
});
