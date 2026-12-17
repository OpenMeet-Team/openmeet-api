import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { REQUEST } from '@nestjs/core';
import { MetaController } from './meta.controller';
import { EventQueryService } from '../event/services/event-query.service';
import { GroupService } from '../group/group.service';
import { EventSeriesService } from '../event-series/services/event-series.service';
import { EventVisibility } from '../core/constants/constant';

/**
 * The series meta page follows the visibility of the series' template event,
 * the same way the event meta page treats the event itself: private is not
 * served (404), unlisted is served but not indexed, public is served.
 */
describe('MetaController — event series visibility', () => {
  let controller: MetaController;
  let mockResponse: any;

  const mockEventQueryService = { findEventBySlug: jest.fn() };
  const mockEventSeriesService = { findBySlug: jest.fn() };

  const series = {
    slug: 'the-series',
    name: 'The Series Name',
    description: 'The series description',
    templateEventSlug: 'the-event',
    recurrenceRule: { frequency: 'WEEKLY' },
    recurrenceDescription: 'Every week',
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [MetaController],
      providers: [
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(
              (key: string) =>
                ({
                  'app.frontendDomain': 'https://platform.openmeet.net',
                  'app.backendDomain': 'https://api.openmeet.net',
                })[key],
            ),
          },
        },
        { provide: EventQueryService, useValue: mockEventQueryService },
        { provide: GroupService, useValue: { findGroupBySlug: jest.fn() } },
        { provide: EventSeriesService, useValue: mockEventSeriesService },
        { provide: REQUEST, useValue: {} },
      ],
    }).compile();
    controller = module.get<MetaController>(MetaController);

    mockResponse = {
      status: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
    };
    mockEventSeriesService.findBySlug.mockResolvedValue(series);
  });

  it('should not serve a series whose template event is private', async () => {
    mockEventQueryService.findEventBySlug.mockResolvedValue({
      slug: 'the-event',
      visibility: EventVisibility.Private,
    });

    await controller.getEventSeriesMeta('the-series', mockResponse);

    expect(mockEventQueryService.findEventBySlug).toHaveBeenCalledWith(
      'the-event',
    );
    expect(mockResponse.status).toHaveBeenCalledWith(404);
    expect(mockResponse.send).toHaveBeenCalledWith('Event series not found');
    expect(mockResponse.send).not.toHaveBeenCalledWith(
      expect.stringContaining('The Series Name'),
    );
  });

  it('should serve a series whose template event is public, for indexing', async () => {
    mockEventQueryService.findEventBySlug.mockResolvedValue({
      slug: 'the-event',
      visibility: EventVisibility.Public,
    });

    await controller.getEventSeriesMeta('the-series', mockResponse);

    expect(mockResponse.status).not.toHaveBeenCalledWith(404);
    expect(mockResponse.send.mock.calls[0][0]).toContain('The Series Name');
    expect(mockResponse.set).toHaveBeenCalledWith(
      expect.objectContaining({ 'X-Robots-Tag': 'index, follow' }),
    );
  });

  it('should serve a series whose template event is unlisted, but not for indexing', async () => {
    mockEventQueryService.findEventBySlug.mockResolvedValue({
      slug: 'the-event',
      visibility: EventVisibility.Unlisted,
    });

    await controller.getEventSeriesMeta('the-series', mockResponse);

    expect(mockResponse.status).not.toHaveBeenCalledWith(404);
    expect(mockResponse.send.mock.calls[0][0]).toContain('The Series Name');
    expect(mockResponse.set).toHaveBeenCalledWith(
      expect.objectContaining({ 'X-Robots-Tag': 'noindex, nofollow' }),
    );
  });

  it('should still serve a series that has no template event on record', async () => {
    mockEventSeriesService.findBySlug.mockResolvedValue({
      ...series,
      templateEventSlug: null,
    });

    await controller.getEventSeriesMeta('the-series', mockResponse);

    expect(mockEventQueryService.findEventBySlug).not.toHaveBeenCalled();
    expect(mockResponse.send.mock.calls[0][0]).toContain('The Series Name');
  });
});
