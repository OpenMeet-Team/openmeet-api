import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard } from '@nestjs/throttler';
import { OidcController } from './oidc.controller';
import { OidcService } from './services/oidc.service';
import { TempAuthCodeService } from '../auth/services/temp-auth-code.service';
import { UserService } from '../user/user.service';
import { MatrixRoomService } from '../matrix/services/matrix-room.service';
import { SessionService } from '../session/session.service';
import * as tenantConfig from '../utils/tenant-config';

/**
 * A stand-in for a service on which every method resolves to a signed-in
 * user, apart from the ones given. Tests that use it fail if any lookup is
 * allowed to sign the caller in.
 */
function everyLookupFindsAUser(
  service: { prototype: object },
  given: Record<string, jest.Mock> = {},
): Record<string, jest.Mock> {
  const found = { id: 42, user: { id: 42 }, tenantId: 'tenant123' };
  const stand: Record<string, jest.Mock> = {};
  for (const name of Object.getOwnPropertyNames(service.prototype)) {
    if (name !== 'constructor') {
      stand[name] = jest.fn().mockResolvedValue(found);
    }
  }
  return { ...stand, ...given };
}

describe('OidcController', () => {
  let controller: OidcController;
  let mockOidcService: jest.Mocked<OidcService>;

  beforeEach(async () => {
    mockOidcService = {
      getDiscoveryDocument: jest.fn(),
      getJwks: jest.fn(),
      handleAuthorization: jest.fn(),
      exchangeCodeForTokens: jest.fn(),
      getUserInfo: jest.fn(),
      findUserByEmailAcrossTenants: jest.fn().mockResolvedValue(null),
    } as any;

    const mockConfigService = {
      get: jest.fn().mockImplementation((key) => {
        if (key === 'auth.secret') return 'test-secret';
        if (key === 'app.oidcIssuerUrl') return 'http://localhost:3000';
        return 'test-value';
      }),
    };

    const mockJwtService = {
      sign: jest.fn(),
      verify: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [OidcController],
      providers: [
        {
          provide: OidcService,
          useValue: mockOidcService,
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
        {
          provide: JwtService,
          useValue: mockJwtService,
        },
        {
          provide: TempAuthCodeService,
          useValue: {
            generateAuthCode: jest.fn().mockResolvedValue('mock-auth-code'),
            validateAndConsumeAuthCode: jest.fn().mockResolvedValue(null),
            getActiveCodeCount: jest.fn().mockResolvedValue(0),
          },
        },
        {
          provide: UserService,
          useValue: {
            findById: jest.fn().mockResolvedValue({
              id: 1,
              email: 'test@example.com',
              firstName: 'Test',
              lastName: 'User',
            }),
          },
        },
        {
          provide: MatrixRoomService,
          useValue: {
            createRoom: jest
              .fn()
              .mockResolvedValue('!room:matrix.openmeet.net'),
            inviteUserToRoom: jest.fn().mockResolvedValue(undefined),
            getRoomAlias: jest
              .fn()
              .mockResolvedValue('#room-alias:matrix.openmeet.net'),
          },
        },
        {
          provide: SessionService,
          useValue: {
            createSession: jest.fn().mockResolvedValue({
              sessionId: 'test-session-id',
              userId: 1,
              tenantId: 'tenant123',
            }),
            validateSession: jest.fn().mockResolvedValue({
              userId: 1,
              tenantId: 'tenant123',
            }),
            findById: jest.fn().mockResolvedValue({
              user: { id: 1 },
              tenantId: 'tenant123',
            }),
            deleteSession: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({
        canActivate: jest.fn().mockResolvedValue(true),
      })
      .compile();

    controller = module.get<OidcController>(OidcController);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getDiscoveryDocument', () => {
    it('should return OIDC discovery document', () => {
      const mockDiscovery = {
        issuer: 'https://api.openmeet.net/oidc',
        authorization_endpoint: 'https://api.openmeet.net/oidc/auth',
      };
      mockOidcService.getDiscoveryDocument.mockReturnValue(mockDiscovery);

      const mockRequest = {
        headers: {
          host: 'api.openmeet.net',
        },
        secure: true,
      } as any;

      const result = controller.getDiscoveryDocument(mockRequest);

      expect(result).toBe(mockDiscovery);
      expect(mockOidcService.getDiscoveryDocument).toHaveBeenCalledWith(
        'https://api.openmeet.net',
      );
    });
  });

  describe('getJwks', () => {
    it('should return JWKS document', () => {
      const mockJwks = {
        keys: [{ kty: 'oct', use: 'sig', kid: 'test', alg: 'HS256' }],
      };
      mockOidcService.getJwks.mockReturnValue(mockJwks);

      const result = controller.getJwks();

      expect(result).toBe(mockJwks);
      expect(mockOidcService.getJwks).toHaveBeenCalledTimes(1);
    });
  });

  describe('authorize', () => {
    const authParams = {
      clientId: 'matrix_synapse',
      redirectUri: 'https://matrix.openmeet.net/_synapse/client/oidc/callback',
      responseType: 'code',
      scope: 'openid profile email',
      state: 'test-state',
      nonce: 'test-nonce',
    };

    it('should redirect to login when user is not authenticated', async () => {
      const mockRequest = {
        query: {},
        headers: {},
      } as any;

      const mockResponse = {
        redirect: jest.fn(),
      } as any;

      await controller.authorize(
        mockRequest,
        mockResponse,
        authParams.clientId,
        authParams.redirectUri,
        authParams.responseType,
        authParams.scope,
        authParams.state,
        authParams.nonce,
      );

      expect(mockResponse.redirect).toHaveBeenCalled();
      const redirectUrl = mockResponse.redirect.mock.calls[0][0];
      expect(redirectUrl).toContain('/api/oidc/login');
    });

    it('should throw BadRequestException for missing required parameters', async () => {
      const mockRequest = {
        query: {},
        headers: {},
      } as any;

      const mockResponse = {
        redirect: jest.fn(),
      } as any;

      await expect(
        controller.authorize(
          mockRequest,
          mockResponse,
          '', // missing client_id
          authParams.redirectUri,
          authParams.responseType,
          authParams.scope,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should handle missing optional parameters', async () => {
      const mockRequest = {
        query: {},
        headers: {},
      } as any;

      const mockResponse = {
        redirect: jest.fn(),
      } as any;

      await controller.authorize(
        mockRequest,
        mockResponse,
        authParams.clientId,
        authParams.redirectUri,
        authParams.responseType,
        authParams.scope,
        // no state or nonce
      );

      expect(mockResponse.redirect).toHaveBeenCalled();
    });

    describe('Method 1: auth_code authentication', () => {
      it('should authenticate user with valid auth_code', async () => {
        const mockTempAuthData = {
          userId: 1,
          tenantId: 'tenant123',
        };
        const mockTempAuthCodeService = controller[
          'tempAuthCodeService'
        ] as jest.Mocked<any>;
        mockTempAuthCodeService.validateAndConsumeAuthCode.mockResolvedValue(
          mockTempAuthData,
        );
        mockOidcService.handleAuthorization.mockReturnValue({
          redirect_url:
            'https://matrix.openmeet.net/_synapse/client/oidc/callback?code=auth123',
        });

        const mockRequest = {
          query: { auth_code: 'valid-auth-code-123' },
          headers: {},
        } as any;

        const mockResponse = {
          redirect: jest.fn(),
        } as any;

        await controller.authorize(
          mockRequest,
          mockResponse,
          authParams.clientId,
          authParams.redirectUri,
          authParams.responseType,
          authParams.scope,
          authParams.state,
          authParams.nonce,
          'valid-auth-code-123',
        );

        expect(
          mockTempAuthCodeService.validateAndConsumeAuthCode,
        ).toHaveBeenCalledWith('valid-auth-code-123');
        expect(mockOidcService.handleAuthorization).toHaveBeenCalledWith(
          expect.objectContaining({
            client_id: authParams.clientId,
            redirect_uri: authParams.redirectUri,
          }),
          1, // userId
          'tenant123', // tenantId
        );
        expect(mockResponse.redirect).toHaveBeenCalled();
      });

      it('should redirect to login for invalid auth_code', async () => {
        const mockTempAuthCodeService = controller[
          'tempAuthCodeService'
        ] as jest.Mocked<any>;
        mockTempAuthCodeService.validateAndConsumeAuthCode.mockResolvedValue(
          null,
        );

        const mockRequest = {
          query: { auth_code: 'invalid-auth-code' },
          headers: {},
        } as any;

        const mockResponse = {
          redirect: jest.fn(),
        } as any;

        await controller.authorize(
          mockRequest,
          mockResponse,
          authParams.clientId,
          authParams.redirectUri,
          authParams.responseType,
          authParams.scope,
          authParams.state,
          authParams.nonce,
          'invalid-auth-code',
        );

        expect(mockResponse.redirect).toHaveBeenCalled();
        const redirectUrl = mockResponse.redirect.mock.calls[0][0];
        expect(redirectUrl).toContain('/api/oidc/login');
      });
    });

    describe('login_hint with session validation (SECURITY CRITICAL)', () => {
      const mockJwtService = { verifyAsync: jest.fn() };
      const mockUserService = { findById: jest.fn() };
      const mockTempAuthCodeService = { generateAuthCode: jest.fn() };

      beforeEach(() => {
        (controller as any).jwtService = mockJwtService;
        (controller as any).userService = mockUserService;
        (controller as any).tempAuthCodeService = mockTempAuthCodeService;
      });

      it('should allow login_hint for authenticated user with matching email', async () => {
        // Setup: User is authenticated via session cookies
        const mockSessionService = { findBySecureId: jest.fn() };
        (controller as any).sessionService = mockSessionService;

        mockSessionService.findBySecureId.mockResolvedValue({
          user: { id: 1 },
        });

        // User entity matches login_hint email
        mockUserService.findById.mockResolvedValue({
          id: 1,
          email: 'user@example.com',
          firstName: 'Test',
          lastName: 'User',
        });

        mockTempAuthCodeService.generateAuthCode.mockResolvedValue(
          'generated-auth-code',
        );
        mockOidcService.handleAuthorization.mockReturnValue({
          redirect_url:
            'https://matrix.openmeet.net/_synapse/client/oidc/callback?code=auth123',
        });

        const mockRequest = {
          query: {
            login_hint: 'user@example.com',
          },
          headers: {},
          cookies: {
            oidc_session: 'session123',
            oidc_tenant: 'tenant123',
          },
        } as any;

        const mockResponse = {
          redirect: jest.fn(),
        } as any;

        await controller.authorize(
          mockRequest,
          mockResponse,
          authParams.clientId,
          authParams.redirectUri,
          authParams.responseType,
          authParams.scope,
          authParams.state,
          authParams.nonce,
        );

        expect(mockUserService.findById).toHaveBeenCalledWith(1, 'tenant123');
        expect(mockOidcService.handleAuthorization).toHaveBeenCalled();
        expect(mockResponse.redirect).toHaveBeenCalled();
      });

      it('should REJECT login_hint for unauthenticated user (SECURITY TEST)', async () => {
        // SECURITY: This is the critical test - login_hint alone should NOT work
        mockOidcService.findUserByEmailAcrossTenants.mockResolvedValue({
          user: { id: 999, email: 'victim@company.com' },
          tenantId: 'victim-tenant',
        });

        const mockRequest = {
          query: {
            login_hint: 'victim@company.com', // Only login_hint, no authentication
          },
          headers: {},
        } as any;

        const mockResponse = {
          redirect: jest.fn(),
        } as any;

        await controller.authorize(
          mockRequest,
          mockResponse,
          authParams.clientId,
          authParams.redirectUri,
          authParams.responseType,
          authParams.scope,
          authParams.state,
          authParams.nonce,
        );

        // Should redirect to login form, NOT auto-authenticate
        expect(mockResponse.redirect).toHaveBeenCalled();
        const redirectUrl = mockResponse.redirect.mock.calls[0][0];
        expect(redirectUrl).toContain('/api/oidc/login');
        expect(redirectUrl).toContain('login_hint=victim%40company.com'); // Email pre-fill only

        // Should NOT call findUserByEmailAcrossTenants or generateAuthCode
        expect(
          mockOidcService.findUserByEmailAcrossTenants,
        ).not.toHaveBeenCalled();
        expect(mockTempAuthCodeService.generateAuthCode).not.toHaveBeenCalled();
      });

      it('should REJECT login_hint when session user email does not match hint', async () => {
        // Setup: User is authenticated but login_hint is for different user
        const mockSessionService = { findBySecureId: jest.fn() };
        (controller as any).sessionService = mockSessionService;

        mockSessionService.findBySecureId.mockResolvedValue({
          user: { id: 1 },
        });

        // Session user has different email than login_hint
        mockUserService.findById.mockResolvedValue({
          id: 1,
          email: 'legitimate@user.com',
          firstName: 'Legitimate',
          lastName: 'User',
        });

        const mockRequest = {
          query: {
            login_hint: 'victim@company.com', // Different from session user
          },
          headers: {},
          cookies: {
            oidc_session: 'session123',
            oidc_tenant: 'tenant123',
          },
        } as any;

        const mockResponse = {
          redirect: jest.fn(),
        } as any;

        await controller.authorize(
          mockRequest,
          mockResponse,
          authParams.clientId,
          authParams.redirectUri,
          authParams.responseType,
          authParams.scope,
          authParams.state,
          authParams.nonce,
        );

        // Should redirect to login form due to email mismatch
        expect(mockUserService.findById).toHaveBeenCalledWith(1, 'tenant123');
        expect(mockResponse.redirect).toHaveBeenCalled();
        const redirectUrl = mockResponse.redirect.mock.calls[0][0];
        expect(redirectUrl).toContain('/api/oidc/login');

        // Should NOT generate auth code for mismatched user
        expect(mockTempAuthCodeService.generateAuthCode).not.toHaveBeenCalled();
      });
    });

    describe('session cookie without the tenant cookie', () => {
      const cookies = { oidc_session: 'session123' };
      let oidcService: Record<string, jest.Mock>;
      let sessionService: Record<string, jest.Mock>;

      beforeEach(() => {
        oidcService = everyLookupFindsAUser(OidcService, {
          handleAuthorization: jest.fn().mockReturnValue({
            redirect_url: `${authParams.redirectUri}?code=auth123`,
          }),
        });
        sessionService = everyLookupFindsAUser(SessionService);
        (controller as any).oidcService = oidcService;
        (controller as any).sessionService = sessionService;
      });

      it('should send the user to sign in, not treat the cookie as a sign-in', async () => {
        const mockRequest = { query: {}, headers: {}, cookies } as any;
        const mockResponse = {
          redirect: jest.fn(),
          clearCookie: jest.fn(),
        } as any;

        await controller.authorize(
          mockRequest,
          mockResponse,
          authParams.clientId,
          authParams.redirectUri,
          authParams.responseType,
          authParams.scope,
          authParams.state,
          authParams.nonce,
        );

        expect(oidcService.handleAuthorization).not.toHaveBeenCalled();
        expect(sessionService.findBySecureId).not.toHaveBeenCalled();
        expect(mockResponse.redirect).toHaveBeenCalledTimes(1);
        expect(mockResponse.redirect.mock.calls[0][0]).toContain(
          '/api/oidc/login',
        );
      });

      it('should answer login_required to a web client with prompt=none', async () => {
        const mockRequest = { query: {}, headers: {}, cookies } as any;
        const mockResponse = {
          redirect: jest.fn(),
          clearCookie: jest.fn(),
        } as any;

        await controller.authorize(
          mockRequest,
          mockResponse,
          'web-client',
          'https://app.example.com/callback',
          authParams.responseType,
          authParams.scope,
          authParams.state,
          authParams.nonce,
          undefined, // auth_code
          'none', // prompt
        );

        expect(oidcService.handleAuthorization).not.toHaveBeenCalled();
        expect(sessionService.findBySecureId).not.toHaveBeenCalled();
        expect(mockResponse.redirect).toHaveBeenCalledTimes(1);
        expect(mockResponse.redirect.mock.calls[0][0]).toContain(
          'error=login_required',
        );
      });

      it('should clear both cookies and send a Matrix client with prompt=none to sign in', async () => {
        const mockRequest = {
          query: {},
          headers: { 'user-agent': 'Element/1.11.0' },
          cookies,
        } as any;
        const mockResponse = {
          redirect: jest.fn(),
          clearCookie: jest.fn(),
        } as any;

        await controller.authorize(
          mockRequest,
          mockResponse,
          authParams.clientId,
          authParams.redirectUri,
          authParams.responseType,
          authParams.scope,
          authParams.state,
          authParams.nonce,
          undefined, // auth_code
          'none', // prompt
        );

        expect(oidcService.handleAuthorization).not.toHaveBeenCalled();
        expect(sessionService.findBySecureId).not.toHaveBeenCalled();
        expect(mockResponse.clearCookie).toHaveBeenCalledWith('oidc_session');
        expect(mockResponse.clearCookie).toHaveBeenCalledWith('oidc_tenant');
        expect(mockResponse.redirect).toHaveBeenCalledTimes(1);
        expect(mockResponse.redirect.mock.calls[0][0]).toContain(
          '/api/oidc/login',
        );
      });
    });
  });

  describe('token', () => {
    const tokenParams = {
      grant_type: 'authorization_code',
      code: 'auth-code-123',
      redirect_uri: 'https://matrix.openmeet.net/_synapse/client/oidc/callback',
      client_id: 'matrix_synapse',
      client_secret: 'secret123',
    };

    it('should exchange authorization code for tokens', async () => {
      const mockTokens = {
        access_token: 'access-123',
        token_type: 'Bearer' as const,
        expires_in: 3600,
        id_token: 'id-123',
      };
      mockOidcService.exchangeCodeForTokens.mockResolvedValue(mockTokens);

      const result = await controller.token(
        tokenParams, // pass full body
        tokenParams.grant_type,
        tokenParams.code,
        tokenParams.redirect_uri,
        undefined, // refresh_token
        undefined, // scope
        tokenParams.client_id,
        tokenParams.client_secret,
      );

      expect(result).toBe(mockTokens);
      expect(mockOidcService.exchangeCodeForTokens).toHaveBeenCalledWith({
        grant_type: tokenParams.grant_type,
        code: tokenParams.code,
        redirect_uri: tokenParams.redirect_uri,
        client_id: tokenParams.client_id,
        client_secret: tokenParams.client_secret,
      });
    });

    it('should throw BadRequestException for missing parameters', async () => {
      const incompleteParams = {
        grant_type: '', // missing grant_type
        code: tokenParams.code,
        redirect_uri: tokenParams.redirect_uri,
      };

      await expect(
        controller.token(
          incompleteParams,
          '', // missing grant_type
          tokenParams.code,
          tokenParams.redirect_uri,
          tokenParams.client_id,
          tokenParams.client_secret,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('userInfo', () => {
    it('should return user info for valid Bearer token', async () => {
      const mockUserInfo = {
        sub: 'john-smith',
        name: 'John Smith',
        email: 'john@example.com',
        preferred_username: 'john.smith',
        tenant_id: 'tenant123',
      };
      mockOidcService.getUserInfo.mockResolvedValue(mockUserInfo);

      const result = await controller.userInfo('Bearer access-token-123');

      expect(result).toBe(mockUserInfo);
      expect(mockOidcService.getUserInfo).toHaveBeenCalledWith(
        'access-token-123',
      );
    });

    it('should throw UnauthorizedException for missing Authorization header', async () => {
      await expect(controller.userInfo('')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('should throw UnauthorizedException for non-Bearer token', async () => {
      await expect(controller.userInfo('Basic dXNlcjpwYXNz')).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('showLoginForm', () => {
    const loginParams = {
      clientId: 'matrix_synapse',
      redirectUri: 'https://matrix.openmeet.net/_synapse/client/oidc/callback',
      responseType: 'code',
      scope: 'openid profile email',
      state: 'test-state',
      nonce: 'test-nonce',
    };

    it('should show login form for OIDC entry point', async () => {
      const mockRequest = {
        cookies: {},
        headers: {},
        query: {},
      } as any;

      const mockResponse = {
        setHeader: jest.fn(),
        send: jest.fn(),
      } as any;

      await controller.showLoginForm(
        mockRequest,
        mockResponse,
        loginParams.clientId,
        loginParams.redirectUri,
        loginParams.responseType,
        loginParams.scope,
        loginParams.state,
        loginParams.nonce,
      );

      expect(mockResponse.setHeader).toHaveBeenCalledWith(
        'Content-Type',
        'text/html',
      );
      expect(mockResponse.send).toHaveBeenCalled();
      const htmlContent = mockResponse.send.mock.calls[0][0];
      expect(htmlContent).toContain('Sign in to OpenMeet');
      expect(htmlContent).toContain(loginParams.clientId);
    });

    it('should throw BadRequestException for missing required parameters', async () => {
      const mockRequest = {
        cookies: {},
        headers: {},
        query: {},
      } as any;

      const mockResponse = {
        setHeader: jest.fn(),
        send: jest.fn(),
      } as any;

      await expect(
        controller.showLoginForm(
          mockRequest,
          mockResponse,
          '', // missing client_id
          loginParams.redirectUri,
          loginParams.responseType,
          loginParams.scope,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should handle optional state and nonce parameters', async () => {
      const mockRequest = {
        cookies: {},
        headers: {},
        query: {},
      } as any;

      const mockResponse = {
        setHeader: jest.fn(),
        send: jest.fn(),
      } as any;

      await controller.showLoginForm(
        mockRequest,
        mockResponse,
        loginParams.clientId,
        loginParams.redirectUri,
        loginParams.responseType,
        loginParams.scope,
        // no state or nonce
      );

      expect(mockResponse.send).toHaveBeenCalled();
      const htmlContent = mockResponse.send.mock.calls[0][0];
      expect(htmlContent).not.toContain('name="state"');
      expect(htmlContent).not.toContain('name="nonce"');
    });

    describe('session cookie without the tenant cookie', () => {
      let sessionService: Record<string, jest.Mock>;

      beforeEach(() => {
        (controller as any).oidcService = everyLookupFindsAUser(OidcService);
        sessionService = everyLookupFindsAUser(SessionService);
        (controller as any).sessionService = sessionService;
        // Any tenant the flow names is valid, so it would be followed.
        jest
          .spyOn(tenantConfig, 'getTenantConfig')
          .mockReturnValue({ id: 'tenant123' } as any);
      });

      afterEach(() => {
        jest.restoreAllMocks();
      });

      it('should show the sign-in form, not treat the cookie as a sign-in', async () => {
        const mockRequest = {
          cookies: { oidc_session: 'session123' },
          headers: {},
          query: {},
        } as any;
        const mockResponse = {
          setHeader: jest.fn(),
          send: jest.fn(),
          redirect: jest.fn(),
        } as any;

        await controller.showLoginForm(
          mockRequest,
          mockResponse,
          loginParams.clientId,
          loginParams.redirectUri,
          loginParams.responseType,
          loginParams.scope,
          loginParams.state,
          loginParams.nonce,
        );

        expect(sessionService.findBySecureId).not.toHaveBeenCalled();
        expect(mockResponse.redirect).not.toHaveBeenCalled();
        expect(mockResponse.send).toHaveBeenCalledTimes(1);
        expect(mockResponse.send.mock.calls[0][0]).toContain(
          'Sign in to OpenMeet',
        );
      });
    });

    describe('values with special characters', () => {
      // Plain special characters: < > " ' &
      const special = `a<b>"c'&d`;
      const escaped = 'a&lt;b&gt;&quot;c&#39;&amp;d';

      const renderForm = async (overrides: {
        clientId?: string;
        redirectUri?: string;
        responseType?: string;
        scope?: string;
        state?: string;
        nonce?: string;
        loginHint?: string;
      }) => {
        const mockRequest = { cookies: {}, headers: {}, query: {} } as any;
        const mockResponse = { setHeader: jest.fn(), send: jest.fn() } as any;

        await controller.showLoginForm(
          mockRequest,
          mockResponse,
          overrides.clientId ?? loginParams.clientId,
          overrides.redirectUri ?? loginParams.redirectUri,
          overrides.responseType ?? loginParams.responseType,
          overrides.scope ?? loginParams.scope,
          overrides.state ?? loginParams.state,
          overrides.nonce ?? loginParams.nonce,
          overrides.loginHint,
        );

        return mockResponse.send.mock.calls[0][0] as string;
      };

      it.each([
        ['client_id', 'clientId'],
        ['redirect_uri', 'redirectUri'],
        ['response_type', 'responseType'],
        ['scope', 'scope'],
        ['state', 'state'],
        ['nonce', 'nonce'],
      ])('should escape %s in the hidden field', async (name, key) => {
        const html = await renderForm({ [key]: special });

        expect(html).toContain(`name="${name}" value="${escaped}"`);
        expect(html).not.toContain(special);
      });

      it('should escape login_hint in the email field', async () => {
        const html = await renderForm({ loginHint: special });

        expect(html).toContain(`name="email" value="${escaped}"`);
        expect(html).not.toContain(special);
      });

      it('should escape ampersands and quotes so the browser submits the original value back', async () => {
        const html = await renderForm({
          redirectUri: 'https://matrix.example/cb?a=1&b="2"',
          state: 'x&y="z"',
        });

        expect(html).toContain(
          'name="redirect_uri" value="https://matrix.example/cb?a=1&amp;b=&quot;2&quot;"',
        );
        expect(html).toContain('name="state" value="x&amp;y=&quot;z&quot;"');
        expect(html).not.toContain('value="https://matrix.example/cb?a=1&b=');
      });

      it('should escape a login_hint that arrives as an array', async () => {
        // A repeated query parameter (login_hint=a<b&login_hint=c) is parsed
        // into an array rather than a string.
        const html = await renderForm({
          loginHint: ['a<b', 'c"d'] as unknown as string,
        });

        expect(html).toContain('name="email" value="a&lt;b,c&quot;d"');
        expect(html).not.toContain('a<b');
      });

      it('should leave ordinary values unchanged', async () => {
        const html = await renderForm({ loginHint: 'user@example.com' });

        expect(html).toContain('name="email" value="user@example.com"');
        expect(html).toContain('name="scope" value="openid profile email"');
      });
    });
  });

  describe('handleEmailLogin', () => {
    const special = `a<b>"c'&d@example.com`;
    const escaped = 'a&lt;b&gt;&quot;c&#39;&amp;d@example.com';

    const renderNotFound = async (email: string) => {
      mockOidcService.findUserByEmailAcrossTenants.mockResolvedValue(null);
      const mockResponse = {
        setHeader: jest.fn(),
        send: jest.fn(),
        redirect: jest.fn(),
      } as any;

      await controller.handleEmailLogin(
        mockResponse,
        email,
        'matrix_synapse',
        'https://matrix.openmeet.net/_synapse/client/oidc/callback',
        'code',
        'openid profile email',
      );

      return mockResponse.send.mock.calls[0][0] as string;
    };

    it('should escape the submitted email on the not-found page', async () => {
      const html = await renderNotFound(special);

      expect(html).toContain('Email not found');
      expect(html).toContain(`<strong>${escaped}</strong>`);
      expect(html).not.toContain(special);
    });

    it('should leave an ordinary email unchanged on the not-found page', async () => {
      const html = await renderNotFound('nobody@example.com');

      expect(html).toContain('<strong>nobody@example.com</strong>');
    });
  });

  describe('with SINGLE_TENANT_ID set', () => {
    const saved = {
      single: process.env.SINGLE_TENANT_ID,
      tenants: process.env.TENANTS_B64,
    };
    const params = {
      clientId: 'matrix_synapse',
      redirectUri: 'https://matrix.openmeet.net/_synapse/client/oidc/callback',
      responseType: 'code',
      scope: 'openid profile email',
      state: 'test-state',
      nonce: 'test-nonce',
    };
    let mockSessionService: { findBySecureId: jest.Mock };
    let mockJwtService: { verifyAsync: jest.Mock };

    beforeEach(() => {
      process.env.SINGLE_TENANT_ID = 'tenantB';
      process.env.TENANTS_B64 = Buffer.from(
        JSON.stringify([
          { id: 'tenantA', name: 'A', frontendDomain: 'https://a.example' },
          { id: 'tenantB', name: 'B', frontendDomain: 'https://b.example' },
        ]),
      ).toString('base64');
      mockSessionService = {
        findBySecureId: jest.fn().mockResolvedValue({ user: { id: 1 } }),
      };
      mockJwtService = { verifyAsync: jest.fn() };
      (controller as any).sessionService = mockSessionService;
      (controller as any).jwtService = mockJwtService;
      mockOidcService.handleAuthorization.mockReturnValue({
        redirect_url: 'https://matrix.openmeet.net/callback?code=c',
      } as any);
    });

    afterAll(() => {
      if (saved.single === undefined) delete process.env.SINGLE_TENANT_ID;
      else process.env.SINGLE_TENANT_ID = saved.single;
      if (saved.tenants === undefined) delete process.env.TENANTS_B64;
      else process.env.TENANTS_B64 = saved.tenants;
    });

    const authorize = (cookies: Record<string, string>) => {
      const response = { redirect: jest.fn() } as any;
      const request = { query: {}, headers: {}, cookies } as any;
      return controller
        .authorize(
          request,
          response,
          params.clientId,
          params.redirectUri,
          params.responseType,
          params.scope,
          params.state,
          params.nonce,
        )
        .then(() => response);
    };

    const showLoginForm = (
      cookies: Record<string, string>,
      tenantId?: string,
      query: Record<string, string> = {},
    ) => {
      const response = {
        redirect: jest.fn(),
        setHeader: jest.fn(),
        send: jest.fn(),
      } as any;
      const request = { query, headers: {}, cookies } as any;
      return controller
        .showLoginForm(
          request,
          response,
          params.clientId,
          params.redirectUri,
          params.responseType,
          params.scope,
          params.state,
          params.nonce,
          undefined,
          tenantId,
        )
        .then(() => response);
    };

    describe('authorize', () => {
      it('should sign in with a session cookie for the configured tenant', async () => {
        const response = await authorize({
          oidc_session: 'session-1',
          oidc_tenant: 'tenantB',
        });

        expect(mockSessionService.findBySecureId).toHaveBeenCalledWith(
          'session-1',
          'tenantB',
        );
        expect(mockOidcService.handleAuthorization).toHaveBeenCalled();
        expect(response.redirect).toHaveBeenCalledWith(
          'https://matrix.openmeet.net/callback?code=c',
        );
      });

      it('should ignore a session cookie for another tenant and ask the user to sign in', async () => {
        const response = await authorize({
          oidc_session: 'session-1',
          oidc_tenant: 'tenantA',
        });

        expect(mockSessionService.findBySecureId).not.toHaveBeenCalled();
        expect(mockOidcService.handleAuthorization).not.toHaveBeenCalled();
        expect(response.redirect.mock.calls[0][0]).toContain('/api/oidc/login');
      });
    });

    describe('showLoginForm', () => {
      it('should go straight to the configured tenant named by tenant_id', async () => {
        const response = await showLoginForm({}, 'tenantB');

        expect(response.send).not.toHaveBeenCalled();
        expect(response.redirect.mock.calls[0][0]).toContain(
          'tenant_id=tenantB',
        );
      });

      it('should show the email form when tenant_id names another tenant, as for an unknown one', async () => {
        const unknown = await showLoginForm({}, 'no-such-tenant');
        const other = await showLoginForm({}, 'tenantA');

        for (const response of [unknown, other]) {
          expect(response.redirect).not.toHaveBeenCalled();
          expect(response.send.mock.calls[0][0]).toContain(
            'Sign in to OpenMeet',
          );
        }
      });

      it('should ignore a session cookie for another tenant', async () => {
        const response = await showLoginForm({
          oidc_session: 'session-1',
          oidc_tenant: 'tenantA',
        });

        expect(mockSessionService.findBySecureId).not.toHaveBeenCalled();
        expect(response.redirect).not.toHaveBeenCalled();
        expect(response.send.mock.calls[0][0]).toContain('Sign in to OpenMeet');
      });
    });
  });
});
