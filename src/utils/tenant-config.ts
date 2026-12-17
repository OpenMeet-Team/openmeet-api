import * as fs from 'fs';
import { UnauthorizedException } from '@nestjs/common';
import { TenantConfig } from '../core/constants/constant';

type Env = Record<string, string | undefined>;

/**
 * Single-tenant mode.
 *
 * SINGLE_TENANT_ID names the one tenant this API serves. Set, a tenant a caller
 * names (the x-tenant-id header, a tenantId query or path parameter, an OAuth
 * state, a cookie, a Matrix room alias, the Host a sitemap is asked for on) is
 * accepted only if it is that one; every other tenant, configured or not, is
 * refused the same way.
 *
 * Scheduled jobs and queue consumers still work through every configured
 * tenant, but what they need from the API's tenant-public endpoints for any
 * other tenant is refused (atproto client metadata and JWKS, so those PDS
 * sessions may fail to refresh; Matrix room alias lookups), and that work
 * fails and is logged.
 *
 * Unset (or empty), nothing changes: every tenant is accepted as before.
 */
export function getSingleTenantId(env: Env = process.env): string | undefined {
  const tenantId = env.SINGLE_TENANT_ID?.trim();
  return tenantId ? tenantId : undefined;
}

/** Whether this API serves the tenant: always when SINGLE_TENANT_ID is unset. */
export function isTenantAccepted(
  tenantId: unknown,
  env: Env = process.env,
): boolean {
  const singleTenantId = getSingleTenantId(env);
  return singleTenantId === undefined || tenantId === singleTenantId;
}

/**
 * Throws the 401 a missing tenant gets ("Tenant ID is required") for a tenant
 * this API does not serve. It names no tenant.
 */
export function assertTenantAccepted(
  tenantId: unknown,
  env: Env = process.env,
): void {
  if (!isTenantAccepted(tenantId, env)) {
    throw new UnauthorizedException('Tenant ID is required');
  }
}

/**
 * The configured tenants a caller may reach: all of them, or only the one
 * SINGLE_TENANT_ID names. For lookups driven by a request (an email or session
 * searched for across tenants), not for jobs that work through every tenant.
 */
export function fetchAcceptedTenants(env: Env = process.env): TenantConfig[] {
  return fetchTenants().filter((tenant) => isTenantAccepted(tenant.id, env));
}

/**
 * Checked once at startup: says which tenants the API serves, and refuses to
 * start when SINGLE_TENANT_ID names a tenant that is not configured, so a
 * typo stops the API instead of refusing every tenant request.
 */
export function checkServedTenants(env: Env = process.env): string {
  const singleTenantId = getSingleTenantId(env);
  if (singleTenantId === undefined) {
    return 'serving all configured tenants';
  }
  if (!isConfiguredTenantId(singleTenantId)) {
    throw new Error(
      `SINGLE_TENANT_ID ${JSON.stringify(singleTenantId)} is not a configured tenant`,
    );
  }
  return `serving one tenant: ${singleTenantId}`;
}

export function fetchTenants(): TenantConfig[] {
  try {
    // 0. Get base64 encoded json file from env variable
    const base64EncodedJson = process.env.TENANTS_B64;
    if (base64EncodedJson?.trim()) {
      const decodedJson = Buffer.from(base64EncodedJson, 'base64').toString(
        'utf8',
      );
      // console.log('Loaded tenants from env variable');
      return JSON.parse(decodedJson);
    }
    // 1. Try command line --config argument
    const configArg = process.argv.find((arg) =>
      arg.startsWith('--tenant-config='),
    );
    // console.log('args', process.argv);
    if (configArg) {
      const configPath = configArg.split('=')[1];
      // console.log('configPath', configPath);
      if (fs.existsSync(configPath)) {
        const fileContents = fs.readFileSync(configPath, 'utf8');
        try {
          return JSON.parse(fileContents);
        } catch (parseError) {
          console.error('Failed to parse config file:', parseError);
        }
      } else {
        console.error('Config file does not exist:', configPath);
      }
    }

    throw new Error(
      'No configuration found. Provide --tenant-config=file.json, mount a ConfigMap, or set TENANTS_B64',
    );
  } catch (error) {
    throw new Error(`Failed to load tenants configuration: ${error.message}`);
  }
}

// The characters a tenant id may hold: letters, digits, underscores and
// hyphens.
const TENANT_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export function isWellFormedTenantId(tenantId: unknown): tenantId is string {
  return typeof tenantId === 'string' && TENANT_ID_PATTERN.test(tenantId);
}

// True only for a well-formed id that is in the tenant configuration.
// The empty id (the public schema) is not a tenant a caller may name.
export function isConfiguredTenantId(tenantId: unknown): boolean {
  return (
    isWellFormedTenantId(tenantId) &&
    fetchTenants().some((t) => t.id === tenantId)
  );
}

export function getTenantConfig(tenantId: string): TenantConfig {
  const tenant = fetchTenants().find((t) => t.id === tenantId);
  if (!tenant) {
    throw new Error(`Tenant ${tenantId} not found`);
  }
  return tenant;
}

export function getTenantByFrontendDomain(domain: string): TenantConfig | null {
  // Look only among the tenants this API serves.
  const tenants = fetchAcceptedTenants();

  // First try exact match
  let tenant = tenants.find((t) => t.frontendDomain === domain);
  if (tenant) {
    return tenant;
  }

  // Try with https:// prefix
  const httpsUrl = `https://${domain}`;
  tenant = tenants.find((t) => t.frontendDomain === httpsUrl);
  if (tenant) {
    return tenant;
  }

  // Try without protocol (in case stored domain includes protocol)
  tenant = tenants.find((t) => {
    if (!t.frontendDomain) return false;
    const storedDomain = t.frontendDomain.replace(/^https?:\/\//, '');
    return storedDomain === domain;
  });

  return tenant || null;
}
