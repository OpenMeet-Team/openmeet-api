import axios from 'axios';
import { IntegrationGeocodingService } from './integration-geocoding.service';
import { TenantConnectionService } from '../../tenant/tenant.service';
import { ElastiCacheService } from '../../elasticache/elasticache.service';
import { EventEntity } from '../infrastructure/persistence/relational/entities/event.entity';

describe('IntegrationGeocodingService', () => {
  let service: IntegrationGeocodingService;
  let cacheStore: Map<string, unknown>;
  let cache: {
    get: jest.Mock;
    set: jest.Mock;
    isConnected: jest.Mock;
    acquireLock: jest.Mock;
  };
  let queryBuilder: {
    update: jest.Mock;
    set: jest.Mock;
    where: jest.Mock;
    andWhere: jest.Mock;
    execute: jest.Mock;
  };
  let tenantService: { getTenantConnection: jest.Mock };
  let getSpy: jest.SpyInstance;
  let sleepSpy: jest.SpyInstance;

  const hit = (lat: string, lon: string) => ({ data: [{ lat, lon }] });
  const empty = { data: [] };
  const job = {
    tenantId: 'tenant1',
    eventId: 7,
    address: 'Toscano, Whitefield, Bengaluru',
  };

  beforeEach(() => {
    cacheStore = new Map();
    cache = {
      get: jest.fn((key: string) =>
        Promise.resolve(cacheStore.get(key) ?? null),
      ),
      set: jest.fn((key: string, value: unknown) => {
        cacheStore.set(key, value);
        return Promise.resolve();
      }),
      isConnected: jest.fn().mockReturnValue(true),
      acquireLock: jest.fn().mockResolvedValue(true),
    };
    queryBuilder = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const repository = {
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
    };
    tenantService = {
      getTenantConnection: jest.fn().mockResolvedValue({
        getRepository: jest.fn().mockReturnValue(repository),
      }),
    };

    service = new IntegrationGeocodingService(
      tenantService as unknown as TenantConnectionService,
      cache as unknown as ElastiCacheService,
    );
    // No real waiting in unit tests; the spacing itself is asserted via the spy
    sleepSpy = jest.spyOn(service as any, 'sleep').mockResolvedValue(undefined);
    getSpy = jest.spyOn(axios, 'get');
  });

  afterEach(() => {
    getSpy.mockRestore();
    service.onModuleDestroy();
  });

  it('should return from enqueue synchronously without calling Nominatim', () => {
    getSpy.mockResolvedValue(hit('1', '2'));

    const returned = service.enqueue(job);

    expect(returned).toBeUndefined();
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('should geocode and apply lat/lon guarded by address, keeping updatedAt', async () => {
    getSpy.mockResolvedValue(hit('12.97', '77.71'));

    service.enqueue(job);
    await service.whenIdle();

    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(tenantService.getTenantConnection).toHaveBeenCalledWith('tenant1');
    expect(queryBuilder.update).toHaveBeenCalledWith(EventEntity);
    const setArg = queryBuilder.set.mock.calls[0][0];
    expect(setArg.lat).toBe(12.97);
    expect(setArg.lon).toBe(77.71);
    expect(setArg.updatedAt()).toBe('"updatedAt"');
    expect(queryBuilder.where).toHaveBeenCalledWith('id = :id', { id: 7 });
    expect(queryBuilder.andWhere).toHaveBeenCalledWith('location = :address', {
      address: job.address,
    });
  });

  it('should drop text up to each comma after an empty result', async () => {
    getSpy
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce(hit('12.97', '77.71'));

    service.enqueue(job);
    await service.whenIdle();

    const queries = getSpy.mock.calls.map(([url]) =>
      decodeURIComponent(new URL(url).searchParams.get('q') as string),
    );
    expect(queries).toEqual([
      'Toscano, Whitefield, Bengaluru',
      'Whitefield, Bengaluru',
      'Bengaluru',
    ]);
    expect(queryBuilder.execute).toHaveBeenCalledTimes(1);
  });

  it('should cache a hit so the same address never reaches Nominatim again', async () => {
    getSpy.mockResolvedValue(hit('12.97', '77.71'));

    service.enqueue(job);
    await service.whenIdle();
    service.enqueue({
      ...job,
      eventId: 8,
      address: '  toscano,  Whitefield, BENGALURU ',
    });
    await service.whenIdle();

    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(cache.set).toHaveBeenCalledWith(
      IntegrationGeocodingService.cacheKey(job.address),
      { lat: 12.97, lon: 77.71 },
      IntegrationGeocodingService.HIT_TTL_SECONDS,
    );
    expect(queryBuilder.execute).toHaveBeenCalledTimes(2);
  });

  it('should cache a miss once every variant comes back empty', async () => {
    getSpy.mockResolvedValue(empty);

    service.enqueue(job);
    await service.whenIdle();
    service.enqueue({ ...job, eventId: 8 });
    await service.whenIdle();

    expect(getSpy).toHaveBeenCalledTimes(3); // one walk of the chain, not two
    expect(cache.set).toHaveBeenCalledWith(
      IntegrationGeocodingService.cacheKey(job.address),
      { miss: true },
      IntegrationGeocodingService.MISS_TTL_SECONDS,
    );
    expect(queryBuilder.execute).not.toHaveBeenCalled();
  });

  it('should stop at the first error (429) and not cache it', async () => {
    getSpy.mockRejectedValue(
      Object.assign(new Error('Request failed with status code 429'), {
        isAxiosError: true,
        response: { status: 429 },
      }),
    );

    service.enqueue(job);
    await service.whenIdle();

    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(cache.set).not.toHaveBeenCalled();
    expect(queryBuilder.execute).not.toHaveBeenCalled();
  });

  it('should stop at a timeout too, without trying shorter variants', async () => {
    getSpy.mockRejectedValue(new Error('timeout of 5000ms exceeded'));

    service.enqueue(job);
    await service.whenIdle();

    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('should run one request at a time and take the shared slot before each', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    getSpy.mockImplementation(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight--;
      return hit('1', '2');
    });

    service.enqueue({ ...job, eventId: 1, address: 'A' });
    service.enqueue({ ...job, eventId: 2, address: 'B' });
    service.enqueue({ ...job, eventId: 3, address: 'C' });
    await service.whenIdle();

    expect(getSpy).toHaveBeenCalledTimes(3);
    expect(maxInFlight).toBe(1);
    expect(cache.acquireLock).toHaveBeenCalledTimes(3);
    expect(cache.acquireLock).toHaveBeenCalledWith(
      IntegrationGeocodingService.SLOT_KEY,
      IntegrationGeocodingService.MIN_INTERVAL_MS,
    );
    for (const [
      i,
      call,
    ] of cache.acquireLock.mock.invocationCallOrder.entries()) {
      expect(call).toBeLessThan(getSpy.mock.invocationCallOrder[i]);
    }
  });

  it('should wait for the shared slot while another pod holds it', async () => {
    cache.acquireLock
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    getSpy.mockResolvedValue(hit('1', '2'));

    service.enqueue(job);
    await service.whenIdle();

    expect(cache.acquireLock).toHaveBeenCalledTimes(3);
    expect(sleepSpy).toHaveBeenCalledWith(
      IntegrationGeocodingService.SLOT_POLL_MS,
    );
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it('should space requests locally when Redis is unavailable', async () => {
    cache.isConnected.mockReturnValue(false);
    getSpy.mockResolvedValue(empty);

    service.enqueue({ ...job, address: 'A, B' });
    await service.whenIdle();

    expect(cache.acquireLock).not.toHaveBeenCalled();
    expect(getSpy).toHaveBeenCalledTimes(2);
    // The second attempt follows the first immediately, so it must wait
    const waits = sleepSpy.mock.calls.map(([ms]) => ms);
    expect(waits.length).toBeGreaterThanOrEqual(1);
    expect(Math.max(...waits)).toBeGreaterThan(
      IntegrationGeocodingService.MIN_INTERVAL_MS - 100,
    );
  });

  it('should guard the update with the address exactly as stored', async () => {
    getSpy.mockResolvedValue(hit('1', '2'));
    const stored = '  Foo,  Bar ';

    service.enqueue({ ...job, address: stored });
    await service.whenIdle();

    expect(queryBuilder.andWhere).toHaveBeenCalledWith('location = :address', {
      address: stored,
    });
    const query = new URL(getSpy.mock.calls[0][0]).searchParams.get('q');
    expect(query).toBe('Foo,  Bar');
  });

  it('should treat a non-array 200 as transient: no shorter variants, no cache', async () => {
    getSpy.mockResolvedValue({ data: '<html>blocked</html>' });

    service.enqueue(job);
    await service.whenIdle();

    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(cache.set).not.toHaveBeenCalled();
    expect(queryBuilder.execute).not.toHaveBeenCalled();
  });

  it('should bypass a connected but failing Redis after a bounded wait', async () => {
    cache.acquireLock.mockResolvedValue(false);
    getSpy.mockResolvedValue(hit('1', '2'));

    service.enqueue({ ...job, eventId: 1, address: 'A' });
    await service.whenIdle();
    expect(cache.acquireLock).toHaveBeenCalledTimes(
      IntegrationGeocodingService.SLOT_MAX_ATTEMPTS,
    );
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Within the bypass window the next job doesn't poll Redis at all
    service.enqueue({ ...job, eventId: 2, address: 'B' });
    await service.whenIdle();
    expect(cache.acquireLock).toHaveBeenCalledTimes(
      IntegrationGeocodingService.SLOT_MAX_ATTEMPTS,
    );
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it('should time out a hanging slot call instead of stalling the queue', async () => {
    cache.acquireLock.mockImplementation(() => new Promise(() => {}));
    getSpy.mockResolvedValue(hit('1', '2'));

    service.enqueue(job);
    await service.whenIdle();

    expect(sleepSpy).toHaveBeenCalledWith(
      IntegrationGeocodingService.SLOT_CALL_TIMEOUT_MS,
    );
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(queryBuilder.execute).toHaveBeenCalledTimes(1);
  });

  it('should treat a rejected slot call as not acquired', async () => {
    cache.acquireLock
      .mockRejectedValueOnce(new Error('READONLY'))
      .mockResolvedValue(true);
    getSpy.mockResolvedValue(hit('1', '2'));

    service.enqueue(job);
    await service.whenIdle();

    expect(cache.acquireLock).toHaveBeenCalledTimes(2);
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it('should keep one pending job per event, with the latest address', async () => {
    let release: () => void = () => {};
    getSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(hit('1', '2'));
        }),
    );
    getSpy.mockResolvedValue(hit('3', '4'));

    service.enqueue({ ...job, eventId: 1, address: 'First' });
    await new Promise((resolve) => setImmediate(resolve)); // job 1 is in flight
    service.enqueue({ ...job, eventId: 2, address: 'Old' });
    service.enqueue({ ...job, eventId: 2, address: 'New' });
    expect(service.pendingCount).toBe(1);
    release();
    await service.whenIdle();

    const queries = getSpy.mock.calls.map(([url]) =>
      new URL(url).searchParams.get('q'),
    );
    expect(queries).toEqual(['First', 'New']);
  });

  it('should drop new events when the queue is full', () => {
    getSpy.mockImplementation(() => new Promise(() => {})); // never settles
    for (let i = 0; i <= IntegrationGeocodingService.MAX_PENDING + 5; i++) {
      service.enqueue({ ...job, eventId: i, address: `Addr ${i}` });
    }

    expect(service.pendingCount).toBe(IntegrationGeocodingService.MAX_PENDING);
  });

  it('should keep draining after a job fails', async () => {
    tenantService.getTenantConnection
      .mockRejectedValueOnce(new Error('tenant lookup failed'))
      .mockResolvedValue({
        getRepository: () => ({
          createQueryBuilder: () => queryBuilder,
        }),
      });
    getSpy.mockResolvedValue(hit('1', '2'));

    service.enqueue({ ...job, eventId: 1, address: 'A' });
    service.enqueue({ ...job, eventId: 2, address: 'B' });
    await service.whenIdle();

    expect(queryBuilder.execute).toHaveBeenCalledTimes(1);
    expect(service.pendingCount).toBe(0);
  });

  it('should start a new drain for work enqueued after the queue went idle', async () => {
    getSpy.mockResolvedValue(hit('1', '2'));

    service.enqueue({ ...job, eventId: 1, address: 'A' });
    await service.whenIdle();
    service.enqueue({ ...job, eventId: 2, address: 'B' });
    await service.whenIdle();

    expect(queryBuilder.execute).toHaveBeenCalledTimes(2);
  });

  it('should ignore empty addresses and work after shutdown', async () => {
    service.enqueue({ ...job, address: '   ' });
    service.onModuleDestroy();
    service.enqueue(job);
    await service.whenIdle();

    expect(service.pendingCount).toBe(0);
    expect(getSpy).not.toHaveBeenCalled();
  });
});
