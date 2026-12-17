import { Test, TestingModule } from '@nestjs/testing';
import { ICalendarService } from './ical.service';
import { RecurrencePatternService } from '../../../event-series/services/recurrence-pattern.service';
import { ConfigService } from '@nestjs/config';
import { EventEntity } from '../../infrastructure/persistence/relational/entities/event.entity';
import { UserEntity } from '../../../user/infrastructure/persistence/relational/entities/user.entity';
import { REQUEST } from '@nestjs/core';
import { TenantConnectionService } from '../../../tenant/tenant.service';

describe('ICalendarService', () => {
  let service: ICalendarService;

  const mockRecurrencePatternService = {
    // Add any methods needed
  };

  const mockConfigService = {
    get: jest.fn(),
    getOrThrow: jest.fn(),
  };

  const mockTenantConnectionService = {
    getTenantConfig: jest.fn().mockReturnValue({
      id: 'test-tenant',
      name: 'Test Tenant',
      frontendDomain: 'https://platform.example.com',
      logoUrl: 'https://example.com/logo.png',
      companyDomain: 'example.com',
    }),
  };

  const mockRequest = {
    tenantId: 'test-tenant',
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ICalendarService,
        {
          provide: RecurrencePatternService,
          useValue: mockRecurrencePatternService,
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
        {
          provide: TenantConnectionService,
          useValue: mockTenantConnectionService,
        },
        {
          provide: REQUEST,
          useValue: mockRequest,
        },
      ],
    }).compile();

    // Use resolve() for request-scoped providers
    service = await module.resolve<ICalendarService>(ICalendarService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('tenant-aware URL generation', () => {
    const mockEvent: Partial<EventEntity> = {
      id: 1,
      ulid: 'event-ulid-123',
      name: 'Tech Meetup',
      description: 'A great tech meetup event',
      location: '123 Main St, San Francisco, CA',
      slug: 'tech-meetup',
      startDate: new Date('2025-12-01T18:00:00Z'),
      endDate: new Date('2025-12-01T20:00:00Z'),
      timeZone: 'America/Los_Angeles',
      isAllDay: false,
      status: 'published' as any,
    };

    it('should use tenant frontend domain in calendar event URL', () => {
      const calEvent = service.createCalendarEvent(mockEvent as EventEntity);
      const eventString = calEvent.toString();

      expect(eventString).toContain(
        'https://platform.example.com/events/tech-meetup',
      );
      expect(eventString).not.toContain('openmeet.io');
    });

    it('should use tenant frontend domain in generateICalendar', () => {
      const icsContent = service.generateICalendar(mockEvent as EventEntity);

      expect(icsContent).toContain(
        'https://platform.example.com/events/tech-meetup',
      );
      expect(icsContent).not.toContain('openmeet.io');
    });

    it('should use tenant frontend domain in generateICalendarForEvents', () => {
      const icsContent = service.generateICalendarForEvents([
        mockEvent as EventEntity,
      ]);

      expect(icsContent).toContain(
        'https://platform.example.com/events/tech-meetup',
      );
      expect(icsContent).not.toContain('openmeet.io');
    });

    it('should use tenant frontend domain in generateCalendarInvite', () => {
      const mockAttendee = {
        email: 'attendee@example.com',
        firstName: 'John',
        lastName: 'Doe',
      };

      const mockOrganizer = {
        email: 'organizer@example.com',
        firstName: 'Jane',
        lastName: 'Smith',
      };

      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee,
        mockOrganizer,
      );

      expect(icsContent).toContain(
        'https://platform.example.com/events/tech-meetup',
      );
      expect(icsContent).not.toContain('openmeet.io');
    });
  });

  describe('generateCalendarInvite', () => {
    const mockOrganizer: Partial<UserEntity> = {
      id: 1,
      email: 'organizer@example.com',
      firstName: 'Jane',
      lastName: 'Smith',
    };

    const mockAttendee: Partial<UserEntity> = {
      id: 2,
      email: 'attendee@example.com',
      firstName: 'John',
      lastName: 'Doe',
    };

    const mockEvent: Partial<EventEntity> = {
      id: 1,
      ulid: 'event-ulid-123',
      name: 'Tech Meetup',
      description: 'A great tech meetup event',
      location: '123 Main St, San Francisco, CA',
      slug: 'tech-meetup',
      startDate: new Date('2025-12-01T18:00:00Z'),
      endDate: new Date('2025-12-01T20:00:00Z'),
      timeZone: 'America/Los_Angeles',
      isAllDay: false,
      createdAt: new Date('2025-10-01T10:00:00Z'),
      updatedAt: new Date('2025-10-15T12:00:00Z'),
      user: mockOrganizer as UserEntity,
    };

    it('should generate ICS content with METHOD:PUBLISH (informational only)', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).toContain('METHOD:PUBLISH');
      expect(icsContent).not.toContain('METHOD:REQUEST');
    });

    it('should include BEGIN:VCALENDAR and END:VCALENDAR', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).toContain('BEGIN:VCALENDAR');
      expect(icsContent).toContain('END:VCALENDAR');
    });

    it('should include event details', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).toContain('Tech Meetup');
      expect(icsContent).toContain('A great tech meetup event');
      // RFC 5545 requires commas to be escaped
      expect(icsContent).toMatch(/123 Main St.*San Francisco.*CA/);
    });

    it('should include organizer with name and email', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).toMatch(/ORGANIZER.*Jane Smith/);
      expect(icsContent).toContain('organizer@example.com');
    });

    it('should NOT include ATTENDEE properties (no RSVP tracking)', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).not.toContain('ATTENDEE');
      expect(icsContent).not.toContain('PARTSTAT=ACCEPTED');
    });

    it('should NOT include RSVP=TRUE (calendar is informational only)', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).not.toContain('RSVP=TRUE');
    });

    it('should set STATUS to CONFIRMED', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).toContain('STATUS:CONFIRMED');
    });

    it('should include unique UID', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).toContain('UID:event-ulid-123');
    });

    it('should include event URL', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      // ical-generator uses URL;VALUE=URI format
      expect(icsContent).toMatch(/URL[;:].*tech-meetup/);
    });

    it('should handle event timezone correctly', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      // Should contain date/time information
      expect(icsContent).toContain('DTSTART');
      expect(icsContent).toContain('DTEND');
    });

    it('should include 24-hour reminder alarm', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).toContain('BEGIN:VALARM');
      // ical-generator uses -P1D (1 day) format which equals 24 hours
      expect(icsContent).toMatch(/TRIGGER:-P[T]?1D/);
      expect(icsContent).toContain('ACTION:DISPLAY');
      expect(icsContent).toContain('END:VALARM');
    });

    it('should use OpenMeet PRODID', () => {
      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).toContain('PRODID');
      expect(icsContent).toContain('OpenMeet');
    });

    it('should handle organizer without full name gracefully', () => {
      const organizerWithoutName = {
        ...mockOrganizer,
        firstName: '',
        lastName: '',
        name: '',
      };

      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        mockAttendee as UserEntity,
        organizerWithoutName as UserEntity,
      );

      // Should use email username as fallback
      expect(icsContent).toContain('ORGANIZER');
      expect(icsContent).toContain('organizer@example.com');
    });

    it('should not include attendee even when attendee info is provided', () => {
      const attendeeWithoutName = {
        ...mockAttendee,
        firstName: '',
        lastName: '',
      };

      const icsContent = service.generateCalendarInvite(
        mockEvent as EventEntity,
        attendeeWithoutName as UserEntity,
        mockOrganizer as UserEntity,
      );

      // PUBLISH method should never include ATTENDEE
      expect(icsContent).not.toContain('ATTENDEE');
    });

    it('should handle all-day events correctly', () => {
      const allDayEvent = {
        ...mockEvent,
        isAllDay: true,
      };

      const icsContent = service.generateCalendarInvite(
        allDayEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).toContain('BEGIN:VCALENDAR');
      // All-day events should be formatted differently
    });

    it('should handle missing end date', () => {
      const eventWithoutEndDate = {
        ...mockEvent,
        endDate: null,
      };

      const icsContent = service.generateCalendarInvite(
        eventWithoutEndDate as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      expect(icsContent).toContain('BEGIN:VCALENDAR');
      expect(icsContent).toContain('DTSTART');
      // Should handle missing end date gracefully
    });
  });

  describe('timezone conversion', () => {
    const mockEvent: Partial<EventEntity> = {
      id: 1,
      ulid: 'event-ulid-123',
      name: 'Tech Meetup',
      description: 'A great tech meetup event',
      location: '123 Main St, San Francisco, CA',
      slug: 'tech-meetup',
      startDate: new Date('2025-12-01T18:00:00Z'),
      endDate: new Date('2025-12-01T20:00:00Z'),
      timeZone: 'America/Los_Angeles',
      isAllDay: false,
      status: 'published' as any,
    };

    const mockAttendee = {
      email: 'attendee@example.com',
      firstName: 'John',
      lastName: 'Doe',
    };

    const mockOrganizer = {
      email: 'organizer@example.com',
      firstName: 'Jane',
      lastName: 'Smith',
    };

    it('should correctly convert UTC times to America/Los_Angeles timezone', () => {
      // Event stored in DB as UTC: Nov 5, 2025 1:00 AM UTC (which is Nov 4, 5:00 PM PST)
      const eventInPST = {
        ...mockEvent,
        startDate: new Date('2025-11-05T01:00:00Z'), // Nov 4, 5pm PST stored as UTC
        endDate: new Date('2025-11-05T03:00:00Z'), // Nov 4, 7pm PST stored as UTC
        timeZone: 'America/Los_Angeles',
      };

      const icsContent = service.generateCalendarInvite(
        eventInPST as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      // The ICS should contain DTSTART with TZID for America/Los_Angeles
      expect(icsContent).toContain('TZID=America/Los_Angeles');
      // Should NOT show Nov 5 (UTC date) but should show Nov 4 (local PST date)
      expect(icsContent).toContain('20251104'); // Nov 4 in YYYYMMDD format
    });

    it('should correctly convert UTC times to America/New_York timezone', () => {
      // Event stored as UTC: Nov 5, 2025 2:00 AM UTC (which is Nov 4, 9:00 PM EST)
      const eventInEST = {
        ...mockEvent,
        startDate: new Date('2025-11-05T02:00:00Z'), // Nov 4, 9pm EST stored as UTC
        endDate: new Date('2025-11-05T04:00:00Z'), // Nov 4, 11pm EST stored as UTC
        timeZone: 'America/New_York',
      };

      const icsContent = service.generateCalendarInvite(
        eventInEST as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      // The ICS should contain TZID for America/New_York
      expect(icsContent).toContain('TZID=America/New_York');
      // Should show Nov 4 (local EST date), not Nov 5 (UTC date)
      expect(icsContent).toContain('20251104'); // Nov 4 in YYYYMMDD format
    });

    it('should correctly convert UTC times to Asia/Tokyo timezone', () => {
      // Event stored as UTC: Nov 4, 2025 3:00 PM UTC (which is Nov 5, 12:00 AM JST)
      const eventInJST = {
        ...mockEvent,
        startDate: new Date('2025-11-04T15:00:00Z'), // Nov 5, 12am JST stored as UTC
        endDate: new Date('2025-11-04T17:00:00Z'), // Nov 5, 2am JST stored as UTC
        timeZone: 'Asia/Tokyo',
      };

      const icsContent = service.generateCalendarInvite(
        eventInJST as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      // The ICS should contain TZID for Asia/Tokyo
      expect(icsContent).toContain('TZID=Asia/Tokyo');
      // Should show Nov 5 (local JST date), not Nov 4 (UTC date)
      expect(icsContent).toContain('20251105'); // Nov 5 in YYYYMMDD format
      // Should show midnight (00:00) in local time
      expect(icsContent).toContain('20251105T000000');
    });

    it('should correctly convert UTC times to Europe/London timezone', () => {
      // Event stored as UTC: Nov 4, 2025 11:00 PM UTC (which is Nov 4, 11:00 PM GMT)
      const eventInGMT = {
        ...mockEvent,
        startDate: new Date('2025-11-04T23:00:00Z'), // Nov 4, 11pm GMT stored as UTC
        endDate: new Date('2025-11-05T01:00:00Z'), // Nov 5, 1am GMT stored as UTC
        timeZone: 'Europe/London',
      };

      const icsContent = service.generateCalendarInvite(
        eventInGMT as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      // The ICS should contain TZID for Europe/London
      expect(icsContent).toContain('TZID=Europe/London');
      // Should show Nov 4 (local GMT date)
      expect(icsContent).toContain('20251104');
      // Should show 11pm (23:00) in local time
      expect(icsContent).toContain('20251104T230000');
    });

    it('should correctly convert UTC times to Australia/Sydney timezone', () => {
      // Event stored as UTC: Nov 4, 2025 1:00 PM UTC (which is Nov 5, 12:00 AM AEDT)
      const eventInAEDT = {
        ...mockEvent,
        startDate: new Date('2025-11-04T13:00:00Z'), // Nov 5, 12am AEDT stored as UTC
        endDate: new Date('2025-11-04T15:00:00Z'), // Nov 5, 2am AEDT stored as UTC
        timeZone: 'Australia/Sydney',
      };

      const icsContent = service.generateCalendarInvite(
        eventInAEDT as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      // The ICS should contain TZID for Australia/Sydney
      expect(icsContent).toContain('TZID=Australia/Sydney');
      // Should show Nov 5 (local AEDT date), not Nov 4 (UTC date)
      expect(icsContent).toContain('20251105'); // Nov 5 in YYYYMMDD format
      // Should show midnight (00:00) in local time
      expect(icsContent).toContain('20251105T000000');
    });

    it('should correctly convert UTC times to Europe/Berlin timezone', () => {
      // Event stored as UTC: Nov 4, 2025 10:00 PM UTC (which is Nov 4, 11:00 PM CET)
      const eventInCET = {
        ...mockEvent,
        startDate: new Date('2025-11-04T22:00:00Z'), // Nov 4, 11pm CET stored as UTC
        endDate: new Date('2025-11-05T00:00:00Z'), // Nov 5, 1am CET stored as UTC
        timeZone: 'Europe/Berlin',
      };

      const icsContent = service.generateCalendarInvite(
        eventInCET as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      // The ICS should contain TZID for Europe/Berlin
      expect(icsContent).toContain('TZID=Europe/Berlin');
      // Should show Nov 4 (local CET date)
      expect(icsContent).toContain('20251104');
      // Should show 11pm (23:00) in local time
      expect(icsContent).toContain('20251104T230000');
    });

    it('should correctly handle timezone for events spanning multiple days', () => {
      // Event stored as UTC: Nov 4, 2025 10:00 PM UTC → Nov 5, 2025 2:00 AM UTC
      // In Asia/Tokyo: Nov 5, 7:00 AM JST → Nov 5, 11:00 AM JST
      const multiDayEvent = {
        ...mockEvent,
        startDate: new Date('2025-11-04T22:00:00Z'), // Nov 5, 7am JST
        endDate: new Date('2025-11-05T02:00:00Z'), // Nov 5, 11am JST
        timeZone: 'Asia/Tokyo',
      };

      const icsContent = service.generateCalendarInvite(
        multiDayEvent as EventEntity,
        mockAttendee as UserEntity,
        mockOrganizer as UserEntity,
      );

      // Both start and end should be on Nov 5 in JST
      const veventMatch = icsContent.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/);
      const vevent = veventMatch ? veventMatch[0] : '';

      expect(vevent).toContain('DTSTART;TZID=Asia/Tokyo:20251105T070000');
      expect(vevent).toContain('DTEND;TZID=Asia/Tokyo:20251105T110000');
    });
  });

  describe('an event that belongs to a series', () => {
    // A stored series with a repeat rule and an excluded date. Exports must
    // show only the event itself.
    const seriesEvent = {
      id: 3,
      ulid: 'event-ulid-series',
      name: 'Weekly Coffee',
      description: 'Coffee and code',
      location: 'Cafe',
      slug: 'weekly-coffee-occurrence',
      startDate: new Date('2099-01-05T18:00:00Z'),
      endDate: new Date('2099-01-05T19:00:00Z'),
      timeZone: 'America/New_York',
      isAllDay: false,
      status: 'published' as any,
      seriesSlug: 'weekly-coffee',
      series: {
        slug: 'weekly-coffee',
        recurrenceRule: {
          frequency: 'WEEKLY',
          interval: 2,
          count: 10,
          byweekday: ['MO'],
        },
        recurrenceExceptions: ['2099-01-19T18:00:00Z'],
      },
    } as unknown as EventEntity;

    const plainEvent = {
      id: 4,
      ulid: 'event-ulid-plain',
      name: 'One-off Talk',
      description: 'A single talk',
      location: 'Library',
      slug: 'one-off-talk',
      startDate: new Date('2099-02-01T18:00:00Z'),
      endDate: new Date('2099-02-01T19:00:00Z'),
      timeZone: 'UTC',
      isAllDay: false,
      status: 'published' as any,
    } as unknown as EventEntity;

    // Only the VEVENTs: a VTIMEZONE has its own RRULE for daylight saving.
    function expectSingleOccurrence(ics: string, eventCount: number) {
      const vevents = ics.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) ?? [];

      expect(vevents).toHaveLength(eventCount);
      for (const vevent of vevents) {
        expect(vevent).not.toMatch(/RRULE/);
        expect(vevent).not.toMatch(/EXDATE/);
      }
      expect(ics).toContain('DTSTART;TZID=America/New_York:20990105T130000');
    }

    it('should export it from generateICalendar as a single occurrence', () => {
      expectSingleOccurrence(service.generateICalendar(seriesEvent), 1);
    });

    it('should export it from generateICalendarForEvents as a single occurrence', () => {
      const ics = service.generateICalendarForEvents([seriesEvent, plainEvent]);

      expectSingleOccurrence(ics, 2);
      expect(ics).toContain('SUMMARY:One-off Talk');
    });

    it('should export it from createICalendar as a single occurrence', () => {
      expectSingleOccurrence(service.createICalendar(seriesEvent), 1);
    });
  });

  describe('existing methods', () => {
    it('should have generateICalendar method', () => {
      expect(service.generateICalendar).toBeDefined();
    });

    it('should have generateICalendarForEvents method', () => {
      expect(service.generateICalendarForEvents).toBeDefined();
    });

    it('should have createCalendarEvent method', () => {
      expect(service.createCalendarEvent).toBeDefined();
    });
  });
});
