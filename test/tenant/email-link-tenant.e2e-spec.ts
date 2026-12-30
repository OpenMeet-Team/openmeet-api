import request from 'supertest';
import { TESTING_APP_URL, TESTING_TENANT_ID } from '../utils/constants';
import { createTestUser } from '../utils/functions';
import { mailDevService } from '../utils/maildev-service';

/**
 * A password-reset or email-change link counts only in the tenant that sent it.
 *
 * Needs an API that serves two tenants, as the e2e stack does (TENANTS_B64 in
 * env-example-relational-ci). With SINGLE_TENANT_ID set the other tenant is
 * refused before any link is read; single-tenant.e2e-spec.ts covers that.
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
  'Emailed links and tenants (e2e)',
  () => {
    const unique = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const email = `link-tenant-${unique}@example.com`;
    const newEmail = `link-tenant-new-${unique}@example.com`;
    const newPassword = 'Another@1234';
    let token: string;

    const post = (path: string, tenantId: string, body: object) =>
      request(TESTING_APP_URL)
        .post(`/api/v1/auth/${path}`)
        .set('x-tenant-id', tenantId)
        .send(body);

    // The link's token, from the newest mail to this address that has one.
    async function linkHash(to: string, page: string): Promise<string> {
      const pattern = new RegExp(`${page}\\?hash=([A-Za-z0-9._-]+)`);
      for (let attempt = 0; attempt < 20; attempt++) {
        for (const mail of await mailDevService.getEmailsByRecipient(to)) {
          const match = mail.text?.match(pattern);
          if (match) return match[1];
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new Error(`No ${page} link was mailed to ${to}`);
    }

    // The account and its links belong to the other tenant.
    beforeAll(async () => {
      expect(otherTenantId).toBeTruthy();
      ({ token } = await createTestUser(
        TESTING_APP_URL,
        otherTenantId,
        email,
        'Link',
        'Tenant',
      ));
    });

    it('should refuse a password-reset link in another tenant, and accept it in its own', async () => {
      await post('forgot/password', otherTenantId, { email }).expect(204);
      const hash = await linkHash(email, 'password-change');

      const refused = await post('reset/password', TESTING_TENANT_ID, {
        hash,
        password: newPassword,
      });
      expect(refused.status).toBe(422);
      expect(refused.body.errors.hash).toBe('invalidHash');

      await post('reset/password', otherTenantId, {
        hash,
        password: newPassword,
      }).expect(204);
      const login = await post('email/login', otherTenantId, {
        email,
        password: newPassword,
      });
      expect(login.status).toBe(200);
      token = login.body.token;
    });

    it('should refuse an email-change link in another tenant, and accept it in its own', async () => {
      await request(TESTING_APP_URL)
        .patch('/api/v1/auth/me')
        .set('x-tenant-id', otherTenantId)
        .set('Authorization', `Bearer ${token}`)
        .send({ email: newEmail })
        .expect(200);
      const hash = await linkHash(newEmail, 'confirm-new-email');

      for (const path of ['email/confirm/new', 'email/confirm']) {
        const refused = await post(path, TESTING_TENANT_ID, { hash });
        expect(refused.status).toBe(422);
        expect(refused.body.errors.hash).toBe('invalidHash');
      }

      await post('email/confirm/new', otherTenantId, { hash }).expect(204);
      const me = await request(TESTING_APP_URL)
        .get('/api/v1/auth/me')
        .set('x-tenant-id', otherTenantId)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(me.body.email).toBe(newEmail);
    });
  },
);
