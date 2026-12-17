import { Injectable, Inject, forwardRef, Logger, Scope } from '@nestjs/common';
import { EventEntity } from '../../infrastructure/persistence/relational/entities/event.entity';
import icalGenerator from 'ical-generator';
import { ConfigService } from '@nestjs/config';
import { RecurrencePatternService } from '../../../event-series/services/recurrence-pattern.service';
import { EventStatus } from '../../../core/constants/constant';
import { REQUEST } from '@nestjs/core';
import { TenantConnectionService } from '../../../tenant/tenant.service';
import { getVtimezoneComponent } from '@touch4it/ical-timezones';
import { toZonedTime } from 'date-fns-tz';

@Injectable({ scope: Scope.REQUEST })
export class ICalendarService {
  private readonly logger = new Logger(ICalendarService.name);

  constructor(
    @Inject(forwardRef(() => RecurrencePatternService))
    private readonly recurrencePatternService: RecurrencePatternService,
    private readonly configService: ConfigService,
    @Inject(REQUEST) private readonly request: any,
    private readonly tenantService: TenantConnectionService,
  ) {}

  /**
   * Get the frontend domain for the current tenant
   */
  private getFrontendDomain(): string {
    const tenantId = this.request.tenantId;
    if (!tenantId) {
      // Fallback to default domain if no tenant context
      return 'openmeet.io';
    }
    const tenantConfig = this.tenantService.getTenantConfig(tenantId);
    return tenantConfig.frontendDomain;
  }

  /**
   * Create an iCalendar event from an EventEntity
   */
  public createCalendarEvent(
    event: EventEntity,
  ): ReturnType<ReturnType<typeof icalGenerator>['createEvent']> {
    // Use event's timezone or fallback to UTC
    const timezone = event.timeZone || 'UTC';

    // Event dates are stored as UTC in the database
    // Convert UTC dates to the event's timezone using toZonedTime
    // This is necessary because ical-generator does NOT automatically convert UTC to local timezone
    // (known issue: https://github.com/sebbo2002/ical-generator/issues/49)
    const startDate = toZonedTime(new Date(event.startDate), timezone);
    const endDate = event.endDate
      ? toZonedTime(new Date(event.endDate), timezone)
      : undefined;

    // Create the basic event
    const calEvent = icalGenerator().createEvent({
      summary: event.name,
      description: event.description,
      location: event.location,
      start: startDate,
      end: endDate,
      timezone: timezone,
      allDay: event.isAllDay || false,
    });

    // Set the UID
    calEvent.uid(event.ulid);

    // Set SEQUENCE number using updatedAt timestamp (seconds since epoch)
    // This ensures each update gets a higher sequence number
    if (event.updatedAt) {
      const sequenceNumber = Math.floor(
        new Date(event.updatedAt).getTime() / 1000,
      );
      calEvent.sequence(sequenceNumber);
    }

    // Set URL using tenant's frontend domain
    const frontendDomain = this.getFrontendDomain();
    calEvent.url(`${frontendDomain}/events/${event.slug}`);

    // Set status
    calEvent.status(this.mapNestStatusToICalStatus(event.status) as any);

    // Set transparency
    calEvent.transparency('OPAQUE' as any);

    // Set time stamps
    calEvent.stamp(new Date());
    if (event.createdAt) calEvent.created(new Date(event.createdAt));
    if (event.updatedAt) calEvent.lastModified(new Date(event.updatedAt));

    // Add the organizer if available
    if (event.user && event.user.email) {
      // Build a fallback name from firstName/lastName if name is empty
      let organizerName = event.user.name;
      if (!organizerName || organizerName.trim() === '') {
        const firstName = (event.user as any).firstName || '';
        const lastName = (event.user as any).lastName || '';
        organizerName = `${firstName} ${lastName}`.trim();

        // If still empty, use email username as fallback
        if (!organizerName) {
          organizerName = event.user.email.split('@')[0];
        }
      }

      calEvent.organizer({
        name: organizerName,
        email: event.user.email,
      });
    }

    return calEvent;
  }

  /**
   * Generate a cancellation calendar invite for a specific attendee
   * Uses METHOD:CANCEL for event cancellations
   * @param event - The event entity
   * @param attendee - Attendee information
   * @param organizer - Organizer information
   * @param eventUrl - Optional custom event URL
   */
  public generateCancellationInvite(
    event: EventEntity,
    attendee: { email: string; firstName?: string; lastName?: string },
    organizer: { email: string; firstName?: string; lastName?: string },
    eventUrl?: string,
  ): string {
    const timezone = event.timeZone || 'UTC';

    const calendar = icalGenerator({
      prodId: { company: 'OpenMeet', product: 'Calendar', language: 'EN' },
      timezone: timezone,
    });

    // Add VTIMEZONE component for RFC 5545 compliance
    if (timezone !== 'UTC') {
      calendar.timezone({
        name: timezone,
        generator: getVtimezoneComponent,
      });
    }

    // Set method to CANCEL for event cancellations
    calendar.method('CANCEL' as any);

    // Create the event using existing method
    const calEvent = this.createCalendarEvent(event);

    // Override URL if custom one provided
    if (eventUrl) {
      calEvent.url(eventUrl);
    }

    // Override organizer with provided organizer info
    const organizerName =
      `${organizer.firstName || ''} ${organizer.lastName || ''}`.trim() ||
      organizer.email.split('@')[0];

    calEvent.organizer({
      name: organizerName,
      email: organizer.email,
    });

    // Add the specific attendee
    const attendeeName =
      `${attendee.firstName || ''} ${attendee.lastName || ''}`.trim() ||
      attendee.email.split('@')[0];

    calEvent.createAttendee({
      name: attendeeName,
      email: attendee.email,
      rsvp: true,
      status: 'ACCEPTED' as any,
      role: 'REQ-PARTICIPANT' as any,
    });

    // Set status to CANCELLED
    calEvent.status('CANCELLED' as any);

    // Add the event to the calendar
    calendar.events([calEvent]);

    return calendar.toString();
  }

  /**
   * Generate a calendar invite for a specific attendee
   * Uses METHOD:REQUEST for email invitations
   * @param event - The event entity
   * @param attendee - Attendee information
   * @param organizer - Organizer information
   * @param eventUrl - Optional custom event URL (defaults to openmeet.io if not provided)
   */
  public generateCalendarInvite(
    event: EventEntity,
    attendee: { email: string; firstName?: string; lastName?: string },
    organizer: { email: string; firstName?: string; lastName?: string },
    eventUrl?: string,
  ): string {
    const timezone = event.timeZone || 'UTC';

    const calendar = icalGenerator({
      prodId: { company: 'OpenMeet', product: 'Calendar', language: 'EN' },
      timezone: timezone,
    });

    // Add VTIMEZONE component for RFC 5545 compliance
    // This ensures calendar apps correctly interpret the timezone
    if (timezone !== 'UTC') {
      calendar.timezone({
        name: timezone,
        generator: getVtimezoneComponent,
      });
    }

    // PUBLISH = informational "add to calendar" attachment
    // REQUEST would trigger accept/decline in email clients, creating a
    // shadow RSVP channel that bypasses OpenMeet (reported by CRMC)
    calendar.method('PUBLISH' as any);

    // Create the event using existing method
    const calEvent = this.createCalendarEvent(event);

    // Override URL if custom one provided
    if (eventUrl) {
      calEvent.url(eventUrl);
    }

    // No ATTENDEE or ORGANIZER override — PUBLISH method doesn't need them.
    // Organizer is already set by createCalendarEvent() from event.user.

    // Add 24-hour reminder
    calEvent.createAlarm({
      type: 'display' as any,
      trigger: 60 * 60 * 24, // 24 hours before (in seconds)
      description: `Reminder: ${event.name} tomorrow`,
    });

    // Add the event to the calendar
    calendar.events([calEvent]);

    return calendar.toString();
  }

  /**
   * Create a full iCalendar document from an EventEntity
   */
  public createICalendar(event: EventEntity): string {
    const timezone = event.timeZone || 'UTC';

    const calendar = icalGenerator({
      prodId: { company: 'OpenMeet', product: 'Calendar', language: 'EN' },
      timezone: timezone,
    });

    // Add VTIMEZONE component for RFC 5545 compliance
    if (timezone !== 'UTC') {
      calendar.timezone({
        name: timezone,
        generator: getVtimezoneComponent,
      });
    }

    // Set method if needed
    if (event.status === EventStatus.Cancelled) {
      calendar.method('CANCEL' as any);
    } else {
      calendar.method('PUBLISH' as any);
    }

    // Add the event to the calendar
    const calEvent = this.createCalendarEvent(event);
    calendar.events([calEvent]);

    // An event in a series is exported as a single occurrence: no RRULE or EXDATE.

    // Return the iCalendar as a string
    return calendar.toString();
  }

  /**
   * Map NestJS event status to iCalendar status
   */
  private mapNestStatusToICalStatus(status: EventStatus): string {
    switch (status) {
      case EventStatus.Published:
        return 'CONFIRMED';
      case EventStatus.Draft:
        return 'TENTATIVE';
      case EventStatus.Cancelled:
        return 'CANCELLED';
      default:
        return 'CONFIRMED';
    }
  }

  /**
   * Generate an iCalendar file for an event
   */
  generateICalendar(event: EventEntity): string {
    const timezone = event.timeZone || 'UTC';

    const calendar = icalGenerator({
      name: 'OpenMeet Calendar',
      timezone: timezone,
      prodId: {
        company: 'OpenMeet',
        product: 'Calendar',
        language: 'EN',
      },
    });

    // Add VTIMEZONE component for RFC 5545 compliance
    if (timezone !== 'UTC') {
      calendar.timezone({
        name: timezone,
        generator: getVtimezoneComponent,
      });
    }

    // Add the event to the calendar
    const calEvent = this.createCalendarEvent(event);
    calendar.events([calEvent]);

    // An event in a series is exported as a single occurrence: no RRULE or EXDATE.

    // Add attendees if available
    if (event.attendees && event.attendees.length > 0) {
      event.attendees.forEach((attendee) => {
        if (attendee.user && attendee.user.email) {
          calEvent.createAttendee({
            name: attendee.user.name || '',
            email: attendee.user.email || '',
            rsvp: true,
          });
        }
      });
    }

    return calendar.toString();
  }

  /**
   * Generate an iCalendar feed for multiple events
   * Used for calendar subscription feeds (user/group calendars)
   */
  generateICalendarForEvents(events: EventEntity[]): string {
    const calendar = icalGenerator({
      name: 'OpenMeet Calendar',
      timezone: 'UTC', // Default timezone for calendar itself
      prodId: {
        company: 'OpenMeet',
        product: 'Calendar',
        language: 'EN',
      },
    });

    // Collect all unique timezones from events and add VTIMEZONE components
    const uniqueTimezones = new Set<string>();
    events.forEach((event) => {
      const timezone = event.timeZone || 'UTC';
      if (timezone !== 'UTC') {
        uniqueTimezones.add(timezone);
      }
    });

    // Add VTIMEZONE component for each unique timezone
    uniqueTimezones.forEach((timezone) => {
      calendar.timezone({
        name: timezone,
        generator: getVtimezoneComponent,
      });
    });

    // Set calendar method
    calendar.method('PUBLISH' as any);

    // Process each event
    const calendarEvents = events.map((event) => {
      const calEvent = this.createCalendarEvent(event);

      // An event in a series is exported as a single occurrence: no RRULE or EXDATE.

      // Add attendees if available
      if (event.attendees && event.attendees.length > 0) {
        event.attendees.forEach((attendee) => {
          if (attendee.user && attendee.user.email) {
            calEvent.createAttendee({
              name: attendee.user.name || '',
              email: attendee.user.email || '',
              rsvp: true,
            });
          }
        });
      }

      return calEvent;
    });

    // Add all events to the calendar
    calendar.events(calendarEvents);

    return calendar.toString();
  }
}
