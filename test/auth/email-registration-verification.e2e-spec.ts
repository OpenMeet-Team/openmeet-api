import request from 'supertest';
import {
  TESTING_APP_URL,
  TESTING_OTHER_TENANT_ID,
  TESTING_TENANT_ID,
  TESTING_USER_EMAIL,
} from '../utils/constants';
import { mailDevService } from '../utils/maildev-service';
import { EmailVerificationTestHelpers } from '../utils/email-verification-helpers';

jest.setTimeout(60000);

describe('Email Registration Verification (e2e)', () => {
  const app = TESTING_APP_URL;

  describe('Registration Flow', () => {
    it('should create INACTIVE user and send verification email (no login)', async () => {
      const email = `test-${Date.now()}@example.com`;

      // Register new user
      const response = await request(app)
        .post('/api/v1/auth/email/register')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({
          email,
          password: 'Pass123!',
          firstName: 'Test',
          lastName: 'User',
        })
        .expect(201);

      // ASSERT: No tokens returned (user not logged in)
      expect(response.body.token).toBeUndefined();
      expect(response.body.refreshToken).toBeUndefined();

      // ASSERT: Response indicates email verification needed
      expect(response.body.message).toMatch(/verify/i);

      // ASSERT: Verification email sent
      const emails = await mailDevService.getEmailsByRecipient(email);
      expect(emails.length).toBeGreaterThan(0);

      const verificationEmail =
        await mailDevService.getMostRecentEmailByRecipient(email);
      expect(verificationEmail).not.toBeNull();

      // ASSERT: Email contains 6-digit verification code
      EmailVerificationTestHelpers.assertHasVerificationCode(
        verificationEmail!,
      );
      EmailVerificationTestHelpers.assertSentTo(verificationEmail!, email);
    });

    it('should NOT allow login with unverified account', async () => {
      // Create unverified user
      const email = `test-${Date.now()}@example.com`;
      await request(app)
        .post('/api/v1/auth/email/register')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({
          email,
          password: 'Pass123!',
          firstName: 'Test',
          lastName: 'User',
        })
        .expect(201);

      // Try to login with unverified account
      const response = await request(app)
        .post('/api/v1/auth/email/login')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ email, password: 'Pass123!' })
        .expect(422);

      // ASSERT: Error message mentions verification
      expect(response.body.errors.email).toMatch(/Email not verified/i);
      expect(response.body.errors.email_not_verified).toBe(true);
    });

    it('should verify email and activate user account', async () => {
      // Register new user
      const email = `test-${Date.now()}@example.com`;
      await request(app)
        .post('/api/v1/auth/email/register')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({
          email,
          password: 'Pass123!',
          firstName: 'Test',
          lastName: 'User',
        })
        .expect(201);

      // Get verification code from email
      const verificationEmail =
        await mailDevService.getMostRecentEmailByRecipient(email);
      expect(verificationEmail).not.toBeNull();

      const code = EmailVerificationTestHelpers.extractVerificationCode(
        verificationEmail!,
      );
      expect(code).not.toBeNull();

      // Verify email with code
      const verifyResponse = await request(app)
        .post('/api/v1/auth/verify-email-code')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ email, code })
        .expect(200);

      // ASSERT: User is now logged in (tokens returned)
      expect(verifyResponse.body.token).toBeDefined();
      expect(verifyResponse.body.refreshToken).toBeDefined();
      expect(verifyResponse.body.user.email).toBe(email);

      // ASSERT: Can now login normally
      const loginResponse = await request(app)
        .post('/api/v1/auth/email/login')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ email, password: 'Pass123!' })
        .expect(200);

      expect(loginResponse.body.token).toBeDefined();
      expect(loginResponse.body.user.email).toBe(email);
    });

    it('should reject invalid verification code', async () => {
      // Register new user
      const email = `test-${Date.now()}@example.com`;
      await request(app)
        .post('/api/v1/auth/email/register')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({
          email,
          password: 'Pass123!',
          firstName: 'Test',
          lastName: 'User',
        })
        .expect(201);

      // Try to verify with wrong code
      const response = await request(app)
        .post('/api/v1/auth/verify-email-code')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ email, code: '000000' })
        .expect(422);

      // ASSERT: Error message indicates invalid code
      expect(response.body.errors.code).toMatch(/invalid|code/i);
    });

    it('should reject verification code for wrong email', async () => {
      // Register first user
      const email1 = `test-${Date.now()}@example.com`;
      await request(app)
        .post('/api/v1/auth/email/register')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({
          email: email1,
          password: 'Pass123!',
          firstName: 'Test',
          lastName: 'User',
        })
        .expect(201);

      // Get code for first user
      const verificationEmail =
        await mailDevService.getMostRecentEmailByRecipient(email1);
      const code = EmailVerificationTestHelpers.extractVerificationCode(
        verificationEmail!,
      );

      // Try to use code with different email
      const email2 = `other-${Date.now()}@example.com`;
      const response = await request(app)
        .post('/api/v1/auth/verify-email-code')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ email: email2, code })
        .expect(422);

      // ASSERT: Error indicates code doesn't match
      expect(response.body.errors.code).toMatch(/invalid|code/i);
    });
  });

  describe('Tenant binding', () => {
    // The fields a client sees, without the timestamp
    const errorShape = (body: any) => ({
      statusCode: body.statusCode,
      message: body.message,
      errors: body.errors,
    });

    it('should refuse a code issued in another tenant, with the same error as a wrong code', async () => {
      // The seeded test user exists in both tenants under the same email
      // and, since both tenants are seeded alike, the same id.
      const email = TESTING_USER_EMAIL;
      const codesMailed = async () =>
        (await mailDevService.getEmailsByRecipient(email))
          .map((mail) =>
            EmailVerificationTestHelpers.extractVerificationCode(mail),
          )
          .filter((mailed): mailed is string => mailed !== null);

      // A code the other tenant has just mailed: one not in the mailbox before.
      const newCode = async (): Promise<string> => {
        const before = await codesMailed();
        await request(app)
          .post('/api/v1/auth/request-login-code')
          .set('x-tenant-id', TESTING_OTHER_TENANT_ID)
          .send({ email })
          .expect(200);
        for (let attempt = 0; attempt < 20; attempt++) {
          const fresh = (await codesMailed()).find((c) => !before.includes(c));
          if (fresh) return fresh;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        throw new Error('No new sign-in code was mailed');
      };
      const code = await newCode();

      const wrongCode = await request(app)
        .post('/api/v1/auth/verify-email-code')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ email, code: '000000' })
        .expect(422);

      const crossTenant = await request(app)
        .post('/api/v1/auth/verify-email-code')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ email, code })
        .expect(422);

      expect(crossTenant.body.token).toBeUndefined();
      expect(errorShape(crossTenant.body)).toEqual(errorShape(wrongCode.body));

      // A code got the same way signs in where it was issued, so the refusal
      // above is about the tenant and not a bad code. It has to be a second
      // one: any attempt with the right email uses a code up.
      const ownTenant = await request(app)
        .post('/api/v1/auth/verify-email-code')
        .set('x-tenant-id', TESTING_OTHER_TENANT_ID)
        .send({ email, code: await newCode() })
        .expect(200);
      expect(ownTenant.body.token).toBeDefined();
    });
  });
});
