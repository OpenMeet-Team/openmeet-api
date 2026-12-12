import { ExternalEventDto } from '../dto/external-event.dto';
import { EventSourceType } from '../../core/constants/source-type.constant';
import { EventStatus, EventType } from '../../core/constants/constant';

/**
 * Map a community.lexicon.calendar.event record to the ExternalEventDto that
 * EventIntegrationService.updateExistingEvent applies to a row.
 *
 * This is the mapping the ingest path uses: bsky-event-processor builds this
 * DTO from a firehose record (event-processor.service.ts
 * createOrUpdateEvent, at ccbcd45) and POSTs it to /api/integration/events.
 * That mapping lives in another repo, so it is mirrored here for the one
 * caller that reads a record directly (records win on a publish conflict).
 * Keep the two in step.
 *
 * Differences from the processor, on purpose:
 * - no `visibility` (the record doesn't hold it; the row's value is kept)
 * - no source `metadata` (the CID is passed separately, sourceData is kept)
 * - a missing description stays missing instead of "No description provided"
 *
 * Returns null when the record can't be applied (no name, no valid startsAt),
 * the same records the processor skips.
 */
export function eventRecordToExternalEventDto(
  record: Record<string, unknown>,
  uri: string,
): ExternalEventDto | null {
  const name = record.name;
  if (typeof name !== 'string' || !name) {
    return null;
  }

  const startDate = validIsoString(record.startsAt);
  if (!startDate) {
    return null;
  }
  const endDate = validIsoString(record.endsAt);

  const locations = Array.isArray(record.locations)
    ? (record.locations as Record<string, unknown>[]).filter(
        (l) => l && typeof l === 'object',
      )
    : [];
  const uris = Array.isArray(record.uris)
    ? (record.uris as { uri: string; name?: string }[]).filter(
        (u) => u && typeof u === 'object',
      )
    : [];

  // Online link: a web URI location first, then the uris array
  let virtualUrl: string | null = null;
  const uriLocation = locations.find((l) => 'uri' in l && isWebUrl(l.uri));
  if (uriLocation) {
    virtualUrl = uriLocation.uri as string;
  }
  if (!virtualUrl && uris.length > 0) {
    virtualUrl = findVirtualMeetingUrl(uris);
  }

  let location: ExternalEventDto['location'];
  const first = locations[0];
  if (first) {
    if ('latitude' in first && 'longitude' in first) {
      location = {
        lat: toNumber(first.latitude),
        lon: toNumber(first.longitude),
        description: (first.name as string) || (null as unknown as string),
      };
    } else if ('country' in first || 'street' in first) {
      const parts = [
        first.name,
        first.street,
        first.locality,
        [first.region, first.postalCode].filter(Boolean).join(' '),
        first.country,
      ].filter(Boolean);
      location = { description: parts.join(', ') };
    } else if ('uri' in first && !virtualUrl && isWebUrl(first.uri)) {
      virtualUrl = first.uri;
    }
  }

  if (virtualUrl) {
    location = { ...(location ?? {}), url: virtualUrl };
  }

  const dto: ExternalEventDto = {
    name,
    description:
      typeof record.description === 'string' && record.description
        ? record.description
        : undefined,
    startDate,
    endDate: endDate ?? undefined,
    type: modeToEventType(record.mode),
    status: recordStatusToEventStatus(record.status),
    source: {
      type: EventSourceType.BLUESKY,
      id: uri,
      rawRecord: record,
    },
  };
  if (location) {
    dto.location = location;
  }
  return dto;
}

const isWebUrl = (uri: unknown): uri is string =>
  typeof uri === 'string' && /^https?:\/\//i.test(uri);

function validIsoString(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  return Number.isNaN(new Date(value).getTime()) ? null : value;
}

function toNumber(value: unknown): number {
  return typeof value === 'string' ? parseFloat(value) : (value as number);
}

function modeToEventType(mode: unknown): EventType {
  switch (mode) {
    case 'community.lexicon.calendar.event#virtual':
      return EventType.Online;
    case 'community.lexicon.calendar.event#hybrid':
      return EventType.Hybrid;
    default:
      return EventType.InPerson;
  }
}

function recordStatusToEventStatus(status: unknown): EventStatus {
  switch (status) {
    case 'community.lexicon.calendar.event#cancelled':
      return EventStatus.Cancelled;
    case 'community.lexicon.calendar.event#planned':
      return EventStatus.Draft;
    default:
      // scheduled, postponed, rescheduled, missing
      return EventStatus.Published;
  }
}

const VIRTUAL_MEETING_NAMES = [
  'online meeting link',
  'live stream',
  'livestream',
  'stream place',
  'video',
  'conference',
];

const NOT_A_MEETING_LINK_NAMES = [
  'openmeet event',
  'event image',
  'directions',
  'tickets',
  'billets',
  'register',
  'rsvp',
  'purchase',
  'get tickets',
  'luma',
  'meetup',
];

function findVirtualMeetingUrl(
  allUris: { uri: string; name?: string }[],
): string | null {
  const uris = allUris.filter((u) => isWebUrl(u.uri));

  for (const u of uris) {
    const n = u.name?.toLowerCase();
    if (n && VIRTUAL_MEETING_NAMES.some((p) => n.includes(p))) {
      return u.uri;
    }
  }

  for (const u of uris) {
    const n = u.name?.toLowerCase();
    if (!n || !NOT_A_MEETING_LINK_NAMES.some((p) => n.includes(p))) {
      return u.uri;
    }
  }

  return uris[0]?.uri || null;
}
