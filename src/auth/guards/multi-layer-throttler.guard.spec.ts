import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import {
  MultiLayerThrottlerGuard,
  RateLimitConfig,
} from './multi-layer-throttler.guard';
import { ElastiCacheService } from '../../elasticache/elasticache.service';

describe('MultiLayerThrottlerGuard', () => {
  // The limits on /auth/verify-email-code count keys made of the address and
  // the code that was tried.
  const config: RateLimitConfig = {
    email: { limit: 10, ttl: 3600 },
    composite: {
      limit: 5,
      ttl: 3600,
      fields: ['email', 'code'],
      keyPrefix: 'email_code',
    },
  };
  const body = { email: 'person@example.com', code: '123456' };

  const context = {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ body }) }),
  } as unknown as ExecutionContext;

  const makeGuard = (redis: unknown) => {
    const reflector = { get: jest.fn().mockReturnValue(config) };
    const cache = { getRedis: () => redis } as unknown as ElastiCacheService;
    return new MultiLayerThrottlerGuard(
      {} as any,
      {} as any,
      reflector as unknown as Reflector,
      cache,
    );
  };

  const consoleText = (spy: jest.SpyInstance) =>
    spy.mock.calls.map((call) => call.map(String).join(' ')).join('\n');

  beforeEach(() => {
    // Only the guard's own layers are under test here, not the per-IP one.
    jest.spyOn(ThrottlerGuard.prototype, 'canActivate').mockResolvedValue(true);
  });

  afterEach(() => jest.restoreAllMocks());

  it('should count the same Redis keys as before', async () => {
    // Live counters are keyed like this; a change would reset or split them.
    const incr = jest.fn().mockResolvedValue(1);
    const expire = jest.fn().mockResolvedValue(1);
    const guard = makeGuard({ incr, expire });

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(incr.mock.calls).toEqual([
      ['ratelimit:email:person@example.com'],
      ['ratelimit:email_code:person@example.com:123456'],
    ]);
    expect(expire.mock.calls).toEqual([
      ['ratelimit:email:person@example.com', 3600],
      ['ratelimit:email_code:person@example.com:123456', 3600],
    ]);
  });

  it('should not log the address or the code when a counter fails', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const guard = makeGuard({
      incr: jest.fn().mockRejectedValue(new Error('connection lost')),
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(error).toHaveBeenCalled();
    expect(consoleText(error)).toContain('ratelimit:email_code');
    expect(consoleText(error)).not.toContain('123456');
    expect(consoleText(error)).not.toContain('person@example.com');
  });

  it('should not log the address or the code when Redis is not connected', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const guard = makeGuard(null);

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(warn).toHaveBeenCalled();
    expect(consoleText(warn)).not.toContain('123456');
    expect(consoleText(warn)).not.toContain('person@example.com');
  });
});
