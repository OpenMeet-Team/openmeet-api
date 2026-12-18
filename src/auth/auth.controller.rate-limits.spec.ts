import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

/**
 * The limits the sign-in code routes really have in production, run through
 * the guard against a counting Redis stand-in: what a stranger who knows only
 * someone's email address can do to them.
 */
describe('AuthController sign-in code limits (production values)', () => {
  let AuthController: any;
  let MultiLayerThrottlerGuard: any;
  let ThrottlerGuard: any;

  beforeAll(() => {
    const before = process.env.NODE_ENV;
    jest.isolateModules(() => {
      process.env.NODE_ENV = 'production';
      AuthController = jest.requireActual('./auth.controller').AuthController;
      MultiLayerThrottlerGuard = jest.requireActual(
        './guards/multi-layer-throttler.guard',
      ).MultiLayerThrottlerGuard;
      ThrottlerGuard = jest.requireActual('@nestjs/throttler').ThrottlerGuard;
    });
    process.env.NODE_ENV = before;
  });

  const counters = new Map<string, number>();
  const redis = {
    incr: jest.fn((key: string) => {
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return Promise.resolve(next);
    }),
    expire: jest.fn(() => Promise.resolve(1)),
  };

  const guard = () =>
    new MultiLayerThrottlerGuard({} as any, {} as any, new Reflector(), {
      getRedis: () => redis,
    } as any);

  const call = (handler: string, body: Record<string, string>) =>
    guard().canActivate({
      getHandler: () => AuthController.prototype[handler],
      getClass: () => AuthController,
      switchToHttp: () => ({ getRequest: () => ({ body }) }),
    } as unknown as ExecutionContext);

  const victim = 'victim@example.com';

  beforeEach(() => {
    counters.clear();
    // The per-IP layer is not what is under test here.
    jest.spyOn(ThrottlerGuard.prototype, 'canActivate').mockResolvedValue(true);
  });

  afterEach(() => jest.restoreAllMocks());

  it('should let the owner ask for a code after a stranger tried wrong codes with their address', async () => {
    for (let i = 0; i < 20; i++) {
      await call('verifyEmailCode', {
        email: victim,
        code: String(100000 + i),
      }).catch(() => false);
    }

    await expect(call('requestLoginCode', { email: victim })).resolves.toBe(
      true,
    );
  });

  it('should let the owner try their code, with the flow id they were given, after a stranger tried wrong codes', async () => {
    for (let i = 0; i < 20; i++) {
      await call('verifyEmailCode', {
        email: victim,
        code: String(100000 + i),
      }).catch(() => false);
    }

    await expect(
      call('verifyEmailCode', {
        email: victim,
        code: '654321',
        flowId: 'f'.repeat(43),
      }),
    ).resolves.toBe(true);
  });
});
