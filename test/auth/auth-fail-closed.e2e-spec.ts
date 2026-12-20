import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import {
  TESTING_APP_URL,
  TESTING_ADMIN_EMAIL,
  TESTING_ADMIN_PASSWORD,
  TESTING_USER_EMAIL,
  TESTING_USER_PASSWORD,
  TESTING_TENANT_ID,
} from '../utils/constants';
import {
  getAuthToken,
  createEvent,
  createGroup,
  createTestUser,
  getCurrentUser,
} from '../utils/functions';
import {
  EventStatus,
  EventType,
  EventVisibility,
  GroupStatus,
  GroupVisibility,
} from '../../src/core/constants/constant';

// Attend, join and leave act as the caller. These tests pin the fail-closed
// contract: every failed or missing sign-in gets 401 and writes nothing, and
// a valid session acts only as itself. All users, groups and events here are
// made by the test.
jest.setTimeout(120000);

type AuthCase = { name: string; header?: () => string };

describe('Fail-closed sign-in on attend, join and leave (e2e)', () => {
  const app = TESTING_APP_URL;
  const jwt = new JwtService({});
  const unique = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  let ownerToken: string;
  let adminSlug: string; // the seeded test admin, who must never be added
  let ownerSlug: string;
  let member: { token: string; slug: string };
  let caller: { token: string; slug: string };

  let publicEvent: any;
  let membersOnlyEvent: any;
  let privateGroupEvent: any;
  let group: any;

  const createdEventSlugs: string[] = [];

  // Tokens that must never sign anyone in. The secret-based ones are made
  // from the caller's own valid token so only the failure under test differs.
  function secret(): string {
    const value = process.env.AUTH_JWT_SECRET;
    if (!value) {
      throw new Error(
        'AUTH_JWT_SECRET is not set for the test process; the expired and no-id cases need the API secret',
      );
    }
    return value;
  }
  function callerClaims(): Record<string, unknown> {
    const claims = { ...(jwt.decode(caller.token) as Record<string, unknown>) };
    delete claims.iat;
    delete claims.exp;
    return claims;
  }
  const badAuth: AuthCase[] = [
    { name: 'no Authorization header' },
    { name: 'Bearer garbage', header: () => 'Bearer garbage' },
    { name: 'Bearer [object Object]', header: () => 'Bearer [object Object]' },
    { name: 'empty Bearer', header: () => 'Bearer ' },
    { name: 'Basic scheme', header: () => 'Basic Zm9vOmJhcg==' },
    {
      name: 'token signed with another secret',
      header: () =>
        `Bearer ${jwt.sign(callerClaims(), {
          secret: `not-the-api-secret-${unique}`,
          expiresIn: '15m',
        })}`,
    },
    {
      name: 'expired token signed with the API secret',
      header: () => {
        const now = Math.floor(Date.now() / 1000);
        return `Bearer ${jwt.sign(
          { ...callerClaims(), iat: now - 3600, exp: now - 60 },
          { secret: secret() },
        )}`;
      },
    },
    {
      name: 'valid signature but no user id',
      header: () => {
        const claims = callerClaims();
        delete claims.id;
        return `Bearer ${jwt.sign(claims, { secret: secret(), expiresIn: '15m' })}`;
      },
    },
  ];

  function withAuth(req: request.Test, authCase: AuthCase): request.Test {
    req.set('x-tenant-id', TESTING_TENANT_ID);
    if (authCase.header) {
      req.set('Authorization', authCase.header());
    }
    return req;
  }

  async function attendeeSlugs(slug: string): Promise<string[]> {
    const res = await request(app)
      .get(`/api/events/${slug}/attendees?page=1&limit=100`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-tenant-id', TESTING_TENANT_ID);
    expect(res.status).toBe(200);
    const rows = Array.isArray(res.body) ? res.body : res.body.data;
    return rows.map((row: any) => row.user?.slug).sort();
  }

  async function memberSlugs(slug: string): Promise<string[]> {
    const res = await request(app)
      .get(`/api/groups/${slug}/members`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-tenant-id', TESTING_TENANT_ID);
    expect(res.status).toBe(200);
    return res.body.map((row: any) => row.user?.slug).sort();
  }

  async function newEvent(overrides: Record<string, unknown>) {
    const start = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const event = await createEvent(app, ownerToken, {
      name: `Fail-closed ${unique}`,
      description: 'Synthetic event for the fail-closed sign-in tests',
      type: EventType.Online,
      locationOnline: 'https://example.com/meeting',
      startDate: start.toISOString(),
      endDate: new Date(start.getTime() + 3600000).toISOString(),
      maxAttendees: 100,
      categories: [],
      status: EventStatus.Published,
      timeZone: 'UTC',
      ...overrides,
    });
    createdEventSlugs.push(event.slug);
    return event;
  }

  beforeAll(async () => {
    const adminToken = await getAuthToken(
      app,
      TESTING_ADMIN_EMAIL,
      TESTING_ADMIN_PASSWORD,
    );
    adminSlug = (await getCurrentUser(app, TESTING_TENANT_ID, adminToken)).slug;
    ownerToken = await getAuthToken(
      app,
      TESTING_USER_EMAIL,
      TESTING_USER_PASSWORD,
    );
    ownerSlug = (await getCurrentUser(app, TESTING_TENANT_ID, ownerToken)).slug;
    expect(ownerSlug).not.toBe(adminSlug);

    member = await createTestUser(
      app,
      TESTING_TENANT_ID,
      `failclosed-member-${unique}@openmeet.net`,
      'Failclosed',
      'Member',
    );
    caller = await createTestUser(
      app,
      TESTING_TENANT_ID,
      `failclosed-caller-${unique}@openmeet.net`,
      'Failclosed',
      'Caller',
    );

    group = await createGroup(app, ownerToken, {
      name: `Fail-closed group ${unique}`,
      description: 'Synthetic group for the fail-closed sign-in tests',
      status: GroupStatus.Published,
      visibility: GroupVisibility.Public,
    });
    const memberJoin = await request(app)
      .post(`/api/groups/${group.slug}/join`)
      .set('Authorization', `Bearer ${member.token}`)
      .set('x-tenant-id', TESTING_TENANT_ID);
    expect(memberJoin.status).toBe(201);

    publicEvent = await newEvent({ visibility: EventVisibility.Public });
    membersOnlyEvent = await newEvent({
      group: group.id,
      visibility: EventVisibility.Public,
      requireGroupMembership: true,
    });
    privateGroupEvent = await newEvent({
      group: group.id,
      visibility: EventVisibility.Private,
    });
  });

  afterAll(async () => {
    for (const slug of createdEventSlugs) {
      await request(app)
        .delete(`/api/events/${slug}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-tenant-id', TESTING_TENANT_ID);
    }
    if (group?.slug) {
      await request(app)
        .delete(`/api/groups/${group.slug}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('x-tenant-id', TESTING_TENANT_ID);
    }
  });

  describe('rejected sign-in gets 401 and writes nothing', () => {
    it.each([
      ['public event', () => publicEvent],
      ['members-only group event', () => membersOnlyEvent],
      ['private group event', () => privateGroupEvent],
    ])(
      'should refuse POST /events/:slug/attend on a %s',
      async (_label, eventOf) => {
        const event = eventOf();
        const before = await attendeeSlugs(event.slug);
        expect(before).not.toContain(adminSlug);

        for (const authCase of badAuth) {
          const res = await withAuth(
            request(app).post(`/api/events/${event.slug}/attend`),
            authCase,
          ).send({ status: 'confirmed' });
          expect({ case: authCase.name, status: res.status }).toEqual({
            case: authCase.name,
            status: 401,
          });
        }

        const after = await attendeeSlugs(event.slug);
        expect(after).toEqual(before);
        expect(after).not.toContain(adminSlug);
      },
    );

    it('should refuse POST /groups/:slug/join', async () => {
      const before = await memberSlugs(group.slug);
      expect(before).not.toContain(adminSlug);

      for (const authCase of badAuth) {
        const res = await withAuth(
          request(app).post(`/api/groups/${group.slug}/join`),
          authCase,
        );
        expect({ case: authCase.name, status: res.status }).toEqual({
          case: authCase.name,
          status: 401,
        });
      }

      const after = await memberSlugs(group.slug);
      expect(after).toEqual(before);
      expect(after).not.toContain(adminSlug);
    });

    it('should refuse DELETE /groups/:slug/leave and delete no member', async () => {
      const before = await memberSlugs(group.slug);
      expect(before).toEqual(expect.arrayContaining([ownerSlug, member.slug]));

      for (const authCase of badAuth) {
        const res = await withAuth(
          request(app).delete(`/api/groups/${group.slug}/leave`),
          authCase,
        );
        expect({ case: authCase.name, status: res.status }).toEqual({
          case: authCase.name,
          status: 401,
        });
      }

      expect(await memberSlugs(group.slug)).toEqual(before);
    });
  });

  describe('a valid session acts as itself', () => {
    // Control for the expired and no-id cases: the same claims re-signed with
    // the same secret and a future expiry are accepted, so those cases fail
    // for the reason they name and not because the test has the wrong secret.
    it('should accept the caller claims re-signed with the API secret', async () => {
      const res = await request(app)
        .get('/api/v1/auth/me')
        .set(
          'Authorization',
          `Bearer ${jwt.sign(callerClaims(), { secret: secret(), expiresIn: '15m' })}`,
        )
        .set('x-tenant-id', TESTING_TENANT_ID);
      expect(res.status).toBe(200);
      expect(res.body.slug).toBe(caller.slug);
    });

    it('should attend as the caller and no one else', async () => {
      const res = await request(app)
        .post(`/api/events/${publicEvent.slug}/attend`)
        .set('Authorization', `Bearer ${caller.token}`)
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ status: 'confirmed' });
      expect(res.status).toBe(201);

      const slugs = await attendeeSlugs(publicEvent.slug);
      expect(slugs).toContain(caller.slug);
      expect(slugs).not.toContain(adminSlug);
    });

    it('should add the caller on join and remove only the caller on leave', async () => {
      const before = await memberSlugs(group.slug);

      const join = await request(app)
        .post(`/api/groups/${group.slug}/join`)
        .set('Authorization', `Bearer ${caller.token}`)
        .set('x-tenant-id', TESTING_TENANT_ID);
      expect(join.status).toBe(201);
      const joined = await memberSlugs(group.slug);
      expect(joined).toEqual([...before, caller.slug].sort());

      const leave = await request(app)
        .delete(`/api/groups/${group.slug}/leave`)
        .set('Authorization', `Bearer ${caller.token}`)
        .set('x-tenant-id', TESTING_TENANT_ID);
      expect(leave.status).toBe(200);
      expect(await memberSlugs(group.slug)).toEqual(before);
    });
  });

  describe('public pages keep their anonymous behaviour', () => {
    it.each(badAuth.map((authCase) => [authCase.name, authCase]))(
      'should serve GET /events/:slug anonymously with %s',
      async (_name, authCase) => {
        const res = await withAuth(
          request(app).get(`/api/events/${publicEvent.slug}`),
          authCase as AuthCase,
        );
        expect(res.status).toBe(200);
        expect(res.body.slug).toBe(publicEvent.slug);
      },
    );

    it('should serve GET /groups/:slug anonymously with a bad token', async () => {
      const res = await request(app)
        .get(`/api/groups/${group.slug}`)
        .set('Authorization', 'Bearer garbage')
        .set('x-tenant-id', TESTING_TENANT_ID);
      expect(res.status).toBe(200);
      expect(res.body.slug).toBe(group.slug);
    });

    it('should still refuse a bad token on a protected page', async () => {
      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer garbage')
        .set('x-tenant-id', TESTING_TENANT_ID);
      expect(res.status).toBe(401);
    });
  });
});
