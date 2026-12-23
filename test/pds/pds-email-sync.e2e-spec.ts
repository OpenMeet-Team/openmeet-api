import request from 'supertest';
import {
  TESTING_APP_URL,
  TESTING_PDS_ADMIN_PASSWORD,
  TESTING_PDS_HANDLE_DOMAIN,
  TESTING_PDS_INVITE_CODE,
  TESTING_PDS_URL,
  TESTING_TENANT_ID,
} from '../utils/constants';
import { EmailVerificationTestHelpers } from '../utils/email-verification-helpers';
import { mailDevService } from '../utils/maildev-service';

/**
 * A member who confirms a new email address keeps one address on both sides:
 * the OpenMeet user and the PDS account OpenMeet holds for them. If the PDS
 * refuses the address, neither side changes.
 *
 * Prerequisites: a running PDS and MailDev (npm run snowglobe:test -- pds-email-sync)
 */
jest.setTimeout(120000);

const describeIfPds = process.env.PDS_URL ? describe : describe.skip;

describeIfPds(
  'Confirmed email change reaches the held PDS account (e2e)',
  () => {
    const runId = Date.now();
    const password = 'TestPassword123!';
    const firstEmail = `email-sync-${runId}@openmeet.net`;
    const newEmail = `email-sync-new-${runId}@openmeet.net`;
    const takenEmail = `email-sync-taken-${runId}@openmeet.net`;

    let api: request.SuperAgentTest;
    let token: string;
    let did: string;

    const sentTo = (email: string) => (mail: { to?: { address: string }[] }) =>
      !!mail.to?.some((to) => to.address.toLowerCase() === email);

    const pdsEmail = async (): Promise<string> => {
      const response = await request(TESTING_PDS_URL)
        .get('/xrpc/com.atproto.admin.getAccountInfo')
        .query({ did })
        .auth('admin', TESTING_PDS_ADMIN_PASSWORD)
        .expect(200);
      return response.body.email;
    };

    const openMeetEmail = async (): Promise<string> => {
      const response = await api
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      return response.body.email;
    };

    /** Ask for the change in the profile and return the hash from the emailed link. */
    const requestChange = async (email: string): Promise<string> => {
      await api
        .patch('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .send({ email })
        .expect(200);
      const mail = await EmailVerificationTestHelpers.waitForEmail(
        () => mailDevService.getEmails(),
        (m) => sentTo(email)(m) && /confirm-new-email\?hash=/.test(m.text),
        30000,
      );
      const hash = mail.text.match(/confirm-new-email\?hash=([^\s\]]+)/)?.[1];
      expect(hash).toBeDefined();
      return hash!;
    };

    beforeAll(async () => {
      api = request
        .agent(TESTING_APP_URL)
        .set('x-tenant-id', TESTING_TENANT_ID);

      await api
        .post('/api/v1/auth/email/register')
        .send({
          email: firstEmail,
          password,
          firstName: 'Email',
          lastName: `Sync${runId}`,
        })
        .expect(201);
      const mail = await EmailVerificationTestHelpers.waitForEmail(
        () => mailDevService.getEmails(),
        sentTo(firstEmail),
        30000,
      );
      await api
        .post('/api/v1/auth/verify-email-code')
        .send({
          email: firstEmail,
          code: EmailVerificationTestHelpers.extractVerificationCode(mail),
        })
        .expect(200);
      const login = await api
        .post('/api/v1/auth/email/login')
        .send({ email: firstEmail, password })
        .expect(200);
      token = login.body.token;

      // The PDS account is made in the background.
      for (let attempt = 0; attempt < 20 && !did; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const identity = await api
          .get('/api/atproto/identity')
          .set('Authorization', `Bearer ${token}`);
        if (identity.body?.did) {
          expect(identity.body.isCustodial).toBe(true);
          did = identity.body.did;
        }
      }
      expect(did).toBeDefined();
    });

    it('should start with the same address on both sides', async () => {
      expect(await openMeetEmail()).toBe(firstEmail);
      expect(await pdsEmail()).toBe(firstEmail);
    });

    it('should change nothing until the link is used', async () => {
      const hash = await requestChange(newEmail);
      expect(await openMeetEmail()).toBe(firstEmail);
      expect(await pdsEmail()).toBe(firstEmail);

      await api
        .post('/api/v1/auth/email/confirm/new')
        .send({ hash })
        .expect(204);
      expect(await openMeetEmail()).toBe(newEmail);
      expect(await pdsEmail()).toBe(newEmail);
    });

    it('should keep both old addresses when the PDS refuses the new one', async () => {
      // An account OpenMeet does not know already holds this address on the PDS.
      await request(TESTING_PDS_URL)
        .post('/xrpc/com.atproto.server.createAccount')
        .send({
          email: takenEmail,
          handle: `es${runId.toString(36)}${TESTING_PDS_HANDLE_DOMAIN.split(',')[0]}`,
          password,
          inviteCode: TESTING_PDS_INVITE_CODE,
        })
        .expect(200);

      const hash = await requestChange(takenEmail);
      await api
        .post('/api/v1/auth/email/confirm/new')
        .send({ hash })
        .expect(503);
      expect(await openMeetEmail()).toBe(newEmail);
      expect(await pdsEmail()).toBe(newEmail);
    });
  },
);
