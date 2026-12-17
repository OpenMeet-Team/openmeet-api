import { Test } from '@nestjs/testing';
import {
  CanActivate,
  INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import request from 'supertest';
import { EventSeriesController } from './event-series.controller';
import { EventSeriesService } from '../services/event-series.service';
import { EventSeriesOccurrenceService } from '../services/event-series-occurrence.service';
import { RecurrencePatternService } from '../services/recurrence-pattern.service';
import { JWTAuthGuard } from '../../auth/auth.guard';
import { TenantGuard } from '../../tenant/tenant.guard';

/**
 * Every event series route answers 410 Gone over HTTP, before any service is
 * reached. Existing events are served by the event routes and are unchanged.
 */
describe('EventSeriesController routes', () => {
  const series = { id: 1, slug: 'a-series', name: 'A series' };
  const event = { id: 2, slug: 'an-event', name: 'An event' };

  const mockEventSeriesService = {
    create: jest.fn().mockResolvedValue(series),
    findAll: jest.fn().mockResolvedValue({ data: [series], total: 1 }),
    findByUser: jest.fn().mockResolvedValue({ data: [series], total: 1 }),
    findByGroup: jest.fn().mockResolvedValue({ data: [series], total: 1 }),
    createSeriesFromEventDto: jest.fn().mockResolvedValue(series),
    findBySlug: jest.fn().mockResolvedValue(series),
    update: jest.fn().mockResolvedValue(series),
    delete: jest.fn().mockResolvedValue(undefined),
    associateEventWithSeries: jest.fn().mockResolvedValue(event),
  };

  const mockEventSeriesOccurrenceService = {
    getUpcomingOccurrences: jest.fn().mockResolvedValue([]),
    getOrCreateOccurrence: jest.fn().mockResolvedValue(event),
    updateFutureOccurrences: jest.fn().mockResolvedValue(1),
    materializeNextOccurrence: jest.fn().mockResolvedValue(event),
  };

  const mockRecurrencePatternService = {
    generateOccurrences: jest.fn().mockReturnValue(['2099-01-05T10:00:00Z']),
  };

  const allServiceMocks = [
    ...Object.values(mockEventSeriesService),
    ...Object.values(mockEventSeriesOccurrenceService),
    ...Object.values(mockRecurrencePatternService),
  ];

  const recurrenceRule = { frequency: 'WEEKLY', interval: 1, count: 3 };

  // One entry per route on the controller.
  const routes: Array<{
    method: 'get' | 'post' | 'patch' | 'delete';
    path: string;
    body?: Record<string, unknown>;
  }> = [
    {
      method: 'post',
      path: '/event-series',
      body: {
        name: 'A series',
        recurrenceRule,
        templateEventSlug: 'an-event',
        timeZone: 'UTC',
      },
    },
    { method: 'get', path: '/event-series' },
    { method: 'get', path: '/event-series/user/1' },
    {
      method: 'post',
      path: '/event-series/create-from-event/an-event',
      body: { recurrenceRule, timeZone: 'UTC' },
    },
    { method: 'get', path: '/event-series/group/1' },
    { method: 'get', path: '/event-series/a-series' },
    { method: 'get', path: '/event-series/a-series/occurrences' },
    { method: 'get', path: '/event-series/a-series/2099-01-05' },
    {
      method: 'patch',
      path: '/event-series/a-series',
      body: { name: 'Renamed' },
    },
    { method: 'delete', path: '/event-series/a-series' },
    {
      method: 'patch',
      path: '/event-series/a-series/future-from/2099-01-05',
      body: { name: 'Renamed' },
    },
    { method: 'post', path: '/event-series/a-series/next-occurrence' },
    { method: 'post', path: '/event-series/a-series/add-event/an-event' },
    {
      method: 'post',
      path: '/event-series/preview-occurrences',
      body: {
        startDate: '2099-01-05T10:00:00Z',
        timeZone: 'UTC',
        recurrenceRule,
        count: 3,
      },
    },
  ];

  const allow: CanActivate = { canActivate: () => true };

  async function createApp(authGuard: CanActivate): Promise<INestApplication> {
    const moduleRef = await Test.createTestingModule({
      controllers: [EventSeriesController],
      providers: [
        { provide: EventSeriesService, useValue: mockEventSeriesService },
        {
          provide: EventSeriesOccurrenceService,
          useValue: mockEventSeriesOccurrenceService,
        },
        {
          provide: RecurrencePatternService,
          useValue: mockRecurrencePatternService,
        },
      ],
    })
      .overrideGuard(JWTAuthGuard)
      .useValue(authGuard)
      .overrideGuard(TenantGuard)
      .useValue(allow)
      .compile();

    const app = moduleRef.createNestApplication();
    // Stand in for the auth and tenant guards: a signed-in user on a tenant.
    app.use((req, _res, next) => {
      req.user = { id: 7 };
      req.tenantId = 'test-tenant';
      next();
    });
    await app.init();
    return app;
  }

  function send(app: INestApplication, route: (typeof routes)[number]) {
    const req = request(app.getHttpServer())[route.method](route.path);
    return route.body ? req.send(route.body) : req;
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should list every route on the controller', () => {
    const routedHandlers = Object.getOwnPropertyNames(
      EventSeriesController.prototype,
    ).filter(
      (name) =>
        name !== 'constructor' &&
        Reflect.getMetadata(
          PATH_METADATA,
          EventSeriesController.prototype[name],
        ) !== undefined,
    );

    expect(routes).toHaveLength(routedHandlers.length);
  });

  describe('for a signed-in user', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await createApp(allow);
    });

    afterAll(async () => {
      await app.close();
    });

    it.each(routes)(
      'should answer 410 Gone for $method $path',
      async (route) => {
        const response = await send(app, route);

        expect(response.status).toBe(410);
        expect(response.body.message).toMatch(
          /event series are no longer available/i,
        );
        for (const mock of allServiceMocks) {
          expect(mock).not.toHaveBeenCalled();
        }
      },
    );
  });

  describe('for a caller who is not signed in', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await createApp({
        canActivate: () => {
          throw new UnauthorizedException('Authentication required');
        },
      });
    });

    afterAll(async () => {
      await app.close();
    });

    it.each(routes)(
      'should answer 410 Gone, not 401, for $method $path',
      async (route) => {
        const response = await send(app, route);

        expect(response.status).toBe(410);
      },
    );
  });
});
