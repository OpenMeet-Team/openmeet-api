import { isConfiguredTenantId, isWellFormedTenantId } from './tenant-config';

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
