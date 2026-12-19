import request from 'supertest';
import { TESTING_APP_URL, TESTING_TENANT_ID } from '../utils/constants';
import { mailDevService } from '../utils/maildev-service';
import { EmailVerificationTestHelpers } from '../utils/email-verification-helpers';
import { createEvent, createTestUser } from '../utils/functions';
import {
  EventStatus,
  EventType,
  EventVisibility,
} from '../../src/core/constants/constant';

/**
 * Signed out after an outside password reset (e2e)
 *
 * An email user's PDS password is reset at the PDS, outside OpenMeet. Their
 * RSVPs used to answer "done" with no record written. Now an RSVP that needs
 * a record is refused before anything is saved, /auth/me reports the account
 * as not active, and taking the account over through OpenMeet ends it.
 *
 * Run with: npm run snowglobe:test -- pds-signed-out
 */

const describeIfPds = process.env.PDS_URL ? describe : describe.skip;

jest.setTimeout(180000);

describeIfPds('Signed out after an outside PDS password reset (e2e)', () => {
  const app = TESTING_APP_URL;
  const pdsUrl = process.env.PDS_URL || 'http://localhost:3101';
  const runId = Date.now();
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  let serverApp: ReturnType<typeof request.agent>;
  let organizerToken: string;
  let held: { token: string; slug: string; email: string; did: string };
  let eventSlug: string;

  beforeAll(() => {
    serverApp = request.agent(app).set('x-tenant-id', TESTING_TENANT_ID);
  });

  // getEmailsSince looks 5 s back, so remember the tokens already used.
  const usedResetTokens = new Set<string>();

  /** Ask the PDS itself (not OpenMeet) for a reset token, read from mail. */
  async function requestPdsResetToken(email: string): Promise<string> {
    const since = Date.now();
    await request(pdsUrl)
      .post('/xrpc/com.atproto.server.requestPasswordReset')
      .send({ email })
      .expect(200);
    const mail = await EmailVerificationTestHelpers.waitForEmail(
      () => mailDevService.getEmailsSince(since),
      (e) =>
        e.to?.some((to) => to.address.toLowerCase() === email) &&
        e.subject?.includes('Password Reset') &&
        !usedResetTokens.has(
          EmailVerificationTestHelpers.extractPdsResetToken(e) ?? '',
        ),
      30000,
    );
    const token = EmailVerificationTestHelpers.extractPdsResetToken(mail);
    if (!token) throw new Error('No PDS reset token in the email');
    usedResetTokens.add(token);
    return token;
  }

  async function me(token: string) {
    const res = await serverApp
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    return res.body;
  }

  /** Poll until OpenMeet has made the user's PDS account; returns its DID. */
  async function waitForDid(token: string): Promise<string> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const did = (await me(token)).atprotoIdentity?.did;
      if (did) return did;
      await wait(3000);
    }
    throw new Error('AT Protocol identity was not created');
  }

  const attend = (token: string) =>
    serverApp
      .post(`/api/events/${eventSlug}/attend`)
      .set('Authorization', `Bearer ${token}`)
      .send({});

  it('should set up an organizer with a public event on their PDS, and a held account', async () => {
    const organizer = await createTestUser(
      app,
      TESTING_TENANT_ID,
      `signed-out-org-${runId}@openmeet.net`,
      'Organizer',
      `Test${runId}`,
    );
    organizerToken = organizer.token;
    const heldUser = await createTestUser(
      app,
      TESTING_TENANT_ID,
      `signed-out-held-${runId}@openmeet.net`,
      'Held',
      `Test${runId}`,
    );
    await waitForDid(organizerToken);
    held = { ...heldUser, did: await waitForDid(heldUser.token) };

    const event = await createEvent(app, organizerToken, {
      name: `Signed-out test event ${runId}`,
      description: 'An event whose RSVPs are written to the PDS',
      type: EventType.InPerson,
      location: 'Test Location',
      visibility: EventVisibility.Public,
      status: EventStatus.Published,
    });
    eventSlug = event.slug;

    let atprotoUri: string | undefined;
    for (let attempt = 0; attempt < 10 && !atprotoUri; attempt++) {
      const res = await serverApp
        .get(`/api/events/${eventSlug}`)
        .set('Authorization', `Bearer ${organizerToken}`);
      atprotoUri = res.body.atprotoUri;
      if (!atprotoUri) await wait(1000);
    }
    expect(atprotoUri).toMatch(/^at:\/\//);
  });

  it('should refuse an RSVP after the password was reset at the PDS, saving nothing', async () => {
    // The person resets their password at the PDS, outside OpenMeet
    await request(pdsUrl)
      .post('/xrpc/com.atproto.server.resetPassword')
      .send({
        token: await requestPdsResetToken(held.email),
        password: 'ChangedAtThePds123!',
      })
      .expect(200);

    const rsvp = await attend(held.token);
    expect(rsvp.status).toBe(403);
    expect(rsvp.body.message).toContain('Nothing was saved');

    // Nothing saved in OpenMeet, and no record on the PDS
    const attendees = await serverApp
      .get(`/api/events/${eventSlug}/attendees`)
      .set('Authorization', `Bearer ${organizerToken}`)
      .expect(200);
    expect(
      attendees.body.data.find((a: any) => a.user?.slug === held.slug),
    ).toBeUndefined();
    const records = await request(pdsUrl)
      .get(
        `/xrpc/com.atproto.repo.listRecords?repo=${held.did}&collection=community.lexicon.calendar.rsvp`,
      )
      .expect(200);
    expect(records.body.records).toHaveLength(0);
  });

  it('should tell the app the held account needs a sign-in', async () => {
    expect((await me(held.token)).atprotoIdentity).toMatchObject({
      isCustodial: true,
      hasActiveSession: false,
    });
  });

  it('should stop refusing once the person takes the account over, and still ask them to sign in', async () => {
    await serverApp
      .post('/api/atproto/identity/reset-pds-password')
      .set('Authorization', `Bearer ${held.token}`)
      .send({
        token: await requestPdsResetToken(held.email),
        password: 'TakenOverPassword123!',
      })
      .expect(200);
    // The account is theirs now: OpenMeet writes records for it only after
    // they sign in with it, so the app keeps asking (no sign-in here).
    expect((await me(held.token)).atprotoIdentity).toMatchObject({
      isCustodial: false,
      hasActiveSession: false,
    });

    await attend(held.token).expect(201);
  });
});
