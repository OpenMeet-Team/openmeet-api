import { HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailVerificationCodeService } from './email-verification-code.service';
import { ElastiCacheService } from '../../elasticache/elasticache.service';

/**
 * An emailed code belongs to the flow (the browser) that asked for it: the
 * flow id comes back with the code request and goes with the code. Someone
 * who knows only the address has no flow id, so they can neither use up
 * tries on that code nor cancel it.
 */
describe('EmailVerificationCodeService flows', () => {
  let store: Map<string, unknown>;
  let service: EmailVerificationCodeService;

  const cache = {
    get: jest.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    set: jest.fn((key: string, value: unknown) => {
      store.set(key, value);
      return Promise.resolve();
    }),
    del: jest.fn((key: string) => {
      store.delete(key);
      return Promise.resolve();
    }),
    delCount: jest.fn((key: string) =>
      Promise.resolve(store.delete(key) ? 1 : 0),
    ),
    // Redis INCR with an expiry set by the call that made the counter
    incrWithTtl: jest.fn((key: string) => {
      const next = ((store.get(key) as number) ?? 0) + 1;
      store.set(key, next);
      return Promise.resolve(next);
    }),
  };

  const config = {
    get: jest.fn(() => ({
      codeLength: 6,
      expirySeconds: 600,
      maxCollisionRetries: 5,
    })),
  };

  const owner = { userId: 7, tenantId: 'tenant-a', email: 'owner@example.com' };
  const issue = (flowId?: string, who = owner) =>
    service.issueCode(who.userId, who.tenantId, who.email, flowId);
  const verify = (code: string, flowId?: string, email = owner.email) =>
    service.validateCode(code, email, { flowId, tenantId: owner.tenantId });
  const wrong = (code: string) => (code === '111111' ? '222222' : '111111');

  beforeEach(() => {
    store = new Map();
    jest.clearAllMocks();
    service = new EmailVerificationCodeService(
      cache as unknown as ElastiCacheService,
      config as unknown as ConfigService,
    );
  });

  it('should give a flow id with each code, and accept the code once with it', async () => {
    const { code, flowId } = await issue();

    expect(flowId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await expect(verify(code, flowId)).resolves.toMatchObject({
      userId: owner.userId,
      tenantId: owner.tenantId,
      email: owner.email,
    });
    await expect(verify(code, flowId)).resolves.toBeNull();
  });

  it('should refuse the code with another flow id, or with another address', async () => {
    const { code, flowId } = await issue();
    const other = await issue();

    await expect(verify(code, other.flowId)).resolves.toBeNull();
    await expect(
      verify(code, flowId, 'stranger@example.com'),
    ).resolves.toBeNull();
    await expect(verify(code, flowId)).resolves.not.toBeNull();
  });

  it('should kill a code after five wrong tries in its flow, with or without the flow id', async () => {
    const { code, flowId } = await issue();

    for (let i = 0; i < 5; i++) {
      await expect(verify(wrong(code), flowId)).resolves.toBeNull();
    }

    await expect(verify(code, flowId)).resolves.toBeNull();
    await expect(verify(code)).resolves.toBeNull();
  });

  it('should count wrong tries sent at the same moment', async () => {
    const { code, flowId } = await issue();

    await Promise.all(
      Array.from({ length: 10 }, () => verify(wrong(code), flowId)),
    );

    await expect(verify(code, flowId)).resolves.toBeNull();
  });

  it('should accept the code after four wrong tries in its flow', async () => {
    const { code, flowId } = await issue();

    for (let i = 0; i < 4; i++) await verify(wrong(code), flowId);

    await expect(verify(code, flowId)).resolves.not.toBeNull();
  });

  it('should not cancel the owner code when someone else asks for a new code for the same address', async () => {
    const mine = await issue();
    await issue(); // a stranger asks, and gets a flow of their own

    await expect(verify(mine.code, mine.flowId)).resolves.not.toBeNull();
  });

  it('should replace the code, and start the tries again, when the same flow asks again', async () => {
    const first = await issue();
    for (let i = 0; i < 4; i++) await verify(wrong(first.code), first.flowId);

    const again = await issue(first.flowId);

    expect(again.flowId).toBe(first.flowId);
    await expect(verify(first.code, first.flowId)).resolves.toBeNull();
    for (let i = 0; i < 3; i++) await verify(wrong(again.code), again.flowId);
    await expect(verify(again.code, again.flowId)).resolves.not.toBeNull();
  });

  it('should start a new flow when asked with a flow id that belongs to someone else', async () => {
    const theirs = await issue(undefined, {
      userId: 8,
      tenantId: 'tenant-a',
      email: 'other@example.com',
    });

    const mine = await issue(theirs.flowId);

    expect(mine.flowId).not.toBe(theirs.flowId);
    await expect(verify(mine.code, mine.flowId)).resolves.not.toBeNull();
  });

  it('should refuse a flow from another tenant', async () => {
    const { code, flowId } = await issue();

    await expect(
      service.validateCode(code, owner.email, {
        flowId,
        tenantId: 'tenant-b',
      }),
    ).resolves.toBeNull();
  });

  it('should refuse a malformed flow id rather than treat it as no flow id', async () => {
    const { code } = await issue();

    await expect(verify(code, 'not-a-flow')).resolves.toBeNull();
    await expect(verify(code)).resolves.not.toBeNull();
  });

  describe('codes sent to one address', () => {
    beforeEach(() => {
      (service as any).limits = {
        ...(service as any).limits,
        sendsPerEmail: { limit: 3, ttlSeconds: 3600 },
      };
    });

    it('should stop sending more codes after the limit, and still accept a code already sent', async () => {
      const mine = await issue();
      await issue();
      await issue();

      await expect(issue()).rejects.toMatchObject({
        status: HttpStatus.TOO_MANY_REQUESTS,
      });
      await expect(verify(mine.code, mine.flowId)).resolves.not.toBeNull();
    });

    it('should count sends per tenant and address only', async () => {
      await issue();
      await issue();
      await issue();

      await expect(
        issue(undefined, { ...owner, email: 'someone-else@example.com' }),
      ).resolves.toHaveProperty('code');
    });
  });

  describe('clients that send no flow id', () => {
    beforeEach(() => {
      (service as any).limits = {
        ...(service as any).limits,
        legacyTriesPerEmail: { limit: 10, ttlSeconds: 3600 },
      };
    });

    it('should still accept the code without the flow id, once', async () => {
      const { code, flowId } = await issue();

      await expect(verify(code)).resolves.not.toBeNull();
      await expect(verify(code, flowId)).resolves.toBeNull();
    });

    it('should refuse tries without a flow id past the limit, and still let the owner in with their flow id', async () => {
      const mine = await issue();

      for (let i = 0; i < 10; i++) {
        await expect(verify(wrong(mine.code))).resolves.toBeNull();
      }
      await expect(verify(mine.code)).rejects.toBeInstanceOf(HttpException);

      await expect(verify(mine.code, mine.flowId)).resolves.not.toBeNull();
    });

    it('should not count tries made with a flow id against the address', async () => {
      const mine = await issue();
      for (let i = 0; i < 3; i++) {
        const flow = await issue();
        for (let j = 0; j < 4; j++) await verify(wrong(flow.code), flow.flowId);
      }

      await expect(verify(mine.code)).resolves.not.toBeNull();
    });
  });

  it('should keep neither the flow id nor the address in a Redis key', async () => {
    const { flowId } = await issue();

    const keys = [...store.keys()].join('\n');
    expect(keys).not.toContain(flowId);
    expect(keys).not.toContain(owner.email);
  });
});
