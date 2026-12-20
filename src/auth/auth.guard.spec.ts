// api/src/auth/tests/auth.guard.spec.ts
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JsonWebTokenError, TokenExpiredError } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { JWTAuthGuard } from './auth.guard';
import { AuthGuard } from '@nestjs/passport';

describe('JWTAuthGuard', () => {
  let guard: JWTAuthGuard;
  let reflector: Reflector;

  const mockContext = {
    switchToHttp: () => ({
      getRequest: () => ({
        headers: {},
        user: null,
      }),
    }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as ExecutionContext;

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        JWTAuthGuard,
        {
          provide: Reflector,
          useValue: {
            getAllAndOverride: jest.fn(),
          },
        },
      ],
    }).compile();

    guard = moduleRef.get<JWTAuthGuard>(JWTAuthGuard);
    reflector = moduleRef.get<Reflector>(Reflector);
  });

  describe('canActivate', () => {
    it('should return true for public routes', async () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);

      const result = await guard.canActivate(mockContext);

      expect(result).toBe(true);
    });

    it('should pass through authentication result for protected routes', async () => {
      const contextWithAuth = {
        ...mockContext,
        switchToHttp: () => ({
          getRequest: () => ({
            headers: { authorization: 'Bearer token' },
            user: null,
          }),
        }),
      } as ExecutionContext;

      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);
      jest
        .spyOn(AuthGuard('jwt').prototype, 'canActivate')
        .mockResolvedValue(true);

      const result = await guard.canActivate(contextWithAuth);
      expect(result).toBe(true);
    });

    it('should handle token expiration for protected routes', async () => {
      const contextWithAuth = {
        ...mockContext,
        switchToHttp: () => ({
          getRequest: () => ({
            headers: { authorization: 'Bearer expired-token' },
            user: null,
          }),
        }),
      } as ExecutionContext;

      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);
      jest
        .spyOn(AuthGuard('jwt').prototype, 'canActivate')
        .mockRejectedValue(new TokenExpiredError('jwt expired', new Date()));

      await expect(guard.canActivate(contextWithAuth)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('should attempt token validation when auth header exists, for public route', async () => {
      const contextWithAuth = {
        ...mockContext,
        switchToHttp: () => ({
          getRequest: () => ({
            headers: { authorization: 'Bearer token' },
            user: null,
          }),
        }),
      } as ExecutionContext;

      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true); // mocking public route

      // Mock the parent class's canActivate
      const superCanActivateSpy = jest
        .spyOn(AuthGuard('jwt').prototype, 'canActivate')
        .mockResolvedValue(true);

      await guard.canActivate(contextWithAuth);

      expect(superCanActivateSpy).toHaveBeenCalled();
    });

    it('should clear auth header and throw when token is expired on public route', async () => {
      const request = {
        headers: { authorization: 'Bearer expired-token' },
        user: null,
      };
      const contextWithExpiredToken = {
        ...mockContext,
        switchToHttp: () => ({
          getRequest: () => request,
        }),
      } as ExecutionContext;

      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true); // public route

      // Mock the parent class's canActivate method
      jest
        .spyOn(AuthGuard('jwt').prototype, 'canActivate')
        .mockRejectedValueOnce(
          new TokenExpiredError('jwt expired', new Date()),
        );

      await expect(guard.canActivate(contextWithExpiredToken)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(request.headers.authorization).toBeUndefined();
    });

    it('should skip token validation when no auth header exists on public route', async () => {
      const contextWithoutAuth = {
        ...mockContext,
        switchToHttp: () => ({
          getRequest: () => ({
            headers: {},
            user: null,
          }),
        }),
      } as ExecutionContext;

      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);
      const superCanActivateSpy = jest.spyOn(
        AuthGuard('jwt').prototype,
        'canActivate',
      );

      const result = await guard.canActivate(contextWithoutAuth);

      expect(result).toBe(true);
      expect(superCanActivateSpy).not.toHaveBeenCalled();
    });
  });

  describe('handleRequest', () => {
    it('should allow null user for public routes', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);

      const request = mockContext.switchToHttp().getRequest();

      const result = guard.handleRequest(null, null, null, mockContext);

      expect(result).toBeNull();
      expect(request.user).toBeNull();
    });

    it('should throw on expired token for protected routes', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);

      const tokenError = new TokenExpiredError('jwt expired', new Date());

      expect(() =>
        guard.handleRequest(null, null, tokenError, mockContext),
      ).toThrow(UnauthorizedException);
    });

    it('should throw on missing user for protected routes', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);

      expect(() => guard.handleRequest(null, null, null, mockContext)).toThrow(
        UnauthorizedException,
      );
    });

    // passport-jwt reports a bad or expired token as fail, which reaches
    // handleRequest as (null, false, info), not as an error. @nestjs/passport
    // stores the return value in request.user, so it must be null, not false.
    it.each([
      ['an invalid token', new JsonWebTokenError('invalid signature')],
      ['an expired token', new TokenExpiredError('jwt expired', new Date())],
      ['no bearer token', new Error('No auth token')],
    ])(
      'should return null, never false, for public routes with %s',
      (_name, info) => {
        const request = {
          headers: { authorization: 'Bearer bad-token' },
          user: undefined as unknown,
        };
        const context = {
          ...mockContext,
          switchToHttp: () => ({
            getRequest: () => request,
          }),
        } as ExecutionContext;

        jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);

        const result = guard.handleRequest(null, false, info, context);

        expect(result).toBeNull();
        expect(request.user).toBeNull();
      },
    );

    it.each([
      ['an invalid token', new JsonWebTokenError('invalid signature')],
      ['an expired token', new TokenExpiredError('jwt expired', new Date())],
    ])(
      'should throw for protected routes with %s as passport reports it',
      (_name, info) => {
        jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);

        expect(() =>
          guard.handleRequest(null, false, info, mockContext),
        ).toThrow(UnauthorizedException);
      },
    );

    // An error from the strategy itself (validate() throws, e.g. a payload
    // with no user id) arrives as err.
    it('should clear auth and return null for public routes when the strategy errors', () => {
      const request = {
        headers: { authorization: 'Bearer invalid-token' },
        user: null,
      };
      const contextWithInvalidToken = {
        ...mockContext,
        switchToHttp: () => ({
          getRequest: () => request,
        }),
      } as ExecutionContext;

      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);

      const result = guard.handleRequest(
        new Error(),
        null,
        null,
        contextWithInvalidToken,
      );

      expect(result).toBeNull();
      expect(request.headers.authorization).toBeUndefined();
      expect(request.user).toBeNull();
    });

    it('should preserve valid token and user for public routes', () => {
      const user = { id: 1 };
      const request = {
        headers: { authorization: 'Bearer valid-token' },
        user: null,
      };
      const contextWithValidToken = {
        ...mockContext,
        switchToHttp: () => ({
          getRequest: () => request,
        }),
      } as ExecutionContext;

      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);

      const result = guard.handleRequest(
        null,
        user,
        null,
        contextWithValidToken,
      );

      expect(result).toBe(user);
      expect(request.headers.authorization).toBe('Bearer valid-token');
      expect(request.user).toBe(user);
    });
  });
});
