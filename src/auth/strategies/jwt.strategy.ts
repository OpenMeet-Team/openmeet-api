import { ExtractJwt, Strategy } from 'passport-jwt';
import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { OrNeverType } from '../../utils/types/or-never.type';
import { JwtPayloadType } from './types/jwt-payload.type';
import { AllConfigType } from '../../config/config.type';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  private readonly logger = new Logger(JwtStrategy.name);

  constructor(configService: ConfigService<AllConfigType>) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: configService.get('auth.secret', { infer: true }) as string,
      passReqToCallback: true,
    });
  }

  // Why we don't check if the user exists in the database:
  // https://github.com/brocoders/nestjs-boilerplate/blob/main/docs/auth.md#about-jwt-strategy
  public validate(
    request: { tenantId?: string },
    payload: JwtPayloadType,
  ): OrNeverType<JwtPayloadType> {
    if (!payload.id) {
      throw new UnauthorizedException('JWT payload missing user ID');
    }

    // Every tenant's tokens are signed with the same secret, and user ids
    // repeat across tenants, so a token counts only in the tenant it was issued
    // for. TenantGuard, which is global and runs first, sets request.tenantId.
    if (!payload.tenantId || payload.tenantId !== request.tenantId) {
      this.logger.warn(
        `Refused a session token: issued for tenant ${payload.tenantId}, request is for tenant ${request.tenantId}`,
      );
      throw new UnauthorizedException('Invalid token');
    }

    return payload;
  }
}
