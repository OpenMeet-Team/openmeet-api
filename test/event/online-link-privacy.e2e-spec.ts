import request from 'supertest';
import { TESTING_APP_URL, TESTING_TENANT_ID } from '../utils/constants';
import { loginAsAdmin, createEvent, createTestUser } from '../utils/functions';
import { EventType } from '../../src/core/constants/constant';

jest.setTimeout(120000);

describe('Online link privacy (Issue #613)', () => {
  const link = 'https://zoom.us/j/613613613';
  let hostToken: string;
  let userToken: string;
  let slug: string;

  const getEvent = (token?: string) => {
    const req = request(TESTING_APP_URL)
      .get(`/api/events/${slug}`)
      .set('x-tenant-id', TESTING_TENANT_ID);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };

  beforeAll(async () => {
    hostToken = await loginAsAdmin();
    const user = await createTestUser(
      TESTING_APP_URL,
      TESTING_TENANT_ID,
      `online-link-${Date.now()}@test.com`,
      'Online',
      'Link',
    );
    userToken = user.token;
    const event = await createEvent(TESTING_APP_URL, hostToken, {
      name: `Online link ${Date.now()}`,
      description: 'Online link privacy',
      startDate: new Date(Date.now() + 7 * 86400000).toISOString(),
      type: EventType.Online,
      locationOnline: link,
      maxAttendees: 10,
      categories: [],
      status: 'published',
      visibility: 'public',
    });
    slug = event.slug;
  });

  it('should show the link to the host', async () => {
    const response = await getEvent(hostToken).expect(200);
    expect(response.body.locationOnline).toBe(link);
  });

  it('should not send the link to anonymous visitors', async () => {
    const response = await getEvent().expect(200);
    expect(JSON.stringify(response.body)).not.toContain(link);
    expect(response.body.hasOnlineLink).toBe(true);
  });

  it('should show the link to a user only after they RSVP', async () => {
    const before = await getEvent(userToken).expect(200);
    expect(before.body.locationOnline).toBeUndefined();

    await request(TESTING_APP_URL)
      .post(`/api/events/${slug}/attend`)
      .set('x-tenant-id', TESTING_TENANT_ID)
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect(201);

    const after = await getEvent(userToken).expect(200);
    expect(after.body.locationOnline).toBe(link);
  });
});
