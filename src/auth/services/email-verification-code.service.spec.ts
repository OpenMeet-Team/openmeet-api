import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { EmailVerificationCodeService } from './email-verification-code.service';
import { ElastiCacheService } from '../../elasticache/elasticache.service';

describe('EmailVerificationCodeService', () => {
  let service: EmailVerificationCodeService;
  let cacheStore: Map<string, any>;

  // Mock that simulates real Redis behavior
  const mockElastiCacheService = {
    set: jest.fn((key: string, value: any, ttl: number) => {
      cacheStore.set(key, { value, expiresAt: Date.now() + ttl * 1000 });
      return Promise.resolve();
    }),
    get: jest.fn((key: string) => {
      const item = cacheStore.get(key);
      if (!item) return Promise.resolve(null);
      if (Date.now() > item.expiresAt) {
        cacheStore.delete(key);
        return Promise.resolve(null);
      }
      return Promise.resolve(item.value);
    }),
    del: jest.fn((key: string) => {
      cacheStore.delete(key);
      return Promise.resolve();
    }),
    // Redis DEL's reply: 1 if this call removed the key, 0 if it was gone
    delCount: jest.fn((key: string) =>
      Promise.resolve(cacheStore.delete(key) ? 1 : 0),
    ),
    // Redis INCR, with the expiry set by the call that made the counter
    incrWithTtl: jest.fn((key: string, ttl: number) => {
      const item = cacheStore.get(key);
      const live = item && Date.now() <= item.expiresAt;
      const value = live ? item.value + 1 : 1;
      cacheStore.set(key, {
        value,
        expiresAt: live ? item.expiresAt : Date.now() + ttl * 1000,
      });
      return Promise.resolve(value);
    }),
  };

  const mockConfigService = {
    get: jest.fn((key: string) => {
      if (key === 'auth.emailVerification') {
        return {
          codeLength: 6,
          expirySeconds: 15 * 60, // 15 minutes
          maxCollisionRetries: 5,
        };
      }
      return null;
    }),
  };

  beforeEach(async () => {
    cacheStore = new Map();
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailVerificationCodeService,
        {
          provide: ElastiCacheService,
          useValue: mockElastiCacheService,
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    service = module.get<EmailVerificationCodeService>(
      EmailVerificationCodeService,
    );
  });

  // These tests send no flow id with the code, as clients from before flow
  // ids do. email-verification-code.flows.spec.ts covers flows.
  const generateCode = async (
    userId: number,
    tenantId: string,
    email: string,
  ) => (await service.issueCode(userId, tenantId, email)).code;

  describe('issueCode', () => {
    it('should generate a 6-digit numeric code', async () => {
      const code = await generateCode(1, 'tenant', 'test@example.com');

      expect(code).toMatch(/^\d{6}$/);
    });

    it('should generate a code that can be validated with matching email', async () => {
      const userId = 123;
      const tenantId = 'test-tenant';
      const email = 'user@example.com';

      const code = await generateCode(userId, tenantId, email);
      const result = await service.validateCode(code, email);

      expect(result).toMatchObject({ userId, tenantId, email });
    });

    it('should generate different codes each time', async () => {
      const codes = await Promise.all([
        generateCode(1, 'tenant', 'test@example.com'),
        generateCode(1, 'tenant', 'test@example.com'),
        generateCode(1, 'tenant', 'test@example.com'),
      ]);

      // At least 2 should be different (very high probability)
      const uniqueCodes = new Set(codes);
      expect(uniqueCodes.size).toBeGreaterThan(1);
    });

    it('should handle code collisions by regenerating', async () => {
      const code1 = await generateCode(1, 'tenant-1', 'user1@example.com');
      const code2 = await generateCode(2, 'tenant-2', 'user2@example.com');

      // Both should be valid with their respective emails
      const result1 = await service.validateCode(code1, 'user1@example.com');
      const result2 = await service.validateCode(code2, 'user2@example.com');

      expect(result1?.userId).toBe(1);
      expect(result2?.userId).toBe(2);
    });

    it('should leave the first code working when another code is sent for the same user', async () => {
      // A second request can come from anyone who knows the address, so it
      // must not cancel the code the owner already has. (A new code in the
      // same flow does replace it: see the flows spec.)
      const email = 'user@example.com';
      const code1 = await generateCode(1, 'tenant', email);
      const code2 = await generateCode(1, 'tenant', email);

      expect(await service.validateCode(code1, email)).not.toBeNull();
      expect(await service.validateCode(code2, email)).not.toBeNull();
    });
  });

  describe('validateCode', () => {
    it('should return user data for valid code with matching email', async () => {
      const userId = 456;
      const tenantId = 'tenant-xyz';
      const email = 'valid@example.com';

      const code = await generateCode(userId, tenantId, email);
      const result = await service.validateCode(code, email);

      expect(result).toEqual({
        userId,
        tenantId,
        email,
        createdAt: expect.any(Number),
      });
    });

    it('should reject code with wrong email (security check)', async () => {
      const code = await generateCode(1, 'tenant', 'correct@example.com');
      const result = await service.validateCode(code, 'wrong@example.com');

      expect(result).toBeNull();
    });

    it('should be case-insensitive for email matching', async () => {
      const code = await generateCode(1, 'tenant', 'User@Example.COM');
      const result = await service.validateCode(code, 'user@example.com');

      expect(result).not.toBeNull();
    });

    it('should only allow code to be used once', async () => {
      const email = 'user@example.com';
      const code = await generateCode(789, 'tenant', email);

      const firstUse = await service.validateCode(code, email);
      const secondUse = await service.validateCode(code, email);

      expect(firstUse).not.toBeNull();
      expect(secondUse).toBeNull();
    });

    it('should accept a code only once when two requests use it at the same time', async () => {
      const email = 'user@example.com';
      const code = await generateCode(789, 'tenant', email);

      const results = await Promise.all([
        service.validateCode(code, email),
        service.validateCode(code, email),
      ]);

      expect(results.filter((result) => result !== null)).toHaveLength(1);
    });

    it('should leave a code usable after a try with the wrong email', async () => {
      const code = await generateCode(1, 'tenant', 'correct@example.com');

      const wrongEmail = await service.validateCode(code, 'wrong@example.com');
      const rightEmail = await service.validateCode(
        code,
        'correct@example.com',
      );

      expect(wrongEmail).toBeNull();
      expect(rightEmail).not.toBeNull();
      expect(rightEmail?.userId).toBe(1);
    });

    it('should refuse a code it could not delete', async () => {
      const email = 'user@example.com';
      const code = await generateCode(789, 'tenant', email);
      mockElastiCacheService.delCount.mockResolvedValueOnce(0);

      const result = await service.validateCode(code, email);

      expect(result).toBeNull();
    });

    it('should not log a code it refuses for its format', async () => {
      const debug = jest
        .spyOn((service as any).logger, 'debug')
        .mockImplementation(() => undefined);

      // A real code pasted with a space around it fails the format check
      const result = await service.validateCode(' 123456', 'any@example.com');

      expect(result).toBeNull();
      const logged = debug.mock.calls
        .map((call) => call.map(String).join(' '))
        .join('\n');
      expect(logged).not.toContain('123456');
    });

    it('should return null for non-existent code', async () => {
      const result = await service.validateCode('999999', 'any@example.com');

      expect(result).toBeNull();
    });

    it('should reject invalid code formats', async () => {
      const invalidCodes = [
        '12345', // Too short
        '1234567', // Too long
        'abcdef', // Not numeric
        '12-34-56', // Invalid chars
        '', // Empty
        '00000a', // Contains letter
      ];

      for (const code of invalidCodes) {
        const result = await service.validateCode(code, 'test@example.com');
        expect(result).toBeNull();
      }
    });

    it('should use 15-minute expiration', async () => {
      await generateCode(1, 'tenant', 'test@example.com');

      // Check TTL was set to 15 minutes (15 * 60 seconds)
      const expectedTTL = 15 * 60;
      const setCalls = mockElastiCacheService.set.mock.calls;
      const emailCodeCall = setCalls.find((call) =>
        call[0].startsWith('email_verification:'),
      );

      expect(emailCodeCall).toBeDefined();
      expect(emailCodeCall[2]).toBe(expectedTTL);
    });
  });

  describe('security', () => {
    it('should prevent guessing attacks - code useless without email', async () => {
      // Generate code for user A
      const codeA = await generateCode(1, 'tenant', 'usera@example.com');

      // User B tries to use the code with their email
      const resultB = await service.validateCode(codeA, 'userb@example.com');

      expect(resultB).toBeNull();
    });

    it('should have reasonable entropy despite 6 digits', async () => {
      // 6 digits = 1,000,000 possibilities
      // Generate 100 codes and verify they are mostly unique
      const codes = await Promise.all(
        Array.from({ length: 100 }, (_, i) =>
          generateCode(1, 'tenant', `user${i}@example.com`),
        ),
      );

      // All should be valid 6-digit codes
      codes.forEach((code) => {
        expect(code).toMatch(/^\d{6}$/);
      });

      // Most should be unique (allow some collisions, they get regenerated)
      const uniqueCount = new Set(codes).size;
      expect(uniqueCount).toBeGreaterThan(90);
    });
  });
});
