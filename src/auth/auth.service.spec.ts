import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from './auth.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { UserService } from '../user/user.service';
import { SessionService } from '../session/session.service';
import {
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { GroupService } from '../group/group.service';
import { MailService } from '../mail/mail.service';
import { RoleService } from '../role/role.service';
import { EventQueryService } from '../event/services/event-query.service';
import { mockEventAttendeeService, mockEventQueryService } from '../test/mocks';
import { EventAttendeeService } from '../event-attendee/event-attendee.service';
import { TenantConnectionService } from '../tenant/tenant.service';
import { REQUEST } from '@nestjs/core';
import { GroupMemberService } from '../group-member/group-member.service';
import { ShadowAccountService } from '../shadow-account/shadow-account.service';
import { AuthProvidersEnum } from './auth-providers.enum';
import { TempAuthCodeService } from './services/temp-auth-code.service';
import { EmailVerificationCodeService } from './services/email-verification-code.service';
import { EventRoleService } from '../event-role/event-role.service';
import { PdsAccountService } from '../pds/pds-account.service';
import { PdsCredentialService } from '../pds/pds-credential.service';
import { UserAtprotoIdentityService } from '../user-atproto-identity/user-atproto-identity.service';
import { BlueskyIdentityService } from '../bluesky/bluesky-identity.service';
import { BlueskyService } from '../bluesky/bluesky.service';
import { PdsApiError } from '../pds/pds.errors';
import { ElastiCacheService } from '../elasticache/elasticache.service';
import { StatusEnum } from '../status/status.enum';
import { JwtPayloadType } from './strategies/types/jwt-payload.type';
import { AuthUpdateDto } from './dto/auth-update.dto';

// Mock bcryptjs for password validation tests
jest.mock('bcryptjs', () => ({
  compare: jest.fn(),
  hash: jest.fn(),
}));
import * as bcrypt from 'bcryptjs';

describe('AuthService', () => {
  let authService: AuthService;

  const mockSessionService = {
    findById: jest.fn(),
    findBySecureId: jest.fn(),
    create: jest.fn().mockResolvedValue({ id: 1, secureId: 'test-secure-id' }),
    update: jest.fn(),
    deleteBySecureId: jest.fn(),
    deleteByUserIdWithExcludeSecureId: jest.fn(),
    getTenantSpecificRepository: jest.fn().mockResolvedValue(undefined),
  };

  const mockUserService = {
    applyConfirmedEmail: jest.fn(),
    findById: jest.fn(),
    findByEmail: jest.fn(),
    findOrCreateUser: jest.fn(),
    update: jest.fn(),
    resolveBlueskyHandle: jest.fn(),
  };

  const mockJwtService = {
    verifyAsync: jest.fn(),
    signAsync: jest.fn(),
    decode: jest
      .fn()
      .mockReturnValue({ exp: Math.floor(Date.now() / 1000) + 3600 }),
  };

  const mockConfigService = {
    getOrThrow: jest.fn(),
    get: jest.fn(),
  };

  const mockGroupService = {
    findById: jest.fn(),
  };

  const mockMailService = {
    sendEmail: jest.fn(),
  };

  const mockRoleService = {
    findById: jest.fn(),
    findByName: jest.fn(),
  };

  const mockTenantConnectionService = {
    getTenantConnection: jest.fn(),
  };

  const mockRequest = {
    tenantId: 'test-tenant',
  };

  const mockGroupMemberService = {
    findGroupMemberByUserSlugAndGroupSlug: jest.fn(),
    getTenantSpecificRepository: jest.fn().mockResolvedValue(undefined),
  };

  const mockShadowAccountService = {
    claimShadowAccount: jest.fn(),
  };

  const mockTempAuthCodeService = {
    generateEmailVerificationCode: jest.fn(),
    validateEmailVerificationCode: jest.fn(),
  };

  const mockEmailVerificationCodeService = {
    generateCode: jest.fn(),
    validateCode: jest.fn(),
  };

  const mockEventRoleService = {
    findByName: jest.fn(),
  };

  const mockPdsAccountService = {
    createAccount: jest.fn(),
    isHandleAvailable: jest.fn(),
  };

  const mockPdsCredentialService = {
    encrypt: jest.fn(),
    decrypt: jest.fn(),
  };

  const mockUserAtprotoIdentityService = {
    findByUserUlid: jest.fn(),
    findByDid: jest.fn(),
    create: jest.fn(),
  };

  const mockBlueskyIdentityService = {
    resolveProfile: jest.fn(),
    resolveHandleToDid: jest.fn(),
    extractHandleFromDid: jest.fn(),
  };

  const mockBlueskyService = {
    tryResumeSession: jest.fn(),
  };

  const mockElastiCacheService = {
    set: jest.fn(),
    get: jest.fn(),
    del: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: SessionService, useValue: mockSessionService },
        { provide: UserService, useValue: mockUserService },
        { provide: JwtService, useValue: mockJwtService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: GroupService, useValue: mockGroupService },
        { provide: GroupMemberService, useValue: mockGroupMemberService },
        { provide: MailService, useValue: mockMailService },
        { provide: RoleService, useValue: mockRoleService },
        { provide: EventQueryService, useValue: mockEventQueryService },
        { provide: EventAttendeeService, useValue: mockEventAttendeeService },
        { provide: EventRoleService, useValue: mockEventRoleService },
        {
          provide: TenantConnectionService,
          useValue: mockTenantConnectionService,
        },
        { provide: ShadowAccountService, useValue: mockShadowAccountService },
        { provide: TempAuthCodeService, useValue: mockTempAuthCodeService },
        {
          provide: EmailVerificationCodeService,
          useValue: mockEmailVerificationCodeService,
        },
        { provide: PdsAccountService, useValue: mockPdsAccountService },
        { provide: PdsCredentialService, useValue: mockPdsCredentialService },
        {
          provide: UserAtprotoIdentityService,
          useValue: mockUserAtprotoIdentityService,
        },
        {
          provide: BlueskyIdentityService,
          useValue: mockBlueskyIdentityService,
        },
        {
          provide: BlueskyService,
          useValue: mockBlueskyService,
        },
        { provide: ElastiCacheService, useValue: mockElastiCacheService },
        { provide: REQUEST, useValue: mockRequest },
      ],
    }).compile();

    authService = module.get<AuthService>(AuthService);
  });

  describe('confirmNewEmail', () => {
    it('should apply only the signed change to the specified member', async () => {
      mockJwtService.verifyAsync.mockResolvedValueOnce({
        confirmEmailUserId: 7,
        newEmail: 'new@example.org',
        tenantId: 'test-tenant',
      });
      await authService.confirmNewEmail('signed', 'test-tenant');
      expect(mockUserService.applyConfirmedEmail).toHaveBeenCalledWith(
        7,
        'new@example.org',
      );
    });

    it('should reject registration tokens without a new address', async () => {
      mockJwtService.verifyAsync.mockResolvedValueOnce({
        confirmEmailUserId: 7,
        tenantId: 'test-tenant',
      });
      await expect(
        authService.confirmNewEmail('registration', 'test-tenant'),
      ).rejects.toMatchObject({ status: 422 });
      expect(mockUserService.applyConfirmedEmail).not.toHaveBeenCalled();
    });
  });

  // Real signing and verifying, so the links are the ones the service makes.
  describe('emailed links and tenants', () => {
    const TENANT = 'test-tenant';
    const OTHER_TENANT = 'another-tenant';
    const realJwt = new JwtService({});
    const invalidHash = {
      status: 422,
      response: { errors: { hash: 'invalidHash' } },
    };
    const user = () => ({
      id: 7,
      email: 'old@example.org',
      status: { id: StatusEnum.active },
    });
    const forgotPassword = jest.fn();
    const confirmNewEmail = jest.fn();
    const deleteByUserId = jest.fn();

    beforeEach(() => {
      Object.assign(mockMailService, { forgotPassword, confirmNewEmail });
      Object.assign(mockSessionService, { deleteByUserId });
      mockJwtService.signAsync.mockImplementation((payload, options) =>
        realJwt.signAsync(payload, options),
      );
      mockJwtService.verifyAsync.mockImplementation((hash, options) =>
        realJwt.verifyAsync(hash, options),
      );
      mockConfigService.getOrThrow.mockImplementation((key: string) =>
        key.endsWith('Expires') ? '30m' : `secret-for-${key}`,
      );
    });

    afterEach(() => {
      mockJwtService.signAsync.mockReset();
      mockJwtService.verifyAsync.mockReset();
      mockConfigService.getOrThrow.mockReset();
      mockUserService.findById.mockReset();
      mockUserService.findByEmail.mockReset();
    });

    // A link signed with the right secret, as older versions made it or not.
    const signLink = (payload: object, key: string) =>
      realJwt.sign(payload, { secret: `secret-for-${key}`, expiresIn: '30m' });

    it('should reset a password only in the tenant that sent the link', async () => {
      mockUserService.findByEmail.mockResolvedValue(user());
      mockUserService.findById.mockResolvedValue(user());
      await authService.forgotPassword('old@example.org', TENANT);
      const { hash } = forgotPassword.mock.calls[0][0].data;

      await expect(
        authService.resetPassword(hash, 'new-password', OTHER_TENANT),
      ).rejects.toMatchObject(invalidHash);
      expect(mockUserService.update).not.toHaveBeenCalled();
      expect(deleteByUserId).not.toHaveBeenCalled();

      await authService.resetPassword(hash, 'new-password', TENANT);
      expect(mockUserService.update).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ password: 'new-password' }),
      );
    });

    it('should change an email address only in the tenant that sent the link', async () => {
      mockUserService.findById.mockResolvedValue(user());
      mockUserService.findByEmail.mockResolvedValue(null);
      await authService.update(
        { id: 7, tenantId: TENANT } as JwtPayloadType,
        { email: 'new@example.org' } as AuthUpdateDto,
      );
      const { hash } = confirmNewEmail.mock.calls[0][0].data;

      await expect(
        authService.confirmNewEmail(hash, OTHER_TENANT),
      ).rejects.toMatchObject(invalidHash);
      expect(mockUserService.applyConfirmedEmail).not.toHaveBeenCalled();

      await authService.confirmNewEmail(hash, TENANT);
      expect(mockUserService.applyConfirmedEmail).toHaveBeenCalledWith(
        7,
        'new@example.org',
      );
    });

    it('should activate an account only in the tenant the link names', async () => {
      mockUserService.findById.mockResolvedValue({
        ...user(),
        status: { id: StatusEnum.inactive },
      });
      const hash = signLink(
        { confirmEmailUserId: 7, tenantId: TENANT },
        'auth.confirmEmailSecret',
      );

      await expect(
        authService.confirmEmail(hash, OTHER_TENANT),
      ).rejects.toMatchObject(invalidHash);
      expect(mockUserService.update).not.toHaveBeenCalled();

      await authService.confirmEmail(hash, TENANT);
      expect(mockUserService.update).toHaveBeenCalledTimes(1);
    });

    it('should refuse a link that names no tenant', async () => {
      const reset = signLink({ forgotUserId: 7 }, 'auth.forgotSecret');
      const confirm = signLink(
        { confirmEmailUserId: 7, newEmail: 'new@example.org' },
        'auth.confirmEmailSecret',
      );

      await expect(
        authService.resetPassword(reset, 'new-password', TENANT),
      ).rejects.toMatchObject(invalidHash);
      await expect(
        authService.confirmNewEmail(confirm, TENANT),
      ).rejects.toMatchObject(invalidHash);
      await expect(
        authService.confirmEmail(confirm, TENANT),
      ).rejects.toMatchObject(invalidHash);
      expect(mockUserService.update).not.toHaveBeenCalled();
      expect(mockUserService.applyConfirmedEmail).not.toHaveBeenCalled();
    });
  });

  describe('refreshToken', () => {
    it('should refresh token successfully', async () => {
      const mockSession = {
        id: 1,
        secureId: 'test-secure-id-uuid',
        hash: 'oldHash',
        user: { id: 1, slug: 'test-user' },
      };
      const mockUser = {
        id: 1,
        role: { id: 1 },
        slug: 'test-user',
      };

      mockSessionService.findBySecureId.mockResolvedValue(mockSession);
      mockUserService.findById.mockResolvedValue(mockUser);
      mockJwtService.signAsync.mockResolvedValue('newToken');
      mockConfigService.getOrThrow.mockReturnValue('1h');
      mockGroupService.findById.mockResolvedValue({ id: 1, name: 'Admin' });
      const result = await authService.refreshToken(
        {
          sessionId: 'test-secure-id-uuid',
          hash: 'oldHash',
        },
        'test-tenant-id',
      );

      expect(result).toHaveProperty('token');
      expect(result).toHaveProperty('refreshToken');
      expect(result).toHaveProperty('tokenExpires');
      expect(mockSessionService.update).toHaveBeenCalled();
    });

    it('should throw UnauthorizedException if session not found', async () => {
      mockSessionService.findBySecureId.mockResolvedValue(null);

      await expect(
        authService.refreshToken(
          { sessionId: 'test-secure-id-uuid', hash: 'oldHash' },
          'test-tenant-id',
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException if hash does not match', async () => {
      const mockSession = {
        id: 1,
        secureId: 'test-secure-id-uuid',
        hash: 'correctHash',
        user: { id: 1 },
      };
      mockSessionService.findBySecureId.mockResolvedValue(mockSession);

      await expect(
        authService.refreshToken(
          { sessionId: 'test-secure-id-uuid', hash: 'wrongHash' },
          'test-tenant-id',
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException if user role is not found', async () => {
      const mockSession = {
        id: 1,
        secureId: 'test-secure-id-uuid',
        hash: 'oldHash',
        user: { id: 1 },
      };
      const mockUser = {
        id: 1,
        role: null,
      };

      mockSessionService.findBySecureId.mockResolvedValue(mockSession);
      mockUserService.findById.mockResolvedValue(mockUser);

      await expect(
        authService.refreshToken(
          { sessionId: 'test-secure-id-uuid', hash: 'oldHash' },
          'test-tenant-id',
        ),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('validateSocialLogin - Auto-Claim Shadow Account', () => {
    const mockRealUser = {
      id: 22,
      email: 'tom@openmeet.net',
      firstName: 'Tom',
      lastName: 'from OpenMeet',
      socialId: 'did:plc:tldaoujl376zu5wezaznxfev',
      provider: AuthProvidersEnum.bluesky,
      isShadowAccount: false,
      role: { id: 2, name: 'admin' },
      slug: 'tom-from-openmeet',
    };

    const mockSocialData = {
      id: 'did:plc:tldaoujl376zu5wezaznxfev',
      email: 'tom@openmeet.net',
      firstName: 'Tom',
      lastName: 'from OpenMeet',
    };

    beforeEach(() => {
      // Setup common mocks
      mockUserService.findById = jest.fn().mockResolvedValue(mockRealUser);
      mockUserService.findOrCreateUser = jest
        .fn()
        .mockResolvedValue(mockRealUser);
      mockJwtService.signAsync = jest.fn().mockResolvedValue('mock-jwt-token');
      mockConfigService.getOrThrow = jest.fn().mockReturnValue('15m');
    });

    describe('Bluesky Provider - Happy Path', () => {
      it('should claim shadow account when real user logs in and shadow exists', async () => {
        // Arrange
        mockShadowAccountService.claimShadowAccount.mockResolvedValue(
          mockRealUser,
        );

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          mockSocialData,
          'test-tenant',
        );

        // Assert
        expect(
          mockShadowAccountService.claimShadowAccount,
        ).toHaveBeenCalledWith(
          mockRealUser.id,
          mockSocialData.id,
          AuthProvidersEnum.bluesky,
          'test-tenant',
        );
        expect(result).toHaveProperty('token');
        expect(result).toHaveProperty('user');
      });

      it('should not claim when no shadow account exists (returns null)', async () => {
        // Arrange
        mockShadowAccountService.claimShadowAccount.mockResolvedValue(null);

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          mockSocialData,
          'test-tenant',
        );

        // Assert
        expect(
          mockShadowAccountService.claimShadowAccount,
        ).toHaveBeenCalledWith(
          mockRealUser.id,
          mockSocialData.id,
          AuthProvidersEnum.bluesky,
          'test-tenant',
        );
        expect(result).toHaveProperty('token');
        expect(result).toHaveProperty('user');
      });

      it('should continue login successfully even if claim fails', async () => {
        // Arrange
        mockShadowAccountService.claimShadowAccount.mockRejectedValue(
          new Error('Database connection failed'),
        );

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          mockSocialData,
          'test-tenant',
        );

        // Assert - Login should still succeed
        expect(mockShadowAccountService.claimShadowAccount).toHaveBeenCalled();
        expect(result).toHaveProperty('token');
        expect(result).toHaveProperty('user');
      });
    });

    describe('Bluesky Provider - Edge Cases', () => {
      it('should convert shadow account to real account when they log in', async () => {
        // Arrange - User being logged in is a shadow account without a role
        const shadowLoginUser = {
          ...mockRealUser,
          isShadowAccount: true,
          role: null,
        };
        const convertedUser = {
          ...shadowLoginUser,
          isShadowAccount: false,
          role: { id: 1, name: 'user' },
        };
        const mockUserRole = { id: 1, name: 'user' };

        mockUserService.findOrCreateUser = jest
          .fn()
          .mockResolvedValue(shadowLoginUser);
        mockUserService.update = jest.fn().mockResolvedValue(convertedUser);
        mockRoleService.findByName = jest.fn().mockResolvedValue(mockUserRole);

        // Act
        await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          mockSocialData,
          'test-tenant',
        );

        // Assert - Should convert shadow account to real account
        expect(mockRoleService.findByName).toHaveBeenCalledWith(
          'user',
          'test-tenant',
        );
        expect(mockUserService.update).toHaveBeenCalledWith(
          shadowLoginUser.id,
          {
            isShadowAccount: false,
            role: mockUserRole,
          },
          'test-tenant',
        );
        // Should not attempt to claim since this IS the shadow account logging in
        expect(
          mockShadowAccountService.claimShadowAccount,
        ).not.toHaveBeenCalled();
      });

      it('should convert shadow account with existing role to real account', async () => {
        // Arrange - Shadow account that already has a role (edge case)
        const shadowLoginUser = {
          ...mockRealUser,
          isShadowAccount: true,
          role: { id: 1, name: 'user' },
        };
        const convertedUser = {
          ...shadowLoginUser,
          isShadowAccount: false,
        };

        mockUserService.findOrCreateUser = jest
          .fn()
          .mockResolvedValue(shadowLoginUser);
        mockUserService.update = jest.fn().mockResolvedValue(convertedUser);

        // Act
        await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          mockSocialData,
          'test-tenant',
        );

        // Assert - Should only update isShadowAccount, not role
        expect(mockUserService.update).toHaveBeenCalledWith(
          shadowLoginUser.id,
          {
            isShadowAccount: false,
          },
          'test-tenant',
        );
        expect(mockRoleService.findByName).not.toHaveBeenCalled();
      });

      it('should not attempt claim when socialData.id is missing', async () => {
        // Arrange
        const socialDataWithoutId = {
          email: 'tom@openmeet.net',
          firstName: 'Tom',
          lastName: 'from OpenMeet',
        };

        // Act
        await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          socialDataWithoutId,
          'test-tenant',
        );

        // Assert - Should not attempt to claim
        expect(
          mockShadowAccountService.claimShadowAccount,
        ).not.toHaveBeenCalled();
      });

      it('should not attempt claim when socialData.id is null', async () => {
        // Arrange
        const socialDataWithNullId = {
          ...mockSocialData,
          id: null,
        };

        // Act
        await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          socialDataWithNullId,
          'test-tenant',
        );

        // Assert - Should not attempt to claim
        expect(
          mockShadowAccountService.claimShadowAccount,
        ).not.toHaveBeenCalled();
      });

      it('should not attempt claim when socialData.id is empty string', async () => {
        // Arrange
        const socialDataWithEmptyId = {
          ...mockSocialData,
          id: '',
        };

        // Act
        await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          socialDataWithEmptyId,
          'test-tenant',
        );

        // Assert - Should not attempt to claim
        expect(
          mockShadowAccountService.claimShadowAccount,
        ).not.toHaveBeenCalled();
      });
    });

    describe('Non-Bluesky Providers', () => {
      it('should not attempt claim for Google provider', async () => {
        // Act
        await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockSocialData,
          'test-tenant',
        );

        // Assert
        expect(
          mockShadowAccountService.claimShadowAccount,
        ).not.toHaveBeenCalled();
      });

      it('should not attempt claim for GitHub provider', async () => {
        // Act
        await authService.validateSocialLogin(
          AuthProvidersEnum.github,
          mockSocialData,
          'test-tenant',
        );

        // Assert
        expect(
          mockShadowAccountService.claimShadowAccount,
        ).not.toHaveBeenCalled();
      });

      it('should not attempt claim for Matrix provider', async () => {
        // Act
        await authService.validateSocialLogin(
          'matrix' as AuthProvidersEnum,
          mockSocialData,
          'test-tenant',
        );

        // Assert
        expect(
          mockShadowAccountService.claimShadowAccount,
        ).not.toHaveBeenCalled();
      });
    });

    describe('Error Handling', () => {
      it('should log warning when claim fails with unique constraint error', async () => {
        // Arrange
        const uniqueConstraintError = new Error(
          'duplicate key value violates unique constraint',
        );
        mockShadowAccountService.claimShadowAccount.mockRejectedValue(
          uniqueConstraintError,
        );

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          mockSocialData,
          'test-tenant',
        );

        // Assert - Should log error but not throw
        expect(result).toHaveProperty('token');
      });

      it('should log warning when claim fails with transaction error', async () => {
        // Arrange
        const transactionError = new Error('Transaction rollback');
        mockShadowAccountService.claimShadowAccount.mockRejectedValue(
          transactionError,
        );

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          mockSocialData,
          'test-tenant',
        );

        // Assert - Should log error but not throw
        expect(result).toHaveProperty('token');
      });
    });
  });

  describe('me - Bluesky Handle Resolution', () => {
    it('should resolve Bluesky handle for authenticated user', async () => {
      // Arrange
      const mockUser = {
        id: 1,
        slug: 'test-user',
        role: { id: 1 },
        preferences: {
          bluesky: {
            did: 'did:plc:test123',
            handle: 'old-handle.bsky.social',
            connected: true,
          },
        },
      };
      const jwtPayload = {
        id: 1,
        sessionId: 'test-session',
        role: { id: 1 },
        slug: 'test-user',
        tenantId: 'test-tenant',
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      };

      mockUserService.findById.mockResolvedValue(mockUser);
      mockUserService.resolveBlueskyHandle.mockResolvedValue(
        'new-handle.bsky.social',
      );

      // Act
      await authService.me(jwtPayload);

      // Assert
      expect(mockUserService.resolveBlueskyHandle).toHaveBeenCalledWith(
        mockUser,
      );
    });

    it('should return user with resolved Bluesky handle', async () => {
      // Arrange
      const mockUser = {
        id: 1,
        slug: 'test-user',
        role: { id: 1 },
        preferences: {
          bluesky: {
            did: 'did:plc:test123',
            handle: 'old-handle.bsky.social',
            connected: true,
          },
        },
      };
      const jwtPayload = {
        id: 1,
        sessionId: 'test-session',
        role: { id: 1 },
        slug: 'test-user',
        tenantId: 'test-tenant',
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      };

      mockUserService.findById.mockResolvedValue(mockUser);
      // resolveBlueskyHandle modifies user.preferences.bluesky.handle in-place
      mockUserService.resolveBlueskyHandle.mockImplementation((user) => {
        user.preferences.bluesky.handle = 'resolved-handle.bsky.social';
        return Promise.resolve('resolved-handle.bsky.social');
      });

      // Act
      const result = await authService.me(jwtPayload);

      // Assert
      expect(result?.preferences?.bluesky?.handle).toBe(
        'resolved-handle.bsky.social',
      );
    });

    it('should handle non-Bluesky users gracefully', async () => {
      // Arrange
      const mockUser = {
        id: 1,
        slug: 'test-user',
        role: { id: 1 },
        preferences: null,
      };
      const jwtPayload = {
        id: 1,
        sessionId: 'test-session',
        role: { id: 1 },
        slug: 'test-user',
        tenantId: 'test-tenant',
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      };

      mockUserService.findById.mockResolvedValue(mockUser);
      mockUserService.resolveBlueskyHandle.mockResolvedValue(undefined);
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);

      // Act
      const result = await authService.me(jwtPayload);

      // Assert
      expect(mockUserService.resolveBlueskyHandle).toHaveBeenCalledWith(
        mockUser,
      );
      // Result now includes atprotoIdentity field
      expect(result).toEqual({
        ...mockUser,
        atprotoIdentity: null,
      });
    });

    it('should return null when user not found', async () => {
      // Arrange
      const jwtPayload = {
        id: 999,
        sessionId: 'test-session',
        role: { id: 1 },
        slug: 'test-user',
        tenantId: 'test-tenant',
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      };
      mockUserService.findById.mockResolvedValue(null);

      // Act
      const result = await authService.me(jwtPayload);

      // Assert
      expect(result).toBeNull();
      // Should not call resolveBlueskyHandle when user is null
      expect(mockUserService.resolveBlueskyHandle).not.toHaveBeenCalled();
    });
  });

  describe('me - AT Protocol Identity', () => {
    const mockUser = {
      id: 1,
      ulid: '01234567890123456789012345',
      slug: 'test-user',
      role: { id: 1 },
    };
    const jwtPayload = {
      id: 1,
      sessionId: 'test-session',
      role: { id: 1 },
      slug: 'test-user',
      tenantId: 'test-tenant',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    };

    it('should include atprotoIdentity when user has one', async () => {
      // Arrange
      const mockAtprotoIdentity = {
        id: 1,
        userUlid: '01234567890123456789012345',
        did: 'did:plc:abc123',
        handle: 'test-user.opnmt.me',
        pdsUrl: 'https://pds.openmeet.net',
        isCustodial: true,
        createdAt: new Date('2025-01-01T00:00:00Z'),
        updatedAt: new Date('2025-01-01T00:00:00Z'),
      };

      mockUserService.findById.mockResolvedValue(mockUser);
      mockUserService.resolveBlueskyHandle.mockResolvedValue(undefined);
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(
        mockAtprotoIdentity,
      );
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'pds.url') return 'https://pds.openmeet.net';
        if (key === 'pds.serviceHandleDomains') return '.opnmt.me';
        return null;
      });

      // Act
      const result = await authService.me(jwtPayload);

      // Assert
      expect(
        mockUserAtprotoIdentityService.findByUserUlid,
      ).toHaveBeenCalledWith('test-tenant', mockUser.ulid);
      expect(result).toHaveProperty('atprotoIdentity');
      expect(result?.atprotoIdentity).toEqual({
        did: 'did:plc:abc123',
        handle: 'test-user.opnmt.me',
        pdsUrl: 'https://pds.openmeet.net',
        isCustodial: true,
        isOurPds: true,
        hasActiveSession: false,
        scopeMismatch: false,
        missingScopes: [],
        validHandleDomains: ['.opnmt.me'],
        createdAt: new Date('2025-01-01T00:00:00Z'),
        updatedAt: new Date('2025-01-01T00:00:00Z'),
      });
    });

    it.each([
      ['not marked', true, null],
      ['marked signed out', false, '2026-12-14T00:00:00.000Z'],
    ])(
      'should report a held account that is %s with hasActiveSession %s',
      async (_label, expected, mark) => {
        mockUserService.findById.mockResolvedValue(mockUser);
        mockUserService.resolveBlueskyHandle.mockResolvedValue(undefined);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue({
          id: 1,
          did: 'did:plc:abc123',
          pdsCredentials: 'encrypted',
          isCustodial: true,
        });
        mockElastiCacheService.get.mockImplementation((key: string) =>
          Promise.resolve(
            key === 'pds:signed-out:test-tenant:did:plc:abc123' ? mark : null,
          ),
        );

        const result = await authService.me(jwtPayload);

        expect(result?.atprotoIdentity?.hasActiveSession).toBe(expected);
        mockElastiCacheService.get.mockReset();
      },
    );

    it('should set atprotoIdentity to null when user has none', async () => {
      // Arrange
      mockUserService.findById.mockResolvedValue(mockUser);
      mockUserService.resolveBlueskyHandle.mockResolvedValue(undefined);
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);

      // Act
      const result = await authService.me(jwtPayload);

      // Assert
      expect(result).toHaveProperty('atprotoIdentity');
      expect(result?.atprotoIdentity).toBeNull();
    });

    it('should NEVER include pdsCredentials in atprotoIdentity', async () => {
      // Arrange
      const mockAtprotoIdentity = {
        id: 1,
        userUlid: '01234567890123456789012345',
        did: 'did:plc:abc123',
        handle: 'test-user.opnmt.me',
        pdsUrl: 'https://pds.openmeet.net',
        pdsCredentials: 'super-secret-encrypted-credentials',
        isCustodial: true,
        createdAt: new Date('2025-01-01T00:00:00Z'),
        updatedAt: new Date('2025-01-01T00:00:00Z'),
      };

      mockUserService.findById.mockResolvedValue(mockUser);
      mockUserService.resolveBlueskyHandle.mockResolvedValue(undefined);
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(
        mockAtprotoIdentity,
      );
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'pds.url') return 'https://pds.openmeet.net';
        if (key === 'pds.serviceHandleDomains') return '.opnmt.me';
        return null;
      });

      // Act
      const result = await authService.me(jwtPayload);

      // Assert
      expect(result?.atprotoIdentity).not.toHaveProperty('pdsCredentials');
      expect(JSON.stringify(result)).not.toContain('super-secret');
    });
  });

  describe('me - Scope Mismatch Detection', () => {
    const mockUser = {
      id: 1,
      ulid: '01234567890123456789012345',
      slug: 'test-user',
      role: { id: 1 },
    };
    const jwtPayload = {
      id: 1,
      sessionId: 'test-session',
      role: { id: 1 },
      slug: 'test-user',
      tenantId: 'test-tenant',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    };

    const baseIdentity = {
      id: 1,
      userUlid: '01234567890123456789012345',
      did: 'did:plc:abc123',
      handle: 'external-user.bsky.social',
      pdsUrl: 'https://bsky.social',
      isCustodial: false,
      createdAt: new Date('2025-01-01T00:00:00Z'),
      updatedAt: new Date('2025-01-01T00:00:00Z'),
    };

    beforeEach(() => {
      mockUserService.findById.mockResolvedValue(mockUser);
      mockUserService.resolveBlueskyHandle.mockResolvedValue(undefined);
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'pds.url') return 'https://pds.openmeet.net';
        if (key === 'pds.serviceHandleDomains') return '.opnmt.me';
        if (key === 'ATPROTO_OAUTH_SCOPES')
          return 'atproto repo:community.lexicon.calendar.fake';
        return null;
      });
    });

    it('should detect scope mismatch when granted scopes are narrower than configured', async () => {
      // Arrange: non-custodial user with session that has limited scope
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(
        baseIdentity,
      );
      const mockAgent = {
        sessionManager: {
          getTokenInfo: jest.fn().mockResolvedValue({ scope: 'atproto' }),
        },
      };
      mockBlueskyService.tryResumeSession.mockResolvedValue(mockAgent);

      // Act
      const result = await authService.me(jwtPayload);

      // Assert
      expect(result?.atprotoIdentity?.scopeMismatch).toBe(true);
      expect(result?.atprotoIdentity?.missingScopes).toEqual([
        'repo:community.lexicon.calendar.fake',
      ]);
    });

    it('should report no scope mismatch when all scopes are granted', async () => {
      // Arrange: non-custodial user with session that has all scopes
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(
        baseIdentity,
      );
      const mockAgent = {
        sessionManager: {
          getTokenInfo: jest.fn().mockResolvedValue({
            scope: 'atproto repo:community.lexicon.calendar.fake',
          }),
        },
      };
      mockBlueskyService.tryResumeSession.mockResolvedValue(mockAgent);

      // Act
      const result = await authService.me(jwtPayload);

      // Assert
      expect(result?.atprotoIdentity?.scopeMismatch).toBe(false);
      expect(result?.atprotoIdentity?.missingScopes).toEqual([]);
    });

    it('should report no scope mismatch for custodial users', async () => {
      // Arrange: custodial user (no tryResumeSession call)
      const custodialIdentity = {
        ...baseIdentity,
        isCustodial: true,
        pdsUrl: 'https://pds.openmeet.net',
        pdsCredentials: 'encrypted-creds',
      };
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(
        custodialIdentity,
      );

      // Act
      const result = await authService.me(jwtPayload);

      // Assert
      expect(result?.atprotoIdentity?.scopeMismatch).toBe(false);
      expect(result?.atprotoIdentity?.missingScopes).toEqual([]);
      expect(mockBlueskyService.tryResumeSession).not.toHaveBeenCalled();
    });

    it('should gracefully fallback when getTokenInfo throws', async () => {
      // Arrange: non-custodial user where getTokenInfo fails
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(
        baseIdentity,
      );
      const mockAgent = {
        sessionManager: {
          getTokenInfo: jest.fn().mockRejectedValue(new Error('token expired')),
        },
      };
      mockBlueskyService.tryResumeSession.mockResolvedValue(mockAgent);

      // Act
      const result = await authService.me(jwtPayload);

      // Assert
      expect(result?.atprotoIdentity?.scopeMismatch).toBe(false);
      expect(result?.atprotoIdentity?.missingScopes).toEqual([]);
    });

    describe('identity:handle is only required for our PDS', () => {
      // identity:handle authorizes a handle rename. updateHandle rejects any
      // identity that is not on our PDS, so an external identity is never
      // required to hold it and must not be asked to reconnect for it.
      const ourPdsIdentity = {
        ...baseIdentity,
        did: 'did:plc:ourpds456',
        handle: 'test-user.opnmt.me',
        pdsUrl: 'https://pds.openmeet.net',
      };

      const sessionGranting = (scope: string) => ({
        sessionManager: {
          getTokenInfo: jest.fn().mockResolvedValue({ scope }),
        },
      });

      beforeEach(() => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'pds.url') return 'https://pds.openmeet.net';
          if (key === 'pds.serviceHandleDomains') return '.opnmt.me';
          if (key === 'ATPROTO_OAUTH_SCOPES')
            return 'atproto identity:handle repo:community.lexicon.calendar.fake';
          return null;
        });
      });

      it('should report identity:handle missing for an our-PDS identity', async () => {
        // Arrange: took ownership, session predates the identity:handle scope
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(
          ourPdsIdentity,
        );
        mockBlueskyService.tryResumeSession.mockResolvedValue(
          sessionGranting('atproto repo:community.lexicon.calendar.fake'),
        );

        // Act
        const result = await authService.me(jwtPayload);

        // Assert
        expect(result?.atprotoIdentity?.isOurPds).toBe(true);
        expect(result?.atprotoIdentity?.scopeMismatch).toBe(true);
        expect(result?.atprotoIdentity?.missingScopes).toEqual([
          'identity:handle',
        ]);
      });

      it('should not report identity:handle missing for an external-PDS identity', async () => {
        // Arrange: same stale session shape, but hosted on bsky.social
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(
          baseIdentity,
        );
        mockBlueskyService.tryResumeSession.mockResolvedValue(
          sessionGranting('atproto repo:community.lexicon.calendar.fake'),
        );

        // Act
        const result = await authService.me(jwtPayload);

        // Assert
        expect(result?.atprotoIdentity?.isOurPds).toBe(false);
        expect(result?.atprotoIdentity?.scopeMismatch).toBe(false);
        expect(result?.atprotoIdentity?.missingScopes).toEqual([]);
      });

      it('should still report other missing scopes for an external-PDS identity', async () => {
        // Arrange: external identity missing identity:handle AND a real scope
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(
          baseIdentity,
        );
        mockBlueskyService.tryResumeSession.mockResolvedValue(
          sessionGranting('atproto'),
        );

        // Act
        const result = await authService.me(jwtPayload);

        // Assert
        expect(result?.atprotoIdentity?.scopeMismatch).toBe(true);
        expect(result?.atprotoIdentity?.missingScopes).toEqual([
          'repo:community.lexicon.calendar.fake',
        ]);
      });
    });
  });

  describe('validateSocialLogin - PDS Account Auto-Creation', () => {
    const mockGoogleUser = {
      id: 42,
      ulid: '01HXY1234567890ABCDEFGH',
      email: 'test@gmail.com',
      firstName: 'Test',
      lastName: 'User',
      socialId: 'google-social-id-123',
      provider: AuthProvidersEnum.google,
      isShadowAccount: false,
      role: { id: 2, name: 'user' },
      slug: 'test-user',
    };

    const mockGitHubUser = {
      ...mockGoogleUser,
      id: 43,
      email: 'test@github.com',
      socialId: 'github-social-id-456',
      provider: AuthProvidersEnum.github,
      slug: 'github-user',
    };

    const mockBlueskyUser = {
      id: 44,
      ulid: '01HXY1234567890ABCDEFGJ',
      email: 'test@bsky.app',
      firstName: 'Bsky',
      lastName: 'User',
      socialId: 'did:plc:bsky123',
      provider: AuthProvidersEnum.bluesky,
      isShadowAccount: false,
      role: { id: 2, name: 'user' },
      slug: 'bsky-user',
    };

    const mockGoogleSocialData = {
      id: 'google-social-id-123',
      email: 'test@gmail.com',
      firstName: 'Test',
      lastName: 'User',
    };

    const mockGitHubSocialData = {
      id: 'github-social-id-456',
      email: 'test@github.com',
      firstName: 'Test',
      lastName: 'User',
    };

    const mockBlueskyData = {
      id: 'did:plc:bsky123',
      email: 'test@bsky.app',
      firstName: 'Bsky',
      lastName: 'User',
    };

    beforeEach(() => {
      // Default setup for successful login
      mockJwtService.signAsync.mockResolvedValue('mock-jwt-token');
      mockConfigService.getOrThrow.mockReturnValue('15m');
      // Mock PDS config values
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'pds.url') return 'https://pds.openmeet.net';
        if (key === 'pds.serviceHandleDomains') return '.opnmt.me';
        return undefined;
      });
      mockUserService.findById.mockResolvedValue(mockGoogleUser);
    });

    describe('Google OAuth Login - PDS Account Creation', () => {
      it('should create custodial PDS account when Google user has no AT identity', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockGoogleUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
        mockPdsAccountService.createAccount.mockResolvedValue({
          did: 'did:plc:newdid123',
          handle: 'test-user.opnmt.me',
          accessJwt: 'access-jwt',
          refreshJwt: 'refresh-jwt',
        });
        mockPdsCredentialService.encrypt.mockReturnValue('encrypted-password');
        mockUserAtprotoIdentityService.create.mockResolvedValue({
          id: 1,
          userUlid: mockGoogleUser.ulid,
          did: 'did:plc:newdid123',
          handle: 'test-user.opnmt.me',
          pdsUrl: 'https://pds.openmeet.net',
          pdsCredentials: 'encrypted-password',
          isCustodial: true,
        });

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert
        expect(
          mockUserAtprotoIdentityService.findByUserUlid,
        ).toHaveBeenCalledWith('test-tenant', mockGoogleUser.ulid);
        expect(mockPdsAccountService.createAccount).toHaveBeenCalled();
        expect(mockPdsCredentialService.encrypt).toHaveBeenCalled();
        expect(mockUserAtprotoIdentityService.create).toHaveBeenCalledWith(
          'test-tenant',
          expect.objectContaining({
            userUlid: mockGoogleUser.ulid,
            did: 'did:plc:newdid123',
            handle: 'test-user.opnmt.me',
            isCustodial: true,
          }),
        );
        expect(result).toHaveProperty('token');
        expect(result).toHaveProperty('user');
      });

      it('should skip PDS creation if Google user already has AT identity', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockGoogleUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue({
          id: 1,
          userUlid: mockGoogleUser.ulid,
          did: 'did:plc:existingdid',
          handle: 'existing.opnmt.me',
          pdsUrl: 'https://pds.openmeet.net',
          isCustodial: true,
        });

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert
        expect(
          mockUserAtprotoIdentityService.findByUserUlid,
        ).toHaveBeenCalled();
        expect(mockPdsAccountService.createAccount).not.toHaveBeenCalled();
        expect(mockUserAtprotoIdentityService.create).not.toHaveBeenCalled();
        expect(result).toHaveProperty('token');
      });
    });

    describe('GitHub OAuth Login - PDS Account Creation', () => {
      it('should create custodial PDS account when GitHub user has no AT identity', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockGitHubUser);
        mockUserService.findById.mockResolvedValue(mockGitHubUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
        mockPdsAccountService.createAccount.mockResolvedValue({
          did: 'did:plc:githubdid',
          handle: 'github-user.opnmt.me',
          accessJwt: 'access-jwt',
          refreshJwt: 'refresh-jwt',
        });
        mockPdsCredentialService.encrypt.mockReturnValue('encrypted-password');
        mockUserAtprotoIdentityService.create.mockResolvedValue({
          id: 2,
          userUlid: mockGitHubUser.ulid,
          did: 'did:plc:githubdid',
          handle: 'github-user.opnmt.me',
          pdsUrl: 'https://pds.openmeet.net',
          pdsCredentials: 'encrypted-password',
          isCustodial: true,
        });

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.github,
          mockGitHubSocialData,
          'test-tenant',
        );

        // Assert
        expect(mockPdsAccountService.createAccount).toHaveBeenCalled();
        expect(mockUserAtprotoIdentityService.create).toHaveBeenCalledWith(
          'test-tenant',
          expect.objectContaining({
            isCustodial: true,
          }),
        );
        expect(result).toHaveProperty('token');
      });
    });

    describe('Bluesky OAuth Login - Link Existing DID', () => {
      it('should link existing DID when Bluesky user logs in without custodial account', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockBlueskyUser);
        mockUserService.findById.mockResolvedValue(mockBlueskyUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        // Mock profile resolution to return handle
        mockBlueskyIdentityService.resolveProfile.mockResolvedValue({
          did: 'did:plc:bsky123',
          handle: 'bsky-user.bsky.social',
          displayName: 'Bsky User',
        });
        mockUserAtprotoIdentityService.create.mockResolvedValue({
          id: 3,
          userUlid: mockBlueskyUser.ulid,
          did: 'did:plc:bsky123',
          handle: 'bsky-user.bsky.social',
          pdsUrl: null,
          pdsCredentials: null,
          isCustodial: false,
        });

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          mockBlueskyData,
          'test-tenant',
        );

        // Assert
        expect(
          mockUserAtprotoIdentityService.findByUserUlid,
        ).toHaveBeenCalled();
        // Should resolve the profile to get the handle
        expect(mockBlueskyIdentityService.resolveProfile).toHaveBeenCalledWith(
          'did:plc:bsky123',
        );
        // Should NOT create a custodial PDS account for Bluesky users
        expect(mockPdsAccountService.createAccount).not.toHaveBeenCalled();
        // Should link their existing DID with isCustodial: false and resolved handle
        expect(mockUserAtprotoIdentityService.create).toHaveBeenCalledWith(
          'test-tenant',
          expect.objectContaining({
            did: 'did:plc:bsky123',
            handle: 'bsky-user.bsky.social',
            isCustodial: false,
          }),
        );
        expect(result).toHaveProperty('token');
      });

      it('should skip identity creation if Bluesky user already has AT identity', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockBlueskyUser);
        mockUserService.findById.mockResolvedValue(mockBlueskyUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue({
          id: 3,
          userUlid: mockBlueskyUser.ulid,
          did: 'did:plc:bsky123',
          isCustodial: false,
        });

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          mockBlueskyData,
          'test-tenant',
        );

        // Assert
        expect(mockPdsAccountService.createAccount).not.toHaveBeenCalled();
        expect(mockUserAtprotoIdentityService.create).not.toHaveBeenCalled();
        expect(result).toHaveProperty('token');
      });
    });

    describe('Handle Collision Avoidance', () => {
      it('should append number to handle when initial handle is taken', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockGoogleUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        // First handle check returns false (taken), second returns true (available)
        mockPdsAccountService.isHandleAvailable
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true);
        mockPdsAccountService.createAccount.mockResolvedValue({
          did: 'did:plc:newdid123',
          handle: 'test-user1.opnmt.me',
          accessJwt: 'access-jwt',
          refreshJwt: 'refresh-jwt',
        });
        mockPdsCredentialService.encrypt.mockReturnValue('encrypted-password');
        mockUserAtprotoIdentityService.create.mockResolvedValue({
          id: 1,
          userUlid: mockGoogleUser.ulid,
          did: 'did:plc:newdid123',
          handle: 'test-user1.opnmt.me',
          isCustodial: true,
        });

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert
        expect(mockPdsAccountService.isHandleAvailable).toHaveBeenCalledTimes(
          2,
        );
        expect(result).toHaveProperty('token');
      });
    });

    describe('Handle Length Truncation', () => {
      it('should truncate long slugs to fit PDS handle length limit', async () => {
        // Arrange - Create user with a long slug
        const userWithLongSlug = {
          ...mockGoogleUser,
          slug: 'very-long-username-that-exceeds-limit', // 38 chars, way over limit
        };
        mockUserService.findOrCreateUser.mockResolvedValue(userWithLongSlug);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
        // With domain '.opnmt.me' (9 chars) and max 27 chars total, max slug is 16 chars
        // 'very-long-username-that-exceeds-limit' truncated to 16 chars = 'very-long-userna'
        // After removing trailing hyphen = 'very-long-userna'
        mockPdsAccountService.createAccount.mockResolvedValue({
          did: 'did:plc:truncated123',
          handle: 'very-long-userna.opnmt.me',
          accessJwt: 'access-jwt',
          refreshJwt: 'refresh-jwt',
        });
        mockPdsCredentialService.encrypt.mockReturnValue('encrypted-password');
        mockUserAtprotoIdentityService.create.mockResolvedValue({
          id: 1,
          userUlid: userWithLongSlug.ulid,
          did: 'did:plc:truncated123',
          handle: 'very-long-userna.opnmt.me',
          isCustodial: true,
        });

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert - Handle should be truncated
        expect(mockPdsAccountService.isHandleAvailable).toHaveBeenCalledWith(
          expect.stringMatching(/^very-long-userna\.opnmt\.me$/),
        );
        expect(result).toHaveProperty('token');
      });

      it('should remove trailing hyphens after truncation', async () => {
        // Arrange - Create user with slug that ends with hyphen after truncation
        const userWithHyphenSlug = {
          ...mockGoogleUser,
          slug: 'my-super-long---username', // After 16 char truncation: 'my-super-long---'
        };
        mockUserService.findOrCreateUser.mockResolvedValue(userWithHyphenSlug);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
        mockPdsAccountService.createAccount.mockResolvedValue({
          did: 'did:plc:nohyphen123',
          handle: 'my-super-long.opnmt.me', // Trailing hyphens removed
          accessJwt: 'access-jwt',
          refreshJwt: 'refresh-jwt',
        });
        mockPdsCredentialService.encrypt.mockReturnValue('encrypted-password');
        mockUserAtprotoIdentityService.create.mockResolvedValue({
          id: 1,
          userUlid: userWithHyphenSlug.ulid,
          did: 'did:plc:nohyphen123',
          handle: 'my-super-long.opnmt.me',
          isCustodial: true,
        });

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert - Trailing hyphens should be removed
        expect(mockPdsAccountService.isHandleAvailable).toHaveBeenCalledWith(
          expect.stringMatching(/^my-super-long\.opnmt\.me$/),
        );
        expect(result).toHaveProperty('token');
      });
    });

    describe('PDS Not Configured', () => {
      it('should skip PDS account creation when PDS_URL is not configured', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockGoogleUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'pds.url') return undefined; // PDS not configured
          if (key === 'pds.serviceHandleDomains') return '.opnmt.me';
          return undefined;
        });

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert - Login should succeed but no PDS account created
        expect(result).toHaveProperty('token');
        expect(mockPdsAccountService.createAccount).not.toHaveBeenCalled();
        expect(mockUserAtprotoIdentityService.create).not.toHaveBeenCalled();
      });
    });

    describe('PDS Unavailable - Graceful Degradation', () => {
      it('should succeed login even if PDS is unavailable', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockGoogleUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
        // PDS account creation fails
        mockPdsAccountService.createAccount.mockRejectedValue(
          new Error('PDS connection failed'),
        );

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert - Login should still succeed
        expect(result).toHaveProperty('token');
        expect(result).toHaveProperty('user');
        // AT identity should NOT be created since PDS account creation failed
        expect(mockUserAtprotoIdentityService.create).not.toHaveBeenCalled();
      });

      it('should log warning when PDS creation fails but continue with login', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockGoogleUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        mockPdsAccountService.isHandleAvailable.mockRejectedValue(
          new Error('Network error'),
        );

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert - Login should still succeed
        expect(result).toHaveProperty('token');
        expect(result).toHaveProperty('user');
      });
    });

    describe('Bluesky Profile Resolution - Graceful Degradation', () => {
      it('should skip identity creation when profile resolution fails but login still succeeds', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockBlueskyUser);
        mockUserService.findById.mockResolvedValue(mockBlueskyUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        // Mock profile resolution to fail
        mockBlueskyIdentityService.resolveProfile.mockRejectedValue(
          new Error('Network timeout'),
        );

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.bluesky,
          mockBlueskyData,
          'test-tenant',
        );

        // Assert - Login should still succeed, but identity creation is skipped
        // (can't create valid AT Protocol identity without PDS URL from profile resolution)
        expect(result).toHaveProperty('token');
        expect(mockUserAtprotoIdentityService.create).not.toHaveBeenCalled();
      });
    });

    describe('Email Already Taken - Graceful Recovery', () => {
      it('should return gracefully when PDS reports email already taken', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockGoogleUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
        // PDS account creation fails with "email already taken" error
        mockPdsAccountService.createAccount.mockRejectedValue(
          new PdsApiError('email already taken', 400, 'EmailAlreadyTaken'),
        );

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert - Login should succeed (graceful degradation)
        expect(result).toHaveProperty('token');
        expect(result).toHaveProperty('user');
        // No AT identity created since email was taken
        expect(mockUserAtprotoIdentityService.create).not.toHaveBeenCalled();
        // Should NOT retry (unlike handle taken)
        expect(mockPdsAccountService.createAccount).toHaveBeenCalledTimes(1);
      });

      it('should handle various "email taken" error message formats', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockGoogleUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
        // Different error message format
        mockPdsAccountService.createAccount.mockRejectedValue(
          new PdsApiError('Email is already in use', 400),
        );

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert - Login should succeed
        expect(result).toHaveProperty('token');
        expect(result).toHaveProperty('user');
        expect(mockUserAtprotoIdentityService.create).not.toHaveBeenCalled();
      });

      it('should not retry when email is taken (unlike handle taken)', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockGoogleUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
        // PDS account creation fails with email taken
        mockPdsAccountService.createAccount.mockRejectedValue(
          new PdsApiError('email taken', 400, 'EmailTaken'),
        );

        // Act
        await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert - Should NOT retry (unlike handle taken which retries)
        expect(mockPdsAccountService.createAccount).toHaveBeenCalledTimes(1);
      });
    });

    describe('Race Condition Retry', () => {
      it('should retry when handle is taken between check and create', async () => {
        // Arrange
        mockUserService.findOrCreateUser.mockResolvedValue(mockGoogleUser);
        mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
        // First handle check returns available
        mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
        // First create fails with handle taken error, second succeeds
        mockPdsAccountService.createAccount
          .mockRejectedValueOnce(
            new PdsApiError('Handle not available', 400, 'HandleNotAvailable'),
          )
          .mockResolvedValueOnce({
            did: 'did:plc:newdid123',
            handle: 'test-user1.opnmt.me',
            accessJwt: 'access-jwt',
            refreshJwt: 'refresh-jwt',
          });
        mockPdsCredentialService.encrypt.mockReturnValue('encrypted-password');
        mockUserAtprotoIdentityService.create.mockResolvedValue({
          id: 1,
          userUlid: mockGoogleUser.ulid,
          did: 'did:plc:newdid123',
          handle: 'test-user1.opnmt.me',
          isCustodial: true,
        });

        // Act
        const result = await authService.validateSocialLogin(
          AuthProvidersEnum.google,
          mockGoogleSocialData,
          'test-tenant',
        );

        // Assert - Should have retried and succeeded
        expect(mockPdsAccountService.createAccount).toHaveBeenCalledTimes(2);
        expect(result).toHaveProperty('token');
        expect(mockUserAtprotoIdentityService.create).toHaveBeenCalled();
      });
    });
  });

  describe('validateLogin - Email Login PDS Account Creation', () => {
    const mockEmailUser = {
      id: 50,
      ulid: '01HXY1234567890EMAILUSER',
      email: 'test@example.com',
      firstName: 'Test',
      lastName: 'User',
      password: '$2b$10$hashedpassword',
      provider: AuthProvidersEnum.email,
      isShadowAccount: false,
      role: { id: 2, name: 'user' },
      slug: 'test-email-user',
      status: { id: 1, name: 'active' }, // StatusEnum.active = 1
    };

    beforeEach(() => {
      // Default setup for successful email login
      mockJwtService.signAsync.mockResolvedValue('mock-jwt-token');
      mockConfigService.getOrThrow.mockReturnValue('15m');
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'pds.url') return 'https://pds.openmeet.net';
        if (key === 'pds.serviceHandleDomains') return '.opnmt.me';
        return undefined;
      });
      mockUserService.findById.mockResolvedValue(mockEmailUser);
    });

    it('should create custodial PDS account when email user logs in without AT identity', async () => {
      // Arrange
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);

      mockUserService.findByEmail.mockResolvedValue(mockEmailUser);
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
      mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
      mockPdsAccountService.createAccount.mockResolvedValue({
        did: 'did:plc:emaildid123',
        handle: 'test-email-user.opnmt.me',
        accessJwt: 'access-jwt',
        refreshJwt: 'refresh-jwt',
      });
      mockPdsCredentialService.encrypt.mockReturnValue('encrypted-password');
      mockUserAtprotoIdentityService.create.mockResolvedValue({
        id: 1,
        userUlid: mockEmailUser.ulid,
        did: 'did:plc:emaildid123',
        handle: 'test-email-user.opnmt.me',
        pdsUrl: 'https://pds.openmeet.net',
        pdsCredentials: 'encrypted-password',
        isCustodial: true,
      });

      // Act
      const result = await authService.validateLogin(
        { email: 'test@example.com', password: 'password123' },
        'test-tenant',
      );

      // Assert
      expect(
        mockUserAtprotoIdentityService.findByUserUlid,
      ).toHaveBeenCalledWith('test-tenant', mockEmailUser.ulid);
      expect(mockPdsAccountService.createAccount).toHaveBeenCalled();
      expect(mockPdsCredentialService.encrypt).toHaveBeenCalled();
      expect(mockUserAtprotoIdentityService.create).toHaveBeenCalledWith(
        'test-tenant',
        expect.objectContaining({
          userUlid: mockEmailUser.ulid,
          did: 'did:plc:emaildid123',
          handle: 'test-email-user.opnmt.me',
          isCustodial: true,
        }),
      );
      expect(result).toHaveProperty('token');
      expect(result).toHaveProperty('user');
    });

    it('should skip PDS creation if email user already has AT identity', async () => {
      // Arrange
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);

      mockUserService.findByEmail.mockResolvedValue(mockEmailUser);
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue({
        id: 1,
        userUlid: mockEmailUser.ulid,
        did: 'did:plc:existingemailid',
        handle: 'existing-email.opnmt.me',
        pdsUrl: 'https://pds.openmeet.net',
        isCustodial: true,
      });

      // Act
      const result = await authService.validateLogin(
        { email: 'test@example.com', password: 'password123' },
        'test-tenant',
      );

      // Assert
      expect(mockUserAtprotoIdentityService.findByUserUlid).toHaveBeenCalled();
      expect(mockPdsAccountService.createAccount).not.toHaveBeenCalled();
      expect(mockUserAtprotoIdentityService.create).not.toHaveBeenCalled();
      expect(result).toHaveProperty('token');
    });
  });

  describe('verifyEmailCode - Email Verification PDS Account Creation', () => {
    const mockEmailUser = {
      id: 51,
      ulid: '01HXY1234567890VERIFYUSR',
      email: 'verify@example.com',
      firstName: 'Verify',
      lastName: 'User',
      provider: AuthProvidersEnum.email,
      isShadowAccount: false,
      role: { id: 2, name: 'user' },
      slug: 'verify-user',
      status: { id: 1, name: 'inactive' }, // StatusEnum.inactive
    };

    const activatedUser = {
      ...mockEmailUser,
      status: { id: 2, name: 'active' },
    };

    beforeEach(() => {
      // Default setup for successful email verification
      mockJwtService.signAsync.mockResolvedValue('mock-jwt-token');
      mockConfigService.getOrThrow.mockReturnValue('15m');
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'pds.url') return 'https://pds.openmeet.net';
        if (key === 'pds.serviceHandleDomains') return '.opnmt.me';
        return undefined;
      });
    });

    it('should create custodial PDS account when verifying email code', async () => {
      // Arrange
      mockEmailVerificationCodeService.validateCode.mockResolvedValue({
        userId: mockEmailUser.id,
        tenantId: 'test-tenant',
        email: 'verify@example.com',
      });
      mockUserService.findById.mockResolvedValue(mockEmailUser);
      mockUserService.update.mockResolvedValue(activatedUser);
      mockUserService.findByEmail.mockResolvedValue(activatedUser);
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
      mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
      mockPdsAccountService.createAccount.mockResolvedValue({
        did: 'did:plc:verifydid123',
        handle: 'verify-user.opnmt.me',
        accessJwt: 'access-jwt',
        refreshJwt: 'refresh-jwt',
      });
      mockPdsCredentialService.encrypt.mockReturnValue('encrypted-password');
      mockUserAtprotoIdentityService.create.mockResolvedValue({
        id: 1,
        userUlid: activatedUser.ulid,
        did: 'did:plc:verifydid123',
        handle: 'verify-user.opnmt.me',
        pdsUrl: 'https://pds.openmeet.net',
        pdsCredentials: 'encrypted-password',
        isCustodial: true,
      });

      // Act
      const result = await authService.verifyEmailCode(
        { code: '123456', email: 'verify@example.com' },
        'test-tenant',
      );

      // Assert
      expect(
        mockUserAtprotoIdentityService.findByUserUlid,
      ).toHaveBeenCalledWith('test-tenant', activatedUser.ulid);
      expect(mockPdsAccountService.createAccount).toHaveBeenCalled();
      expect(mockPdsCredentialService.encrypt).toHaveBeenCalled();
      expect(mockUserAtprotoIdentityService.create).toHaveBeenCalledWith(
        'test-tenant',
        expect.objectContaining({
          userUlid: activatedUser.ulid,
          did: 'did:plc:verifydid123',
          handle: 'verify-user.opnmt.me',
          isCustodial: true,
        }),
      );
      expect(result).toHaveProperty('token');
      expect(result).toHaveProperty('user');
    });

    it('should skip PDS creation if user already has AT identity after email verification', async () => {
      // Arrange
      const alreadyActiveUser = {
        ...mockEmailUser,
        status: { id: 2, name: 'active' },
      };
      mockEmailVerificationCodeService.validateCode.mockResolvedValue({
        userId: alreadyActiveUser.id,
        tenantId: 'test-tenant',
        email: 'verify@example.com',
      });
      mockUserService.findById.mockResolvedValue(alreadyActiveUser);
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue({
        id: 1,
        userUlid: alreadyActiveUser.ulid,
        did: 'did:plc:existingverifydid',
        handle: 'existing-verify.opnmt.me',
        pdsUrl: 'https://pds.openmeet.net',
        isCustodial: true,
      });

      // Act
      const result = await authService.verifyEmailCode(
        { code: '123456', email: 'verify@example.com' },
        'test-tenant',
      );

      // Assert
      expect(mockUserAtprotoIdentityService.findByUserUlid).toHaveBeenCalled();
      expect(mockPdsAccountService.createAccount).not.toHaveBeenCalled();
      expect(mockUserAtprotoIdentityService.create).not.toHaveBeenCalled();
      expect(result).toHaveProperty('token');
    });

    it('should continue login even if PDS creation fails during email verification', async () => {
      // Arrange
      mockEmailVerificationCodeService.validateCode.mockResolvedValue({
        userId: mockEmailUser.id,
        tenantId: 'test-tenant',
        email: 'verify@example.com',
      });
      mockUserService.findById.mockResolvedValue(mockEmailUser);
      mockUserService.update.mockResolvedValue(activatedUser);
      mockUserService.findByEmail.mockResolvedValue(activatedUser);
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue(null);
      mockPdsAccountService.isHandleAvailable.mockResolvedValue(true);
      mockPdsAccountService.createAccount.mockRejectedValue(
        new Error('PDS connection failed'),
      );

      // Act
      const result = await authService.verifyEmailCode(
        { code: '123456', email: 'verify@example.com' },
        'test-tenant',
      );

      // Assert - Login should still succeed even if PDS creation failed
      expect(result).toHaveProperty('token');
      expect(result).toHaveProperty('user');
      expect(mockUserAtprotoIdentityService.create).not.toHaveBeenCalled();
    });
  });

  describe('verifyEmailCode - a code signs in only the user it was issued to', () => {
    const email = 'verify@example.com';

    const userInRequestTenant = {
      id: 51,
      ulid: '01HXY1234567890VERIFYUSR',
      email,
      firstName: 'Verify',
      lastName: 'User',
      provider: AuthProvidersEnum.email,
      isShadowAccount: false,
      role: { id: 2, name: 'user' },
      slug: 'verify-user',
      status: { id: 1, name: 'inactive' }, // StatusEnum.inactive
    };

    // Resolves to the error verifyEmailCode was refused with; fails the test
    // if it was accepted.
    const refusalOf = (promise: Promise<unknown>): Promise<any> =>
      promise.then(
        () => {
          throw new Error('expected verifyEmailCode to refuse the code');
        },
        (error) => error,
      );

    const wrongCodeRefusal = async () => {
      mockEmailVerificationCodeService.validateCode.mockResolvedValueOnce(null);
      return refusalOf(
        authService.verifyEmailCode({ code: '000000', email }, 'tenant-b'),
      );
    };

    beforeEach(() => {
      mockJwtService.signAsync.mockResolvedValue('mock-jwt-token');
      mockConfigService.getOrThrow.mockReturnValue('15m');
      mockConfigService.get.mockReturnValue(undefined);
      mockUserService.findById.mockResolvedValue(userInRequestTenant);
      mockUserService.update.mockResolvedValue({
        ...userInRequestTenant,
        status: { id: 2, name: 'active' },
      });
      mockUserService.findByEmail.mockResolvedValue({
        ...userInRequestTenant,
        status: { id: 2, name: 'active' },
      });
      mockUserAtprotoIdentityService.findByUserUlid.mockResolvedValue({
        id: 1,
        userUlid: userInRequestTenant.ulid,
        did: 'did:plc:existingverifydid',
        handle: 'existing-verify.opnmt.me',
        pdsUrl: 'https://pds.openmeet.net',
        isCustodial: true,
      });
    });

    it('should refuse a code issued in another tenant, with the same error as a wrong code', async () => {
      const wrongCode = await wrongCodeRefusal();
      jest.clearAllMocks();

      mockEmailVerificationCodeService.validateCode.mockResolvedValueOnce({
        userId: userInRequestTenant.id,
        tenantId: 'tenant-a',
        email,
        createdAt: Date.now(),
      });
      const crossTenant = await refusalOf(
        authService.verifyEmailCode({ code: '123456', email }, 'tenant-b'),
      );

      expect(crossTenant).toBeInstanceOf(UnprocessableEntityException);
      expect(crossTenant.getResponse()).toEqual(wrongCode.getResponse());
      // Nothing in the request's tenant is read, activated or signed in
      expect(mockUserService.findById).not.toHaveBeenCalled();
      expect(mockUserService.update).not.toHaveBeenCalled();
      expect(mockSessionService.create).not.toHaveBeenCalled();
      expect(mockJwtService.signAsync).not.toHaveBeenCalled();
    });

    it("should look the user up in the request's tenant", async () => {
      mockEmailVerificationCodeService.validateCode.mockResolvedValueOnce({
        userId: userInRequestTenant.id,
        tenantId: 'tenant-b',
        email,
        createdAt: Date.now(),
      });

      const result = await authService.verifyEmailCode(
        { code: '123456', email },
        'tenant-b',
      );

      expect(result).toHaveProperty('token');
      expect(mockUserService.findById).toHaveBeenCalledWith(
        userInRequestTenant.id,
        'tenant-b',
      );
      expect(mockSessionService.create).toHaveBeenCalledWith(
        expect.anything(),
        'tenant-b',
      );
    });

    it('should refuse the code when the user found does not have the submitted email', async () => {
      const wrongCode = await wrongCodeRefusal();
      jest.clearAllMocks();

      mockEmailVerificationCodeService.validateCode.mockResolvedValueOnce({
        userId: userInRequestTenant.id,
        tenantId: 'tenant-b',
        email,
        createdAt: Date.now(),
      });
      mockUserService.findById.mockResolvedValueOnce({
        ...userInRequestTenant,
        email: 'someone-else@example.com',
      });

      const mismatch = await refusalOf(
        authService.verifyEmailCode({ code: '123456', email }, 'tenant-b'),
      );

      expect(mismatch).toBeInstanceOf(UnprocessableEntityException);
      expect(mismatch.getResponse()).toEqual(wrongCode.getResponse());
      expect(mockUserService.update).not.toHaveBeenCalled();
      expect(mockSessionService.create).not.toHaveBeenCalled();
      expect(mockJwtService.signAsync).not.toHaveBeenCalled();
    });

    it("should match the user's email without regard to case", async () => {
      mockEmailVerificationCodeService.validateCode.mockResolvedValueOnce({
        userId: userInRequestTenant.id,
        tenantId: 'tenant-b',
        email,
        createdAt: Date.now(),
      });
      mockUserService.findById.mockResolvedValueOnce({
        ...userInRequestTenant,
        email: 'Verify@Example.com',
      });

      const result = await authService.verifyEmailCode(
        { code: '123456', email },
        'tenant-b',
      );

      expect(result).toHaveProperty('token');
    });
  });

  describe('update - Preferences Deep Merge', () => {
    const jwtPayload = {
      id: 1,
      sessionId: 'test-session',
      role: { id: 1 },
      slug: 'test-user',
      tenantId: 'test-tenant',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    };

    it('should deep-merge analytics preferences with existing preferences', async () => {
      // Arrange - User has existing bluesky preferences
      const currentUser = {
        id: 1,
        slug: 'test-user',
        email: 'test@example.com',
        role: { id: 1 },
        preferences: {
          bluesky: {
            did: 'did:plc:test123',
            handle: 'test.bsky.social',
            connected: true,
          },
        },
      };

      mockUserService.findById.mockResolvedValue(currentUser);
      mockUserService.update.mockResolvedValue(currentUser);

      // Act - Update only analytics preferences
      await authService.update(jwtPayload, {
        preferences: {
          analytics: { optOut: true },
        },
      });

      // Assert - userService.update should be called with merged preferences
      expect(mockUserService.update).toHaveBeenCalledWith(
        jwtPayload.id,
        expect.objectContaining({
          preferences: {
            bluesky: {
              did: 'did:plc:test123',
              handle: 'test.bsky.social',
              connected: true,
            },
            analytics: { optOut: true },
            notifications: {},
          },
        }),
      );
    });

    it('should preserve analytics preferences when updating other preferences', async () => {
      // Arrange - User has existing analytics preferences
      const currentUser = {
        id: 1,
        slug: 'test-user',
        email: 'test@example.com',
        role: { id: 1 },
        preferences: {
          analytics: { optOut: true },
          bluesky: { connected: true },
        },
      };

      mockUserService.findById.mockResolvedValue(currentUser);
      mockUserService.update.mockResolvedValue(currentUser);

      // Act - Update only bio (no preferences change)
      await authService.update(jwtPayload, { bio: 'New bio' });

      // Assert - preferences should not be modified
      expect(mockUserService.update).toHaveBeenCalledWith(
        jwtPayload.id,
        expect.objectContaining({
          bio: 'New bio',
        }),
      );
      // Preferences should not be in the update payload when not provided
      const updateCall = mockUserService.update.mock.calls[0][1];
      expect(updateCall.preferences).toBeUndefined();
    });

    it('should handle setting analytics preferences when user has no existing preferences', async () => {
      // Arrange - User has null preferences
      const currentUser = {
        id: 1,
        slug: 'test-user',
        email: 'test@example.com',
        role: { id: 1 },
        preferences: null,
      };

      mockUserService.findById.mockResolvedValue(currentUser);
      mockUserService.update.mockResolvedValue(currentUser);

      // Act
      await authService.update(jwtPayload, {
        preferences: {
          analytics: { optOut: true },
        },
      });

      // Assert
      expect(mockUserService.update).toHaveBeenCalledWith(
        jwtPayload.id,
        expect.objectContaining({
          preferences: {
            analytics: { optOut: true },
            notifications: {},
          },
        }),
      );
    });

    it('should deep-merge analytics sub-properties without clobbering', async () => {
      // Arrange - User has existing analytics preferences with future properties
      const currentUser = {
        id: 1,
        slug: 'test-user',
        email: 'test@example.com',
        role: { id: 1 },
        preferences: {
          analytics: { optOut: false },
        },
      };

      mockUserService.findById.mockResolvedValue(currentUser);
      mockUserService.update.mockResolvedValue(currentUser);

      // Act - Update analytics optOut
      await authService.update(jwtPayload, {
        preferences: {
          analytics: { optOut: true },
        },
      });

      // Assert - analytics should be merged, not replaced
      expect(mockUserService.update).toHaveBeenCalledWith(
        jwtPayload.id,
        expect.objectContaining({
          preferences: {
            analytics: { optOut: true },
            notifications: {},
          },
        }),
      );
    });

    it('should deep-merge notification preferences without clobbering other preferences', async () => {
      const currentUser = {
        id: 1,
        slug: 'test-user',
        email: 'test@example.com',
        role: { id: 1 },
        preferences: {
          bluesky: { connected: true },
          analytics: { optOut: true },
        },
      };

      mockUserService.findById.mockResolvedValue(currentUser);
      mockUserService.update.mockResolvedValue(currentUser);

      await authService.update(jwtPayload, {
        preferences: {
          notifications: { email: false },
        },
      });

      expect(mockUserService.update).toHaveBeenCalledWith(
        jwtPayload.id,
        expect.objectContaining({
          preferences: {
            bluesky: { connected: true },
            analytics: { optOut: true },
            notifications: { email: false },
          },
        }),
      );
    });
  });
});
