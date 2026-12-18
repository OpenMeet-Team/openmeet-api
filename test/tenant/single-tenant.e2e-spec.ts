import request from 'supertest';
import { TESTING_APP_URL, TESTING_TENANT_ID } from '../utils/constants';

/**
 * SINGLE_TENANT_ID: the API serves one tenant and refuses the others.
 *
 * The API and this spec run in one container with one environment
 * (startup.relational.ci.sh), so SINGLE_TENANT_ID here is the API's. The e2e
 * stack configures several tenants (TENANTS_B64 in env-example-relational-ci).
 * A normal run leaves the setting unset; to run the "set" half:
 *
 *   SINGLE_TENANT_ID=ciTenantB npm run snowglobe:test -- single-tenant
 */
const servedTenantId = process.env.SINGLE_TENANT_ID?.trim() || undefined;

// Another tenant the stack configures, so a refusal is not just "unknown".
const otherTenantId = (
  JSON.parse(
    Buffer.from(process.env.TENANTS_B64 || '', 'base64').toString('utf8') ||
      '[]',
  ) as { id: string }[]
)
  .map((tenant) => tenant.id)
  .find((id) => id && id !== TESTING_TENANT_ID) as string;

// A tenant route that needs nothing but a tenant.
const TENANT_ROUTE = '/api/home/guest';

describe('Single-tenant mode (e2e)', () => {
  it('should have a second configured tenant to name', () => {
    expect(otherTenantId).toBeTruthy();
  });

  (servedTenantId ? describe.skip : describe)(
    'with SINGLE_TENANT_ID unset',
    () => {
      it('should serve another configured tenant, as before', async () => {
        await request(TESTING_APP_URL)
          .get(TENANT_ROUTE)
          .set('x-tenant-id', otherTenantId)
          .expect(200);
      });
    },
  );

  (servedTenantId ? describe : describe.skip)(
    'with SINGLE_TENANT_ID set',
    () => {
      it('should be set to the tenant the e2e tests use', () => {
        expect(servedTenantId).toBe(TESTING_TENANT_ID);
      });

      it('should serve the configured tenant', async () => {
        await request(TESTING_APP_URL)
          .get(TENANT_ROUTE)
          .set('x-tenant-id', TESTING_TENANT_ID)
          .expect(200);
      });

      it('should refuse another configured tenant by header, naming no tenant', async () => {
        const res = await request(TESTING_APP_URL)
          .get(TENANT_ROUTE)
          .set('x-tenant-id', otherTenantId)
          .expect(401);

        expect(res.body.message).toBe('Tenant ID is required');
        expect(JSON.stringify(res.body)).not.toContain(otherTenantId);
        expect(JSON.stringify(res.body)).not.toContain(TESTING_TENANT_ID);
      });

      it('should refuse a tenant that is not configured the same way', async () => {
        const res = await request(TESTING_APP_URL)
          .get(TENANT_ROUTE)
          .set('x-tenant-id', 'no-such-tenant')
          .expect(401);

        expect(res.body.message).toBe('Tenant ID is required');
      });

      it('should refuse another tenant by query, alone or beside the configured header', async () => {
        await request(TESTING_APP_URL)
          .get(TENANT_ROUTE)
          .query({ tenantId: otherTenantId })
          .expect(401);

        await request(TESTING_APP_URL)
          .get(TENANT_ROUTE)
          .set('x-tenant-id', TESTING_TENANT_ID)
          .query({ tenantId: otherTenantId })
          .expect(401);
      });

      it('should still refuse a request that names no tenant, as before', async () => {
        const res = await request(TESTING_APP_URL)
          .get(TENANT_ROUTE)
          .expect(401);
        expect(res.body.message).toBe('Tenant ID is required');
      });

      it('should refuse another tenant in the path of a tenant-public route', async () => {
        const res = await request(TESTING_APP_URL)
          .get(`/api/v1/auth/bluesky/t/${otherTenantId}/client-metadata.json`)
          .expect(401);

        expect(res.body.message).toBe('Tenant ID is required');
      });

      it('should send an OAuth state naming another tenant to the missing-tenant error page', async () => {
        const state = Buffer.from(
          JSON.stringify({
            tenantId: otherTenantId,
            platform: 'web',
            nonce: 'e2e',
          }),
        ).toString('base64');

        const res = await request(TESTING_APP_URL)
          .get('/api/v1/auth/google/callback')
          .query({ code: 'not-a-real-code', state })
          .expect(302);

        expect(res.headers.location).toBe(
          '/auth/error?message=Missing+tenant+information',
        );
      });
    },
  );
});
