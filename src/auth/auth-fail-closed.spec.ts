import { Test } from '@nestjs/testing';
import {
  CanActivate,
  Controller,
  Get,
  INestApplication,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { JWTAuthGuard } from './auth.guard';
import { JwtStrategy } from './strategies/jwt.strategy';
import { Public } from './decorators/public.decorator';
import { AuthService } from './auth.service';
import { AuthUser } from '../core/decorators/auth-user.decorator';
import { EventController } from '../event/event.controller';
import { EventManagementService } from '../event/services/event-management.service';
import { EventQueryService } from '../event/services/event-query.service';
import { EventRecommendationService } from '../event/services/event-recommendation.service';
import { ICalendarService } from '../event/services/ical/ical.service';
import { EventSeriesOccurrenceService } from '../event-series/services/event-series-occurrence.service';
import { EventMailService } from '../event-mail/event-mail.service';
import { GroupController } from '../group/group.controller';
import { GroupService } from '../group/group.service';
import { GroupMailService } from '../group-mail/group-mail.service';
import { GroupDIDFollowService } from '../group-did-follow/group-did-follow.service';
import { VisibilityGuard } from '../shared/guard/visibility.guard';

/**
 * Attend, join and leave act as the caller, so a bad, expired or missing
 * bearer token must get 401 and never reach the service.
 *
 * These run the real JWTAuthGuard and JwtStrategy through passport, with
 * synthetic tokens and a made-up secret, so the failure shapes are the ones
 * passport-jwt really produces. Services are mocks: "no write" means the
 * service was never called.
 */

const SECRET = 'unit-test-secret-not-a-real-one';
const OTHER_SECRET = 'some-other-secret';
const USER_ID = 42;
const TENANT_ID = 'synthetic-tenant';
const OTHER_TENANT_ID = 'another-synthetic-tenant';

@Controller('probe')
@UseGuards(JWTAuthGuard)
class ProbeController {
  @Public()
  @Get('public')
  publicRoute(@AuthUser() user: unknown) {
    return describeUser(user);
  }

  @Get('protected')
  protectedRoute(@AuthUser() user: unknown) {
    return describeUser(user);
  }
}

function describeUser(user: unknown) {
  if (user === undefined) return { user: 'undefined' };
  if (user === null) return { user: 'null' };
  if (user === false) return { user: 'false' };
  return { user: 'signed-in', id: (user as { id?: number }).id ?? null };
}

const jwt = new JwtService({});
const claims = {
  id: USER_ID,
  role: { id: 2 },
  slug: 'synthetic-user',
  sessionId: 'synthetic-session',
  tenantId: TENANT_ID,
};
const now = () => Math.floor(Date.now() / 1000);

type AuthCase = [name: string, header: string | undefined];

const validHeader = () =>
  `Bearer ${jwt.sign(claims, { secret: SECRET, expiresIn: '15m' })}`;

// Every way a presented credential can fail, plus no header at all.
const failingAuth = (): AuthCase[] => {
  const claimsWithoutId: Partial<typeof claims> = { ...claims };
  delete claimsWithoutId.id;
  const claimsWithoutTenant: Partial<typeof claims> = { ...claims };
  delete claimsWithoutTenant.tenantId;
  return [
    ['no Authorization header', undefined],
    ['Bearer garbage', 'Bearer garbage'],
    ['Bearer [object Object]', 'Bearer [object Object]'],
    ['empty Bearer', 'Bearer '],
    ['Basic scheme', 'Basic Zm9vOmJhcg=='],
    [
      'token signed with another secret',
      `Bearer ${jwt.sign(claims, { secret: OTHER_SECRET, expiresIn: '15m' })}`,
    ],
    [
      'expired token signed with the right secret',
      `Bearer ${jwt.sign(
        { ...claims, iat: now() - 3600, exp: now() - 60 },
        { secret: SECRET },
      )}`,
    ],
    [
      'right secret but no user id',
      `Bearer ${jwt.sign(claimsWithoutId, { secret: SECRET, expiresIn: '15m' })}`,
    ],
    [
      'valid token of another tenant',
      `Bearer ${jwt.sign(
        { ...claims, tenantId: OTHER_TENANT_ID },
        { secret: SECRET, expiresIn: '15m' },
      )}`,
    ],
    [
      'right secret but no tenant',
      `Bearer ${jwt.sign(claimsWithoutTenant, { secret: SECRET, expiresIn: '15m' })}`,
    ],
  ];
};
const presentedButFailing = () =>
  failingAuth().filter(([, header]) => header !== undefined);

describe('Fail-closed sign-in through passport', () => {
  const eventManagementService = {
    attendEvent: jest.fn().mockResolvedValue({ id: 1 }),
  };
  const eventQueryService = {
    showEvent: jest.fn().mockResolvedValue({ id: 1, slug: 'an-event' }),
  };
  const groupService = {
    joinGroup: jest.fn().mockResolvedValue({ id: 1 }),
    leaveGroup: jest.fn().mockResolvedValue({ id: 1 }),
  };
  const allow: CanActivate = { canActivate: () => true };

  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController, EventController, GroupController],
      providers: [
        JwtStrategy,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => (key === 'auth.secret' ? SECRET : undefined),
          },
        },
        // PermissionsGuard is real; attend declares no permissions, so it
        // never calls AuthService.
        { provide: AuthService, useValue: {} },
        { provide: EventManagementService, useValue: eventManagementService },
        { provide: EventQueryService, useValue: eventQueryService },
        { provide: EventRecommendationService, useValue: {} },
        { provide: ICalendarService, useValue: {} },
        { provide: EventSeriesOccurrenceService, useValue: {} },
        { provide: EventMailService, useValue: {} },
        { provide: GroupService, useValue: groupService },
        { provide: GroupMailService, useValue: {} },
        { provide: GroupDIDFollowService, useValue: {} },
      ],
    })
      // Visibility is not under test; it would need the event and group data.
      .overrideGuard(VisibilityGuard)
      .useValue(allow)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    // TenantGuard is global in the real app and sets this before any sign-in
    // check; here the header is taken as it is.
    app.use((req: any, _res: unknown, next: () => void) => {
      req.tenantId = req.headers['x-tenant-id'];
      next();
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  function send(
    method: 'get' | 'post' | 'delete',
    path: string,
    header: string | undefined,
    tenantId: string | undefined = TENANT_ID,
  ) {
    const req = request(app.getHttpServer())[method](path);
    if (tenantId) {
      req.set('x-tenant-id', tenantId);
    }
    if (header !== undefined) {
      req.set('Authorization', header);
    }
    return req;
  }

  describe('the guard itself', () => {
    it.each(presentedButFailing())(
      'should leave request.user null, never false, on a public route with %s',
      async (_name, header) => {
        const res = await send('get', '/probe/public', header);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ user: 'null' });
      },
    );

    it('should leave request.user unset on a public route with no header', async () => {
      const res = await send('get', '/probe/public', undefined);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ user: 'undefined' });
    });

    it.each(failingAuth())(
      'should answer 401 on a protected route with %s',
      async (_name, header) => {
        const res = await send('get', '/probe/protected', header);
        expect(res.status).toBe(401);
      },
    );

    it('should sign in a valid token on both kinds of route', async () => {
      const header = validHeader();
      for (const path of ['/probe/public', '/probe/protected']) {
        const res = await send('get', path, header);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ user: 'signed-in', id: USER_ID });
      }
    });

    it('should not sign in a valid token on a request for another tenant', async () => {
      const header = validHeader();

      const open = await send('get', '/probe/public', header, OTHER_TENANT_ID);
      expect(open.status).toBe(200);
      expect(open.body).toEqual({ user: 'null' });

      const closed = await send(
        'get',
        '/probe/protected',
        header,
        OTHER_TENANT_ID,
      );
      expect(closed.status).toBe(401);
      expect(JSON.stringify(closed.body)).not.toContain(TENANT_ID);
    });

    it('should not sign in a valid token on a request with no tenant', async () => {
      const res = await send('get', '/probe/protected', validHeader(), '');
      expect(res.status).toBe(401);
    });
  });

  describe('attend, join and leave', () => {
    const routes: Array<{
      name: string;
      method: 'post' | 'delete';
      path: string;
      okStatus: number;
      body?: Record<string, unknown>;
      service: () => jest.Mock;
      expectedArgs: unknown[];
    }> = [
      {
        name: 'POST /events/:slug/attend',
        method: 'post',
        path: '/events/an-event/attend',
        okStatus: 201,
        body: { status: 'confirmed' },
        service: () => eventManagementService.attendEvent,
        expectedArgs: ['an-event', USER_ID, { status: 'confirmed' }],
      },
      {
        name: 'POST /groups/:slug/join',
        method: 'post',
        path: '/groups/a-group/join',
        okStatus: 201,
        service: () => groupService.joinGroup,
        expectedArgs: ['a-group', USER_ID],
      },
      {
        name: 'DELETE /groups/:slug/leave',
        method: 'delete',
        path: '/groups/a-group/leave',
        okStatus: 200,
        service: () => groupService.leaveGroup,
        expectedArgs: ['a-group', USER_ID],
      },
    ];

    describe.each(routes)('$name', (route) => {
      it.each(failingAuth())(
        'should answer 401 and never reach the service with %s',
        async (_name, header) => {
          const res = await send(route.method, route.path, header).send(
            route.body ?? {},
          );
          expect(res.status).toBe(401);
          expect(route.service()).not.toHaveBeenCalled();
        },
      );

      it('should act as the signed-in caller with a valid token', async () => {
        const res = await send(route.method, route.path, validHeader()).send(
          route.body ?? {},
        );
        expect(res.status).toBe(route.okStatus);
        expect(route.service()).toHaveBeenCalledTimes(1);
        expect(route.service()).toHaveBeenCalledWith(...route.expectedArgs);
      });
    });
  });

  describe('public event page', () => {
    it.each(failingAuth())(
      'should still serve GET /events/:slug anonymously with %s',
      async (_name, header) => {
        const res = await send('get', '/events/an-event', header);
        expect(res.status).toBe(200);
        expect(eventQueryService.showEvent).toHaveBeenCalledWith(
          'an-event',
          undefined,
        );
      },
    );

    it('should pass the signed-in user to GET /events/:slug with a valid token', async () => {
      const res = await send('get', '/events/an-event', validHeader());
      expect(res.status).toBe(200);
      expect(eventQueryService.showEvent).toHaveBeenCalledWith(
        'an-event',
        USER_ID,
      );
    });
  });
});
