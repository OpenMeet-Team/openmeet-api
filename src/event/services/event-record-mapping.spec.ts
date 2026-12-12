import { eventRecordToExternalEventDto } from './event-record-mapping';
import { EventSourceType } from '../../core/constants/source-type.constant';

const URI = 'at://did:plc:abc/community.lexicon.calendar.event/rkey1';

describe('eventRecordToExternalEventDto', () => {
  it('maps the record fields ingest maps', () => {
    const record = {
      $type: 'community.lexicon.calendar.event',
      name: 'Edited in atmo',
      description: 'New description',
      startsAt: '2026-12-20T18:00:00.000Z',
      endsAt: '2026-12-20T20:00:00.000Z',
      mode: 'community.lexicon.calendar.event#hybrid',
      status: 'community.lexicon.calendar.event#cancelled',
      locations: [
        {
          $type: 'community.lexicon.location.geo',
          latitude: '40.7128',
          longitude: '-74.006',
          name: 'Town Hall',
        },
      ],
      uris: [
        {
          uri: 'https://meet.example.com/abc',
          name: 'Online Meeting Link',
        },
      ],
    };

    const dto = eventRecordToExternalEventDto(record, URI);

    expect(dto).toEqual({
      name: 'Edited in atmo',
      description: 'New description',
      startDate: '2026-12-20T18:00:00.000Z',
      endDate: '2026-12-20T20:00:00.000Z',
      type: 'hybrid',
      status: 'cancelled',
      location: {
        lat: 40.7128,
        lon: -74.006,
        description: 'Town Hall',
        url: 'https://meet.example.com/abc',
      },
      source: {
        type: EventSourceType.BLUESKY,
        id: URI,
        rawRecord: record,
      },
    });
  });

  it('never carries visibility, image, url or source metadata', () => {
    const dto = eventRecordToExternalEventDto(
      { name: 'x', startsAt: '2026-12-20T18:00:00.000Z' },
      URI,
    )!;

    expect(dto).not.toHaveProperty('visibility');
    expect(dto).not.toHaveProperty('image');
    expect(dto.source).not.toHaveProperty('url');
    expect(dto.source).not.toHaveProperty('metadata');
  });

  it('defaults mode and status as ingest does', () => {
    const dto = eventRecordToExternalEventDto(
      { name: 'x', startsAt: '2026-12-20T18:00:00.000Z' },
      URI,
    )!;
    expect(dto.type).toBe('in-person');
    expect(dto.status).toBe('published');
    expect(dto.endDate).toBeUndefined();
    expect(dto.location).toBeUndefined();
  });

  it('maps planned to draft and postponed/rescheduled to published', () => {
    const map = (status: string) =>
      eventRecordToExternalEventDto(
        { name: 'x', startsAt: '2026-12-20T18:00:00.000Z', status },
        URI,
      )!.status;
    expect(map('community.lexicon.calendar.event#planned')).toBe('draft');
    expect(map('community.lexicon.calendar.event#postponed')).toBe(
      'published',
    );
    expect(map('community.lexicon.calendar.event#rescheduled')).toBe(
      'published',
    );
  });

  it('builds an address description from an address location', () => {
    const dto = eventRecordToExternalEventDto(
      {
        name: 'x',
        startsAt: '2026-12-20T18:00:00.000Z',
        locations: [
          {
            name: 'Library',
            street: '1 Main St',
            locality: 'Springfield',
            region: 'IL',
            postalCode: '62701',
            country: 'US',
          },
        ],
      },
      URI,
    )!;
    expect(dto.location).toEqual({
      description: 'Library, 1 Main St, Springfield, IL 62701, US',
    });
  });

  it('ignores non-web uris and falls back to the first web uri, as ingest does', () => {
    const dto = eventRecordToExternalEventDto(
      {
        name: 'x',
        startsAt: '2026-12-20T18:00:00.000Z',
        uris: [
          { uri: 'at://did:plc:venue/place/1', name: 'Venue' },
          {
            uri: 'https://platform.openmeet.net/events/x',
            name: 'OpenMeet Event',
          },
        ],
      },
      URI,
    )!;
    // Fallback is the first web URI, as ingest does
    expect(dto.location).toEqual({
      url: 'https://platform.openmeet.net/events/x',
    });
  });

  it('returns null when the record has no name or no valid startsAt', () => {
    expect(
      eventRecordToExternalEventDto({ startsAt: '2026-12-20T18:00:00Z' }, URI),
    ).toBeNull();
    expect(eventRecordToExternalEventDto({ name: 'x' }, URI)).toBeNull();
    expect(
      eventRecordToExternalEventDto(
        { name: 'x', startsAt: 'not-a-date' },
        URI,
      ),
    ).toBeNull();
  });

  it('keeps an empty description empty (no placeholder text)', () => {
    const dto = eventRecordToExternalEventDto(
      { name: 'x', startsAt: '2026-12-20T18:00:00.000Z' },
      URI,
    )!;
    expect(dto.description).toBeUndefined();
  });
});
