import * as fs from 'fs';
import { TenantConfig } from '../core/constants/constant';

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
  const tenants = fetchTenants();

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
