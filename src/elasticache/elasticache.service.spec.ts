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
});
