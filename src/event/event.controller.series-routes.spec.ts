import { Test } from '@nestjs/testing';
import { CanActivate, INestApplication } from '@nestjs/common';
import request from 'supertest';
import { EventController } from './event.controller';
import { EventManagementService } from './services/event-management.service';
import { EventQueryService } from './services/event-query.service';
import { EventRecommendationService } from './services/event-recommendation.service';
import { ICalendarService } from './services/ical/ical.service';
import { EventSeriesOccurrenceService } from '../event-series/services/event-series-occurrence.service';
import { EventMailService } from '../event-mail/event-mail.service';
import { JWTAuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../shared/guard/permissions.guard';
import { VisibilityGuard } from '../shared/guard/visibility.guard';

/**
 * The event routes that work on a whole series answer 410 Gone. The routes
 * for a single event, including one that belongs to a series, are unchanged.
 */
describe('EventController series routes', () => {
  const event = {
    id: 2,
    slug: 'an-event',
    name: 'An event',
    seriesSlug: 'a-series',
  };

  const mockEventManagementService = {
    update: jest.fn().mockResolvedValue({ ...event, name: 'Renamed' }),
  };
  const mockEventQueryService = {
    showEvent: jest.fn().mockResolvedValue(event),
    findEventBySlug: jest.fn().mockResolvedValue(event),
    findEventsBySeriesSlug: jest.fn().mockResolvedValue([[event], 1]),
  };
  const mockEventSeriesOccurrenceService = {
    updateFutureOccurrences: jest.fn().mockResolvedValue(1),
    getEffectiveEventForDate: jest.fn().mockResolvedValue(event),
  };

  const allow: CanActivate = { canActivate: () => true };
  let app: INestApplication;
  let signedIn = true;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [EventController],
      providers: [
        {
          provide: EventManagementService,
          useValue: mockEventManagementService,
        },
        { provide: EventQueryService, useValue: mockEventQueryService },
        { provide: EventRecommendationService, useValue: {} },
        { provide: ICalendarService, useValue: {} },
        {
          provide: EventSeriesOccurrenceService,
          useValue: mockEventSeriesOccurrenceService,
        },
        { provide: EventMailService, useValue: {} },
      ],
    })
      .overrideGuard(JWTAuthGuard)
      .useValue(allow)
      .overrideGuard(PermissionsGuard)
      .useValue(allow)
      .overrideGuard(VisibilityGuard)
      .useValue(allow)
      .compile();

    app = moduleRef.createNestApplication();
    app.use((req, _res, next) => {
      if (signedIn) {
        req.user = { id: 7 };
      }
      req.tenantId = 'test-tenant';
      next();
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    signedIn = true;
  });

  function expectNoSeriesWork() {
    expect(mockEventManagementService.update).not.toHaveBeenCalled();
    expect(
      mockEventSeriesOccurrenceService.updateFutureOccurrences,
    ).not.toHaveBeenCalled();
    expect(
      mockEventSeriesOccurrenceService.getEffectiveEventForDate,
    ).not.toHaveBeenCalled();
    expect(mockEventQueryService.findEventsBySeriesSlug).not.toHaveBeenCalled();
  }

  it('should answer 410 Gone when changing this and future occurrences', async () => {
    const response = await request(app.getHttpServer())
      .patch('/events/an-event/occurrences/2099-01-05/future')
      .send({ name: 'Renamed' });

    expect(response.status).toBe(410);
    expect(response.body.message).toMatch(
      /event series are no longer available/i,
    );
    expectNoSeriesWork();
  });

  it('should answer 410 Gone when listing the events of a series', async () => {
    const response = await request(app.getHttpServer()).get(
      '/events/series/a-series/events',
    );

    expect(response.status).toBe(410);
    expect(response.body.message).toMatch(
      /event series are no longer available/i,
    );
    expectNoSeriesWork();
  });

  it('should answer 410 Gone when listing the events of a series without signing in', async () => {
    signedIn = false;

    const response = await request(app.getHttpServer()).get(
      '/events/series/a-series/events',
    );

    expect(response.status).toBe(410);
    expectNoSeriesWork();
  });

  it('should answer 410 Gone for the effective properties of a series date', async () => {
    const response = await request(app.getHttpServer()).get(
      '/events/an-event/effective-properties?date=2099-01-05',
    );

    expect(response.status).toBe(410);
    expect(response.body.message).toMatch(
      /event series are no longer available/i,
    );
    expectNoSeriesWork();
  });

  it('should still show an event that belongs to a series', async () => {
    const response = await request(app.getHttpServer()).get('/events/an-event');

    expect(response.status).toBe(200);
    expect(response.body.slug).toBe('an-event');
    expect(response.body.seriesSlug).toBe('a-series');
  });

  it('should still update an event that belongs to a series', async () => {
    const response = await request(app.getHttpServer())
      .patch('/events/an-event')
      .send({ name: 'Renamed' });

    expect(response.status).toBe(200);
    expect(response.body.name).toBe('Renamed');
    expect(mockEventManagementService.update).toHaveBeenCalledWith(
      'an-event',
      expect.objectContaining({ name: 'Renamed' }),
      7,
      undefined,
    );
    expect(
      mockEventSeriesOccurrenceService.updateFutureOccurrences,
    ).not.toHaveBeenCalled();
  });
});
