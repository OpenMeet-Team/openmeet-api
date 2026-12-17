import {
  HostComponentInfo,
  ContextId,
  ContextIdFactory,
  ContextIdStrategy,
} from '@nestjs/core';
import { Request } from 'express';
import { isConfiguredTenantId } from '../utils/tenant-config';

const tenants = new Map<string, ContextId>();

export class AggregateByTenantContextIdStrategy implements ContextIdStrategy {
  attach(contextId: ContextId, request: Request) {
    const tenantId = request.headers['x-tenant-id'] as string;

    // Keep a shared durable context only for configured tenants (and for
    // requests that name none, as before). Any other value gets this
    // request's own context, so nothing is kept for it.
    if (tenantId && !isConfiguredTenantId(tenantId)) {
      return {
        resolve: () => contextId,
        payload: { tenantId },
      };
    }

    let tenantSubTreeId: any;

    if (tenants.has(tenantId)) {
      tenantSubTreeId = tenants.get(tenantId);
    } else {
      tenantSubTreeId = ContextIdFactory.create();

      tenants.set(tenantId, tenantSubTreeId);
    }

    // If tree is not durable, return the original "contextId" object
    //   return (info: HostComponentInfo) =>
    //     info.isTreeDurable ? tenantSubTreeId : contextId;

    return {
      resolve: (info: HostComponentInfo) => {
        const context = info.isTreeDurable ? tenantSubTreeId : contextId;
        return context;
      },
      payload: { tenantId },
    };
  }
}
