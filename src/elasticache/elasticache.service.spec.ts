import { ConfigService } from '@nestjs/config';
import { ElastiCacheService } from './elasticache.service';

describe('ElastiCacheService', () => {
  describe('delCount', () => {
    const makeService = (redis: unknown) => {
      const service = new ElastiCacheService({} as ConfigService);
      (service as any).redis = redis;
      return service;
    };

    it('should return 1 when this call removed the key', async () => {
      const del = jest.fn().mockResolvedValue(1);
      const service = makeService({ isOpen: true, del });

      await expect(service.delCount('k')).resolves.toBe(1);
      expect(del).toHaveBeenCalledWith('k');
    });

    it('should return 0 when the key was already gone', async () => {
      const service = makeService({
        isOpen: true,
        del: jest.fn().mockResolvedValue(0),
      });

      await expect(service.delCount('k')).resolves.toBe(0);
    });

    it('should return 0 when Redis is not connected', async () => {
      const del = jest.fn();
      const service = makeService({ isOpen: false, del });

      await expect(service.delCount('k')).resolves.toBe(0);
      expect(del).not.toHaveBeenCalled();
    });

    it('should return 0 and not log the key when the delete fails', async () => {
      const service = makeService({
        isOpen: true,
        del: jest.fn().mockRejectedValue(new Error('connection lost')),
      });
      const logError = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => undefined);

      await expect(service.delCount('email_verification:123456')).resolves.toBe(
        0,
      );
      expect(logError).toHaveBeenCalled();
      expect(String(logError.mock.calls[0][0])).not.toContain('123456');
    });
  });

  // Keys can hold one-time codes (email_verification:<code>), so a slow or
  // failing Redis call must not write the key to the log: only its first
  // part, which names what kind of key it is.
  describe('logs on a slow or failing call', () => {
    const key = 'email_verification:123456';

    const makeService = (redis: unknown) => {
      const service = new ElastiCacheService({} as ConfigService);
      (service as any).redis = { isOpen: true, ...(redis as object) };
      (service as any).OPERATION_TIMEOUT = 5;
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      const error = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => undefined);
      const logged = () =>
        [...warn.mock.calls, ...error.mock.calls]
          .map((call) => call.map(String).join(' '))
          .join('\n');
      return { service, logged };
    };

    const never = () => new Promise(() => undefined);
    const fails = () => Promise.reject(new Error('connection lost'));

    it.each([
      ['set fails', { set: fails }, (s: ElastiCacheService) => s.set(key, 1)],
      [
        'set times out',
        { set: never },
        (s: ElastiCacheService) => s.set(key, 1, 60),
      ],
      ['get fails', { get: fails }, (s: ElastiCacheService) => s.get(key)],
      ['get times out', { get: never }, (s: ElastiCacheService) => s.get(key)],
      [
        'getdel fails',
        { getDel: fails },
        (s: ElastiCacheService) => s.getdel(key),
      ],
      ['del fails', { del: fails }, (s: ElastiCacheService) => s.del(key)],
    ])(
      'should not log the key when %s',
      async (_what, redis, call: (s: ElastiCacheService) => Promise<any>) => {
        const { service, logged } = makeService(redis);

        await call(service);

        expect(logged()).toContain('email_verification');
        expect(logged()).not.toContain('123456');
      },
    );
  });
});
