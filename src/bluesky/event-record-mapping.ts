import { EventEntity } from '../event/infrastructure/persistence/relational/entities/event.entity';
import { BlueskyLocation, BlueskyEventUri } from './BlueskyTypes';
import { mergeArrayField } from './atproto-record-merge.utils';

/**
 * Pure row -> community.lexicon.calendar.event mapping, shared by the
 * publisher (BlueskyService.createEventRecord) and the parity comparison
 * (src/atproto-parity). Everything here is side-effect free: image upload,
 * media[], openMeetMeta, lexicon validation and putRecord stay in the
 * publisher. Keep the two callers on this one function so the comparison
 * always checks the mapping the publisher actually uses.
 */

export const DEFAULT_ATPROTO_SOURCE_ID = 'net.openmeet';
export const DEFAULT_APP_URL = 'https://platform.openmeet.net';

// Convert event type to lexicon mode
export const EVENT_MODE_MAP: Record<string, string> = {
  'in-person': 'community.lexicon.calendar.event#inperson',
  online: 'community.lexicon.calendar.event#virtual',
  hybrid: 'community.lexicon.calendar.event#hybrid',
};

// Convert event status to lexicon status
export const EVENT_STATUS_MAP: Record<string, string> = {
  draft: 'community.lexicon.calendar.event#planned',
  published: 'community.lexicon.calendar.event#scheduled',
  cancelled: 'community.lexicon.calendar.event#cancelled',
};

export interface EventRecordMappingOptions {
  /** ATPROTO_SOURCE_ID: tags the array entries OpenMeet owns. */
  sourceId: string;
  /** APP_URL: base of the "OpenMeet Event" link. */
  baseUrl: string;
}

/**
 * Read the mapping options the same way the publisher does: `get` is
 * ConfigService.get (publisher, Nest services) or a process.env lookup (CLI).
 */
export function resolveEventRecordMappingOptions(
  get: (key: string) => string | undefined | null,
): EventRecordMappingOptions {
  return {
    sourceId: get('ATPROTO_SOURCE_ID') || DEFAULT_ATPROTO_SOURCE_ID,
    baseUrl: get('APP_URL') || DEFAULT_APP_URL,
  };
}

/**
 * Ensure a URL string has a protocol prefix.
 * If no protocol is present, prepends https://.
 */
export function ensureUri(url: string): string {
  if (!/^https?:\/\//i.test(url)) {
    return `https://${url}`;
  }
  return url;
}

/**
 * Remove all properties with null or undefined values from an object.
 * AT Protocol does not allow null for optional fields -- they must be omitted.
 */
export function stripNullish(obj: Record<string, any>): Record<string, any> {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== null && v !== undefined),
  );
}

type MappableEvent = Pick<
  EventEntity,
  | 'name'
  | 'description'
  | 'createdAt'
  | 'startDate'
  | 'endDate'
  | 'type'
  | 'status'
  | 'location'
  | 'lat'
  | 'lon'
  | 'locationOnline'
  | 'slug'
>;

/** The locations[] entries OpenMeet owns for this row. */
export function buildOpenMeetLocations(
  event: MappableEvent,
  sourceId: string,
): BlueskyLocation[] {
  const locations: BlueskyLocation[] = [];

  // Add physical location if exists
  // ATProto schema: $type discriminator, latitude/longitude as strings, name field
  if (event.location && event.lat != null && event.lon != null) {
    locations.push({
      $type: 'community.lexicon.location.geo',
      latitude: String(event.lat),
      longitude: String(event.lon),
      name: event.location,
      source: sourceId,
    });
  }

  // Add online location if exists
  // ATProto schema: $type discriminator for union types
  if (event.locationOnline) {
    locations.push({
      $type: 'community.lexicon.calendar.event#uri',
      uri: ensureUri(event.locationOnline),
      name: 'Online Meeting Link',
      source: sourceId,
    });
  }

  return locations;
}

/** The uris[] entries OpenMeet owns for this row. */
export function buildOpenMeetUris(
  event: MappableEvent,
  options: EventRecordMappingOptions,
): BlueskyEventUri[] {
  const { sourceId, baseUrl } = options;
  const uris: BlueskyEventUri[] = [];

  // Add online location to uris if it exists
  if (event.locationOnline) {
    uris.push({
      $type: 'community.lexicon.calendar.event#uri',
      uri: ensureUri(event.locationOnline),
      name: 'Online Meeting Link',
      source: sourceId,
    });
  }

  // Add OpenMeet event URL to uris to help with matching
  const openmeetEventUrl = `${baseUrl}/events/${event.slug}`;

  // Check if we already have an OpenMeet Event URI to avoid duplicates
  const existingOpenMeetUri = uris.find(
    (uri) =>
      uri.name === 'OpenMeet Event' ||
      (uri.uri && uri.uri.includes(`/events/${event.slug}`)),
  );

  if (!existingOpenMeetUri) {
    uris.push({
      $type: 'community.lexicon.calendar.event#uri',
      uri: openmeetEventUrl,
      name: 'OpenMeet Event',
      source: sourceId,
    });
  }

  return uris;
}

/**
 * The record fields OpenMeet derives from a row, merged over `base` (the
 * stored PDS record, so other apps' fields and array entries survive).
 * Does not include media[] or openMeetMeta (they need the image upload).
 */
export function buildEventRecordCore(
  event: MappableEvent,
  base: Record<string, unknown>,
  options: EventRecordMappingOptions,
): Record<string, any> {
  const { sourceId } = options;
  return stripNullish({
    ...base,
    $type: 'community.lexicon.calendar.event',
    name: event.name,
    description: event.description,
    createdAt:
      (base.createdAt as string) ??
      (event.createdAt instanceof Date
        ? event.createdAt.toISOString()
        : event.createdAt),
    startsAt:
      event.startDate instanceof Date
        ? event.startDate.toISOString()
        : event.startDate,
    endsAt:
      event.endDate instanceof Date
        ? event.endDate.toISOString()
        : event.endDate,
    mode: EVENT_MODE_MAP[event.type] || EVENT_MODE_MAP['in-person'],
    status: EVENT_STATUS_MAP[event.status] || EVENT_STATUS_MAP['published'],
    locations: mergeArrayField(
      base.locations as any[],
      buildOpenMeetLocations(event, sourceId),
      sourceId,
    ),
    uris: mergeArrayField(
      base.uris as any[],
      buildOpenMeetUris(event, options),
      sourceId,
    ),
  });
}
