import request from 'supertest';
import { TESTING_APP_URL, TESTING_TENANT_ID } from '../utils/constants';
import { createTestUser } from '../utils/functions';

/**
 * A session token counts only in the tenant it was issued for.
 *
 * Needs an API that serves two tenants, as the e2e stack does (TENANTS_B64 in
 * env-example-relational-ci). With SINGLE_TENANT_ID set the other tenant is
 * refused before any token is read; single-tenant.e2e-spec.ts covers that.
 */
jest.setTimeout(120000);

const otherTenantId = (
  JSON.parse(
    Buffer.from(process.env.TENANTS_B64 || '', 'base64').toString('utf8') ||
      '[]',
  ) as { id: string }[]
)
  .map((tenant) => tenant.id)
  .find((id) => id && id !== TESTING_TENANT_ID) as string;

(process.env.SINGLE_TENANT_ID?.trim() ? describe.skip : describe)(
  'Session tokens and tenants (e2e)',
  () => {
    const unique = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const sessions: Record<string, { token: string; refreshToken: string }> =
      {};

    const me = (tenantId: string, token: string) =>
      request(TESTING_APP_URL)
        .get('/api/v1/auth/me')
        .set('x-tenant-id', tenantId)
        .set('Authorization', `Bearer ${token}`);

    beforeAll(async () => {
      expect(otherTenantId).toBeTruthy();
      for (const tenantId of [TESTING_TENANT_ID, otherTenantId]) {
        sessions[tenantId] = await createTestUser(
          TESTING_APP_URL,
          tenantId,
          `token-tenant-${tenantId.toLowerCase()}-${unique}@example.com`,
          'Token',
          'Tenant',
        );
      }
    });

    it('should accept each token in its own tenant', async () => {
      for (const tenantId of [TESTING_TENANT_ID, otherTenantId]) {
        const res = await me(tenantId, sessions[tenantId].token);
        expect(res.status).toBe(200);
        expect(res.body.id).toBeDefined();
      }
    });

    it('should refuse each token in the other tenant', async () => {
      for (const [issuedFor, usedIn] of [
        [otherTenantId, TESTING_TENANT_ID],
        [TESTING_TENANT_ID, otherTenantId],
      ]) {
        const byHeader = await me(usedIn, sessions[issuedFor].token);
        expect(byHeader.status).toBe(401);
        expect(JSON.stringify(byHeader.body)).not.toContain(issuedFor);

        const byQuery = await request(TESTING_APP_URL)
          .get('/api/v1/auth/me')
          .query({ tenantId: usedIn })
          .set('Authorization', `Bearer ${sessions[issuedFor].token}`);
        expect(byQuery.status).toBe(401);
      }
    });

    it('should refuse a profile change with a token of the other tenant', async () => {
      const res = await request(TESTING_APP_URL)
        .patch('/api/v1/auth/me')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .set('Authorization', `Bearer ${sessions[otherTenantId].token}`)
        .send({ firstName: 'Changed' });
      expect(res.status).toBe(401);
    });

    it('should refuse a refresh token in the other tenant, and refresh it in its own', async () => {
      const refresh = (tenantId: string) =>
        request(TESTING_APP_URL)
          .post('/api/v1/auth/refresh')
          .set('x-tenant-id', tenantId)
          .set(
            'Authorization',
            `Bearer ${sessions[otherTenantId].refreshToken}`,
          );

      expect((await refresh(TESTING_TENANT_ID)).status).toBe(401);

      const own = await refresh(otherTenantId);
      expect(own.status).toBe(200);
      expect((await me(otherTenantId, own.body.token)).status).toBe(200);
      expect((await me(TESTING_TENANT_ID, own.body.token)).status).toBe(401);
    });
  },
);
