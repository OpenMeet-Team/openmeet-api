import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { REQUEST } from '@nestjs/core';
import { MetaController } from './meta.controller';
import { EventQueryService } from '../event/services/event-query.service';
import { GroupService } from '../group/group.service';
import { EventSeriesService } from '../event-series/services/event-series.service';
import { EventVisibility } from '../core/constants/constant';

/**
 * Event series are no longer available, so the series meta page is not served
 * for any series, whatever the visibility of its template event. The event
 * meta pages are unchanged.
 */
describe('MetaController — event series page', () => {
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

  it.each([
    ['private', EventVisibility.Private],
    ['public', EventVisibility.Public],
    ['unlisted', EventVisibility.Unlisted],
  ])(
    'should not serve a series whose template event is %s',
    async (_label, visibility) => {
      mockEventQueryService.findEventBySlug.mockResolvedValue({
        slug: 'the-event',
        visibility,
      });

      await controller.getEventSeriesMeta('the-series', mockResponse);

      expect(mockResponse.status).toHaveBeenCalledWith(404);
      expect(mockResponse.send).toHaveBeenCalledWith('Event series not found');
      expect(mockResponse.send).not.toHaveBeenCalledWith(
        expect.stringContaining('The Series Name'),
      );
      expect(mockResponse.set).not.toHaveBeenCalled();
      expect(mockEventSeriesService.findBySlug).not.toHaveBeenCalled();
      expect(mockEventQueryService.findEventBySlug).not.toHaveBeenCalled();
    },
  );

  it('should not serve a series that has no template event on record', async () => {
    mockEventSeriesService.findBySlug.mockResolvedValue({
      ...series,
      templateEventSlug: null,
    });

    await controller.getEventSeriesMeta('the-series', mockResponse);

    expect(mockResponse.status).toHaveBeenCalledWith(404);
    expect(mockResponse.send).toHaveBeenCalledWith('Event series not found');
    expect(mockEventSeriesService.findBySlug).not.toHaveBeenCalled();
  });
});
