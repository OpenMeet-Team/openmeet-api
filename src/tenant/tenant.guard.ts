import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { IS_TENANT_PUBLIC_KEY } from '../core/constants/constant';
import { tenantStorage } from '../tracing/tenant-span-processor';
import {
  assertTenantAccepted,
  isConfiguredTenantId,
} from '../utils/tenant-config';

/**
 * With SINGLE_TENANT_ID set, every tenant a request names in the x-tenant-id
 * header, the tenantId query or a :tenantId path parameter must be the one this
 * API serves, on tenant-public routes too (the atproto OAuth callback and client
 * metadata take it in the path). A blank value counts as not naming one, so a
 * missing tenant is still handled below as before. Unset, this checks nothing.
 */
function refuseOtherTenants(request: Request): void {
  const named = [
    request.headers?.['x-tenant-id'],
    request.query?.tenantId,
    request.params?.tenantId,
  ];
  for (const tenantId of named) {
    if (tenantId === undefined || String(tenantId).trim() === '') continue;
    assertTenantAccepted(tenantId);
  }
}

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() === 'http') {
      refuseOtherTenants(context.switchToHttp().getRequest<Request>());
    }

    const isPublic = this.reflector.getAllAndOverride<boolean>(
      IS_TENANT_PUBLIC_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const path = request.route.path;

    // Skip tenant check for metrics endpoint
    if (path === '/metrics') {
      return true;
    }

    const tenantId = String(
      request.headers['x-tenant-id'] || request.query?.tenantId || '',
    ).trim();

    // An unknown tenant is refused like a missing one.
    if (!tenantId || !isConfiguredTenantId(tenantId)) {
      throw new UnauthorizedException('Tenant ID is required');
    }

    // Set the tenantId on the request object
    (request as any).tenantId = tenantId;

    // Store tenant ID in the AsyncLocalStorage for tracing
    tenantStorage.run(tenantId, () => {
      return true;
    });

    return true;
  }
}
