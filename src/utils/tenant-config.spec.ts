import { UnauthorizedException } from '@nestjs/common';
import {
  assertTenantAccepted,
  checkServedTenants,
  fetchAcceptedTenants,
  getSingleTenantId,
  getTenantByFrontendDomain,
  isConfiguredTenantId,
  isTenantAccepted,
  isWellFormedTenantId,
} from './tenant-config';

const TENANTS = [
  { id: '', name: 'Public', frontendDomain: 'https://shared.example' },
  {
    id: 'tenantA',
    name: 'Tenant A',
    frontendDomain: 'https://shared.example',
  },
  { id: 'tenantB', name: 'Tenant B', frontendDomain: 'https://b.example' },
];

describe('single-tenant mode (SINGLE_TENANT_ID)', () => {
  const saved = {
    single: process.env.SINGLE_TENANT_ID,
    tenants: process.env.TENANTS_B64,
  };

  beforeEach(() => {
    delete process.env.SINGLE_TENANT_ID;
    process.env.TENANTS_B64 = Buffer.from(JSON.stringify(TENANTS)).toString(
      'base64',
    );
  });

  afterAll(() => {
    if (saved.single === undefined) delete process.env.SINGLE_TENANT_ID;
    else process.env.SINGLE_TENANT_ID = saved.single;
    if (saved.tenants === undefined) delete process.env.TENANTS_B64;
    else process.env.TENANTS_B64 = saved.tenants;
  });

  describe('getSingleTenantId', () => {
    it('should be undefined when the setting is unset, empty or blank', () => {
      expect(getSingleTenantId({})).toBeUndefined();
      expect(getSingleTenantId({ SINGLE_TENANT_ID: '' })).toBeUndefined();
      expect(getSingleTenantId({ SINGLE_TENANT_ID: '  ' })).toBeUndefined();
    });

    it('should be the configured tenant, without surrounding whitespace', () => {
      expect(getSingleTenantId({ SINGLE_TENANT_ID: 'tenantB' })).toBe(
        'tenantB',
      );
      expect(getSingleTenantId({ SINGLE_TENANT_ID: ' tenantB\n' })).toBe(
        'tenantB',
      );
    });

    it('should read process.env by default', () => {
      process.env.SINGLE_TENANT_ID = 'tenantB';
      expect(getSingleTenantId()).toBe('tenantB');
    });
  });

  describe('isTenantAccepted', () => {
    it('should accept any tenant when the setting is unset, as before', () => {
      expect(isTenantAccepted('tenantA', {})).toBe(true);
      expect(isTenantAccepted('tenantB', {})).toBe(true);
      expect(isTenantAccepted('no-such-tenant', {})).toBe(true);
      expect(isTenantAccepted(undefined, {})).toBe(true);
    });

    it('should accept only the configured tenant when the setting is set', () => {
      const env = { SINGLE_TENANT_ID: 'tenantB' };
      expect(isTenantAccepted('tenantB', env)).toBe(true);
      expect(isTenantAccepted('tenantA', env)).toBe(false);
      expect(isTenantAccepted('no-such-tenant', env)).toBe(false);
    });

    it('should accept only an exact match: no padding, case change or list', () => {
      const env = { SINGLE_TENANT_ID: 'tenantB' };
      expect(isTenantAccepted(' tenantB', env)).toBe(false);
      expect(isTenantAccepted('tenantb', env)).toBe(false);
      expect(isTenantAccepted('tenantB,tenantA', env)).toBe(false);
      expect(isTenantAccepted(['tenantB'], env)).toBe(false);
      expect(isTenantAccepted(undefined, env)).toBe(false);
      expect(isTenantAccepted('', env)).toBe(false);
    });
  });

  describe('assertTenantAccepted', () => {
    it('should let any tenant through when the setting is unset', () => {
      expect(() => assertTenantAccepted('tenantA', {})).not.toThrow();
    });

    it('should let the configured tenant through', () => {
      expect(() =>
        assertTenantAccepted('tenantB', { SINGLE_TENANT_ID: 'tenantB' }),
      ).not.toThrow();
    });

    it('should refuse another tenant with the missing-tenant 401, which names no tenant', () => {
      const env = { SINGLE_TENANT_ID: 'tenantB' };
      let thrown: unknown;
      try {
        assertTenantAccepted('tenantA', env);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(UnauthorizedException);
      const exception = thrown as UnauthorizedException;
      expect(exception.getStatus()).toBe(401);
      expect(exception.message).toBe('Tenant ID is required');
      expect(JSON.stringify(exception.getResponse())).not.toMatch(
        /tenantA|tenantB/,
      );
    });
  });

  describe('fetchAcceptedTenants', () => {
    it('should be every configured tenant when the setting is unset', () => {
      expect(fetchAcceptedTenants().map((t) => t.id)).toEqual([
        '',
        'tenantA',
        'tenantB',
      ]);
    });

    it('should be only the configured tenant when the setting is set', () => {
      process.env.SINGLE_TENANT_ID = 'tenantB';
      expect(fetchAcceptedTenants().map((t) => t.id)).toEqual(['tenantB']);
    });

    it('should be empty when the setting names a tenant that is not configured', () => {
      process.env.SINGLE_TENANT_ID = 'no-such-tenant';
      expect(fetchAcceptedTenants()).toEqual([]);
    });
  });

  describe('checkServedTenants (at startup)', () => {
    it('should say every configured tenant is served when the setting is unset', () => {
      expect(checkServedTenants({})).toBe('serving all configured tenants');
      expect(checkServedTenants({ SINGLE_TENANT_ID: ' ' })).toBe(
        'serving all configured tenants',
      );
    });

    it('should name the one tenant served when the setting is a configured tenant', () => {
      expect(checkServedTenants({ SINGLE_TENANT_ID: 'tenantB' })).toBe(
        'serving one tenant: tenantB',
      );
    });

    it('should refuse to start when the setting is not a configured tenant', () => {
      for (const singleTenantId of ['tenantC', 'tenantb', 'tenant B']) {
        expect(() =>
          checkServedTenants({ SINGLE_TENANT_ID: singleTenantId }),
        ).toThrow(/^SINGLE_TENANT_ID .* is not a configured tenant/);
      }
    });
  });

  describe('getTenantByFrontendDomain', () => {
    it('should find the first tenant with the domain when the setting is unset', () => {
      expect(getTenantByFrontendDomain('shared.example')?.id).toBe('');
      expect(getTenantByFrontendDomain('b.example')?.id).toBe('tenantB');
    });

    it('should find only the configured tenant when the setting is set', () => {
      process.env.SINGLE_TENANT_ID = 'tenantA';
      expect(getTenantByFrontendDomain('shared.example')?.id).toBe('tenantA');
      expect(getTenantByFrontendDomain('b.example')).toBeNull();
    });
  });
});

describe('tenant id checks', () => {
  const saved = process.env.TENANTS_B64;

  beforeEach(() => {
    process.env.TENANTS_B64 = Buffer.from(
      JSON.stringify([
        { id: '', name: 'Public' },
        { id: 'tenantA', name: 'A' },
        { id: 'tenant_b-2', name: 'B' },
        // A malformed id in the config is still not accepted.
        { id: 'bad"id', name: 'Bad' },
      ]),
    ).toString('base64');
  });

  afterAll(() => {
    if (saved === undefined) delete process.env.TENANTS_B64;
    else process.env.TENANTS_B64 = saved;
  });

  describe('isWellFormedTenantId', () => {
    it('should accept letters, digits, underscores and hyphens', () => {
      expect(isWellFormedTenantId('tenantA')).toBe(true);
      expect(isWellFormedTenantId('tenant_b-2')).toBe(true);
      expect(isWellFormedTenantId('lsdfaopkljdfs')).toBe(true);
    });

    it('should refuse anything else', () => {
      for (const tenantId of [
        '',
        ' tenantA',
        'tenantA ',
        'a"b',
        "a'b",
        'a;b',
        'a.b',
        'a b',
        '../x',
        'ä',
        undefined,
        null,
        ['tenantA'],
      ]) {
        expect(isWellFormedTenantId(tenantId)).toBe(false);
      }
    });
  });

  describe('isConfiguredTenantId', () => {
    it('should accept a configured tenant', () => {
      expect(isConfiguredTenantId('tenantA')).toBe(true);
      expect(isConfiguredTenantId('tenant_b-2')).toBe(true);
    });

    it('should refuse a well-formed id that is not configured', () => {
      expect(isConfiguredTenantId('probe123')).toBe(false);
      expect(isConfiguredTenantId('tenanta')).toBe(false);
    });

    it('should refuse a malformed id, even one in the config', () => {
      expect(isConfiguredTenantId('bad"id')).toBe(false);
      expect(isConfiguredTenantId('a;b')).toBe(false);
      expect(isConfiguredTenantId('../x')).toBe(false);
    });

    it('should refuse the empty id, which is not a tenant a caller may name', () => {
      expect(isConfiguredTenantId('')).toBe(false);
    });
  });
});
