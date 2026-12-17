import request from 'supertest';
import { TESTING_APP_URL, TESTING_TENANT_ID } from '../utils/constants';
import { loginAsTester, createEvent, updateEvent } from '../utils/functions';
import { EventType } from '../../src/core/constants/constant';

jest.setTimeout(60000);

/**
 * Event series are no longer available. The series routes answer 410 Gone,
 * an event cannot be created or changed into a series (400), and the series
 * meta page is not served (404). Ordinary events work as before.
 */
describe('Event series are no longer available (e2e)', () => {
  const seriesUnavailable = /event series are no longer available/i;
  const recurrenceRule = { frequency: 'WEEKLY', interval: 1, count: 3 };

  let token: string;
  let event: { slug: string; seriesSlug: string | null };
  const createdSlugs: string[] = [];

  function startDate(daysAhead: number): string {
    const date = new Date();
    date.setDate(date.getDate() + daysAhead);
    date.setHours(18, 0, 0, 0);
    return date.toISOString();
  }

  function eventPayload(name: string) {
    const start = startDate(7);
    return {
      name,
      description: 'An ordinary event',
      type: EventType.InPerson,
      location: 'Test Location',
      startDate: start,
      endDate: new Date(new Date(start).getTime() + 3600000).toISOString(),
      maxAttendees: 10,
      categories: [],
      timeZone: 'UTC',
    };
  }

  beforeAll(async () => {
    token = await loginAsTester();
    event = await createEvent(
      TESTING_APP_URL,
      token,
      eventPayload(`Series freeze event ${Date.now()}`),
    );
    createdSlugs.push(event.slug);
  });

  afterAll(async () => {
    for (const slug of createdSlugs) {
      await request(TESTING_APP_URL)
        .delete(`/api/events/${slug}`)
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID);
    }
  });

  describe('series routes', () => {
    const seriesRoutes: Array<{
      method: 'get' | 'post' | 'patch' | 'delete';
      path: string;
      body?: Record<string, unknown>;
    }> = [
      {
        method: 'post',
        path: '/api/event-series',
        body: { name: 'A series', recurrenceRule, timeZone: 'UTC' },
      },
      { method: 'get', path: '/api/event-series' },
      { method: 'get', path: '/api/event-series/user/1' },
      {
        method: 'post',
        path: '/api/event-series/create-from-event/any-event',
        body: { recurrenceRule, timeZone: 'UTC' },
      },
      { method: 'get', path: '/api/event-series/group/1' },
      { method: 'get', path: '/api/event-series/any-series' },
      { method: 'get', path: '/api/event-series/any-series/occurrences' },
      { method: 'get', path: '/api/event-series/any-series/2099-01-05' },
      {
        method: 'patch',
        path: '/api/event-series/any-series',
        body: { name: 'Renamed' },
      },
      { method: 'delete', path: '/api/event-series/any-series' },
      {
        method: 'patch',
        path: '/api/event-series/any-series/future-from/2099-01-05',
        body: { name: 'Renamed' },
      },
      {
        method: 'post',
        path: '/api/event-series/any-series/next-occurrence',
      },
      {
        method: 'post',
        path: '/api/event-series/any-series/add-event/any-event',
      },
      {
        method: 'post',
        path: '/api/event-series/preview-occurrences',
        body: {
          startDate: '2099-01-05T10:00:00Z',
          timeZone: 'UTC',
          recurrenceRule,
          count: 3,
        },
      },
    ];

    it.each(seriesRoutes)(
      'should answer 410 for $method $path',
      async ({ method, path, body }) => {
        const req = request(TESTING_APP_URL)
          [method](path)
          .set('Authorization', `Bearer ${token}`)
          .set('x-tenant-id', TESTING_TENANT_ID);
        const response = await (body ? req.send(body) : req);

        expect(response.status).toBe(410);
        expect(response.body.message).toMatch(seriesUnavailable);
      },
    );

    it('should answer 410 to a caller who is not signed in', async () => {
      const response = await request(TESTING_APP_URL)
        .get('/api/event-series/any-series')
        .set('x-tenant-id', TESTING_TENANT_ID);

      expect(response.status).toBe(410);
    });

    it('should answer 410 for the events of a series', async () => {
      const response = await request(TESTING_APP_URL)
        .get('/api/events/series/any-series/events')
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID);

      expect(response.status).toBe(410);
      expect(response.body.message).toMatch(seriesUnavailable);
    });

    it('should answer 410 for changing this and future occurrences', async () => {
      const response = await request(TESTING_APP_URL)
        .patch(`/api/events/${event.slug}/occurrences/2099-01-05/future`)
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ name: 'Renamed' });

      expect(response.status).toBe(410);
      expect(response.body.message).toMatch(seriesUnavailable);
    });

    it('should answer 410 for the effective properties of a date', async () => {
      const response = await request(TESTING_APP_URL)
        .get(`/api/events/${event.slug}/effective-properties?date=2099-01-05`)
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID);

      expect(response.status).toBe(410);
    });
  });

  describe('events', () => {
    it('should refuse to create an event with a recurrence rule', async () => {
      const response = await request(TESTING_APP_URL)
        .post('/api/events')
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({
          ...eventPayload(`Series freeze recurring ${Date.now()}`),
          recurrenceRule,
        });

      if (response.status === 201) {
        createdSlugs.push(response.body.slug);
      }
      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(seriesUnavailable);
      expect(response.body.message).toContain('recurrenceRule');
    });

    it('should refuse to create an event in a series', async () => {
      const response = await request(TESTING_APP_URL)
        .post('/api/events')
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({
          ...eventPayload(`Series freeze occurrence ${Date.now()}`),
          seriesSlug: 'any-series',
        });

      if (response.status === 201) {
        createdSlugs.push(response.body.slug);
      }
      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(seriesUnavailable);
    });

    it('should refuse to add a recurrence rule to an event, and leave it unchanged', async () => {
      const response = await request(TESTING_APP_URL)
        .patch(`/api/events/${event.slug}`)
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ name: 'Should not be saved', recurrenceRule });

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(seriesUnavailable);

      const after = await request(TESTING_APP_URL)
        .get(`/api/events/${event.slug}`)
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID);
      expect(after.status).toBe(200);
      expect(after.body.name).not.toBe('Should not be saved');
      expect(after.body.seriesSlug).toBeNull();
    });

    it('should create and update an ordinary event', async () => {
      const created = await createEvent(
        TESTING_APP_URL,
        token,
        eventPayload(`Series freeze ordinary ${Date.now()}`),
      );
      createdSlugs.push(created.slug);
      expect(created.seriesSlug).toBeNull();

      const renamed = await updateEvent(TESTING_APP_URL, token, created.slug, {
        name: 'Renamed ordinary event',
      });
      expect(renamed.name).toBe('Renamed ordinary event');
      expect(renamed.seriesSlug).toBeNull();

      // The web app's edit form sends back the series fields the event already
      // has; for an ordinary event that is no series.
      const resaved = await updateEvent(TESTING_APP_URL, token, created.slug, {
        name: 'Renamed again',
        seriesSlug: null,
      });
      expect(resaved.name).toBe('Renamed again');
      expect(resaved.seriesSlug).toBeNull();
    });
  });

  describe('meta pages', () => {
    it('should answer 404 for an event series page', async () => {
      const response = await request(TESTING_APP_URL)
        .get('/api/meta/event-series/any-series')
        .set('User-Agent', 'Slackbot-LinkExpanding 1.0')
        .set('x-tenant-id', TESTING_TENANT_ID);

      expect(response.status).toBe(404);
    });

    it('should still serve an event page', async () => {
      const response = await request(TESTING_APP_URL)
        .get(`/api/meta/events/${event.slug}`)
        .set('User-Agent', 'Slackbot-LinkExpanding 1.0')
        .set('x-tenant-id', TESTING_TENANT_ID);

      expect(response.status).toBe(200);
      expect(response.text).toContain('<meta property="og:title"');
    });
  });
});
