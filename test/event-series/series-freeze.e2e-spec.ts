import request from 'supertest';
import { Client } from 'pg';
import { ulid } from 'ulid';
import { TESTING_APP_URL, TESTING_TENANT_ID } from '../utils/constants';
import {
  loginAsTester,
  createEvent,
  updateEvent,
  createTestUser,
} from '../utils/functions';
import {
  EventAttendeeStatus,
  EventType,
} from '../../src/core/constants/constant';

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

  function eventPayload(name: string, daysAhead = 7) {
    const start = startDate(daysAhead);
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

  describe('an event that already belongs to a series', () => {
    // A series cannot be created over HTTP any more, so the series row is
    // seeded directly and two ordinary events are attached to it.
    const schema = `tenant_${TESTING_TENANT_ID}`;
    const seriesSlug = `series-freeze-${Date.now()}`;
    let pgClient: Client;
    let occurrence: { slug: string; name: string };
    let otherOccurrence: { slug: string; name: string };

    function showEvent(slug: string) {
      return request(TESTING_APP_URL)
        .get(`/api/events/${slug}`)
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID);
    }

    beforeAll(async () => {
      occurrence = await createEvent(
        TESTING_APP_URL,
        token,
        eventPayload(`Series freeze occurrence one ${Date.now()}`, 14),
      );
      otherOccurrence = await createEvent(
        TESTING_APP_URL,
        token,
        eventPayload(`Series freeze occurrence two ${Date.now()}`, 21),
      );
      createdSlugs.push(occurrence.slug, otherOccurrence.slug);

      pgClient = new Client({
        host: process.env.DATABASE_HOST,
        port: parseInt(process.env.DATABASE_PORT || '5432', 10),
        user: process.env.DATABASE_USERNAME,
        password: process.env.DATABASE_PASSWORD,
        database: process.env.DATABASE_NAME,
      });
      await pgClient.connect();

      const inserted = await pgClient.query(
        `INSERT INTO "${schema}"."eventSeries"
           ("ulid", "name", "slug", "timeZone", "recurrenceRule",
            "recurrenceExceptions", "userId")
         SELECT $1, $2, $3, 'UTC', $4::jsonb, $5::jsonb, e."userId"
         FROM "${schema}"."events" e
         WHERE e."slug" = $6`,
        [
          ulid().toLowerCase(),
          'Series freeze series',
          seriesSlug,
          JSON.stringify({ frequency: 'WEEKLY', interval: 1, count: 3 }),
          JSON.stringify([startDate(28)]),
          occurrence.slug,
        ],
      );
      expect(inserted.rowCount).toBe(1);

      const attached = await pgClient.query(
        `UPDATE "${schema}"."events" SET "seriesSlug" = $1
         WHERE "slug" = ANY($2)`,
        [seriesSlug, [occurrence.slug, otherOccurrence.slug]],
      );
      expect(attached.rowCount).toBe(2);
    });

    afterAll(async () => {
      if (!pgClient) {
        return;
      }
      await pgClient
        .query(
          `UPDATE "${schema}"."events" SET "seriesSlug" = NULL
           WHERE "seriesSlug" = $1`,
          [seriesSlug],
        )
        .catch(() => undefined);
      await pgClient
        .query(`DELETE FROM "${schema}"."eventSeries" WHERE "slug" = $1`, [
          seriesSlug,
        ])
        .catch(() => undefined);
      await pgClient.end().catch(() => undefined);
    });

    it('should show the event with its series', async () => {
      const response = await showEvent(occurrence.slug);

      expect(response.status).toBe(200);
      expect(response.body.seriesSlug).toBe(seriesSlug);
    });

    it('should update only that event when it is saved with its own series', async () => {
      const renamed = await updateEvent(
        TESTING_APP_URL,
        token,
        occurrence.slug,
        { name: 'Renamed occurrence', seriesSlug },
      );
      expect(renamed.name).toBe('Renamed occurrence');
      expect(renamed.seriesSlug).toBe(seriesSlug);

      const other = await showEvent(otherOccurrence.slug);
      expect(other.status).toBe(200);
      expect(other.body.name).toBe(otherOccurrence.name);
      expect(other.body.seriesSlug).toBe(seriesSlug);
    });

    it('should refuse to move the event to a different series', async () => {
      const response = await request(TESTING_APP_URL)
        .patch(`/api/events/${occurrence.slug}`)
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ seriesSlug: 'another-series' });

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(seriesUnavailable);

      const after = await showEvent(occurrence.slug);
      expect(after.body.seriesSlug).toBe(seriesSlug);
    });

    it('should accept an RSVP', async () => {
      const attendee = await createTestUser(
        TESTING_APP_URL,
        TESTING_TENANT_ID,
        `series.freeze.attendee.${Date.now()}@example.com`,
        'Series',
        'Attendee',
      );

      const response = await request(TESTING_APP_URL)
        .post(`/api/events/${occurrence.slug}/attend`)
        .set('Authorization', `Bearer ${attendee.token}`)
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({});

      expect(response.status).toBe(201);
      expect(response.body.status).toBe(EventAttendeeStatus.Confirmed);
    });

    it('should export the event as a single occurrence', async () => {
      const response = await request(TESTING_APP_URL)
        .get(`/api/events/${occurrence.slug}/calendar`)
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID)
        .set('Accept', 'text/calendar');

      expect(response.status).toBe(200);
      // Only the VEVENT: a VTIMEZONE has its own RRULE for daylight saving.
      const vevents: string[] =
        response.text.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) ?? [];
      expect(vevents).toHaveLength(1);
      expect(vevents[0]).toContain('SUMMARY:Renamed occurrence');
      expect(vevents[0]).not.toMatch(/RRULE/);
      expect(vevents[0]).not.toMatch(/EXDATE/);
    });

    it('should delete the event and keep the other event in the series', async () => {
      const response = await request(TESTING_APP_URL)
        .delete(`/api/events/${occurrence.slug}`)
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TESTING_TENANT_ID);
      expect(response.status).toBe(200);

      const deleted = await showEvent(occurrence.slug);
      expect(deleted.status).toBe(404);

      const other = await showEvent(otherOccurrence.slug);
      expect(other.status).toBe(200);
      expect(other.body.name).toBe(otherOccurrence.name);
      expect(other.body.seriesSlug).toBe(seriesSlug);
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
