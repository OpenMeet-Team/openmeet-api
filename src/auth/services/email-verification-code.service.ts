import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ThrottlerException } from '@nestjs/throttler';
import crypto from 'crypto';
import { ElastiCacheService } from '../../elasticache/elasticache.service';
import { AllConfigType } from '../../config/config.type';
import { EMAIL_CODE_LIMITS } from '../config/rate-limits.config';

export interface EmailVerificationData {
  userId: number;
  tenantId: string;
  email: string;
  createdAt: number;
}

/** What is stored under a code */
interface StoredCode extends EmailVerificationData {
  /** Hash of the flow id the code was sent to; absent on older codes */
  flow?: string;
}

/** What a flow knows about the code it was sent: kept under the flow's hash */
interface FlowRecord {
  code: string;
  userId: number;
  tenantId: string;
  email: string;
  createdAt: number;
}

export interface IssuedCode {
  code: string;
  /** Goes back to the client that asked; it sends it with the code */
  flowId: string;
}

export interface ValidateCodeOptions {
  /** The flow id the client was given with the code, if it sent one */
  flowId?: string;
  tenantId?: string;
}

interface CountLimit {
  limit: number;
  ttlSeconds: number;
}

/** 32 random bytes, base64url: what issueCode hands out */
const FLOW_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const sha256 = (value: string) =>
  crypto.createHash('sha256').update(value).digest('base64url');

/** Equal-time compare of two strings of any length */
const sameString = (a: string, b: string) =>
  crypto.timingSafeEqual(
    crypto.createHash('sha256').update(a).digest(),
    crypto.createHash('sha256').update(b).digest(),
  );

/**
 * Emailed sign-in codes.
 *
 * Each code is sent to a flow: the request (and so the browser) that asked
 * for it gets a flow id back, and sends it with the code. Wrong tries are
 * counted per flow, and after triesPerFlow wrong tries the code is dead.
 * Someone who knows only the address has no flow id: they can't use up the
 * owner's tries, and asking for a code of their own doesn't cancel the
 * owner's. Codes sent per address are capped, against mailbox flooding; the
 * cap refuses new codes, never one already sent.
 *
 * Clients from before flow ids send the code without one. They still work,
 * with a per-address try limit of their own, which a stranger can use up as
 * before; it doesn't touch clients that send their flow id.
 *
 * Redis keys hold hashes of flow ids and addresses, never the values: a flow
 * id is what lets its holder try the code.
 */
@Injectable()
export class EmailVerificationCodeService {
  private readonly logger = new Logger(EmailVerificationCodeService.name);
  private readonly codeExpirySeconds: number;
  private readonly codeLength: number;
  private readonly maxCollisionRetries: number;
  private readonly limits: {
    triesPerFlow: number;
    sendsPerEmail: CountLimit;
    legacyTriesPerEmail: CountLimit;
  } = EMAIL_CODE_LIMITS;

  constructor(
    private readonly elastiCacheService: ElastiCacheService,
    private readonly configService: ConfigService<AllConfigType>,
  ) {
    const config = this.configService.get('auth.emailVerification', {
      infer: true,
    });

    // Get values from config (which handles env vars and defaults)
    this.codeExpirySeconds = config?.expirySeconds ?? 10 * 60; // Default 10 minutes
    this.codeLength = config?.codeLength ?? 6; // Default 6 digits
    this.maxCollisionRetries = config?.maxCollisionRetries ?? 5; // Default 5 retries

    this.logger.log(
      `Email verification configured: ${this.codeLength}-digit codes, ${this.codeExpirySeconds}s expiry (${Math.floor(this.codeExpirySeconds / 60)} minutes), ${this.maxCollisionRetries} max retries`,
    );
  }

  /**
   * Make a code for this user and address, in a flow.
   * @param flowId - The flow id the client got with an earlier code, if any.
   *   If it names a live flow for the same user, tenant and address, the new
   *   code replaces that flow's code and its tries start again. Otherwise the
   *   code gets a new flow.
   * @throws ThrottlerException (429) when the address has had too many codes
   */
  async issueCode(
    userId: number,
    tenantId: string,
    email: string,
    flowId?: string,
  ): Promise<IssuedCode> {
    const address = email.toLowerCase();
    await this.countSend(tenantId, address);

    const own = await this.ownFlow(flowId, userId, tenantId, address);
    let flow: { id: string; hash: string };
    if (own) {
      await this.retireCode(own.record.code, own.hash);
      flow = own;
    } else {
      const newFlowId = crypto.randomBytes(32).toString('base64url');
      flow = { id: newFlowId, hash: sha256(newFlowId) };
    }

    const createdAt = Date.now();
    const code = await this.storeNewCode({
      userId,
      tenantId,
      email: address,
      createdAt,
      flow: flow.hash,
    });

    const record: FlowRecord = {
      code,
      userId,
      tenantId,
      email: address,
      createdAt,
    };
    await this.elastiCacheService.set(
      this.flowKey(flow.hash),
      record,
      this.codeExpirySeconds,
    );
    await this.elastiCacheService.del(this.flowTriesKey(flow.hash));

    this.logger.log(
      `Generated email verification code for user ${userId}, tenant ${tenantId}`,
    );
    return { code, flowId: flow.id };
  }

  /**
   * Check and use up a code.
   * @param code - The code from the email
   * @param email - The address it was sent to
   * @param options.flowId - The flow id sent with the code. Without one, the
   *   per-address limit for older clients applies.
   * @returns The code's data if it is right, null otherwise
   * @throws ThrottlerException (429) when a client without a flow id has
   *   made too many tries for this address
   */
  async validateCode(
    code: string,
    email: string,
    options: ValidateCodeOptions = {},
  ): Promise<EmailVerificationData | null> {
    // Validate code format (must match configured length)
    const codeRegex = new RegExp(`^\\d{${this.codeLength}}$`);
    if (!codeRegex.test(code)) {
      this.logger.debug('Invalid email verification code format');
      return null;
    }

    try {
      if (options.flowId !== undefined) {
        return await this.validateInFlow(
          code,
          email.toLowerCase(),
          options.flowId,
          options.tenantId,
        );
      }
      return await this.validateWithoutFlow(
        code,
        email.toLowerCase(),
        options.tenantId,
      );
    } catch (error) {
      if (error instanceof ThrottlerException) throw error;
      this.logger.error(
        `Error validating email verification code: ${error.message}`,
      );
      return null;
    }
  }

  /**
   * Get expiry time in minutes
   */
  getExpiryMinutes(): number {
    return Math.floor(this.codeExpirySeconds / 60);
  }

  private async validateInFlow(
    code: string,
    email: string,
    flowId: string,
    tenantId: string | undefined,
  ): Promise<EmailVerificationData | null> {
    if (!FLOW_ID_PATTERN.test(flowId)) {
      this.logger.debug('Malformed email verification flow id');
      return null;
    }

    const hash = sha256(flowId);
    const record = await this.elastiCacheService.get<FlowRecord>(
      this.flowKey(hash),
    );
    if (!record || (tenantId !== undefined && record.tenantId !== tenantId)) {
      this.logger.debug('Email verification flow not found or expired');
      return null;
    }

    // Count the try before checking it, so tries sent at the same moment
    // all count.
    const tries = await this.elastiCacheService.incrWithTtl(
      this.flowTriesKey(hash),
      this.codeExpirySeconds,
    );
    if (tries === null) {
      // Can't count, so don't check: a guess limit that fails open isn't one
      return null;
    }
    if (tries > this.limits.triesPerFlow) {
      await this.endFlow(hash, record.code);
      return null;
    }

    const emailMatches = sameString(record.email, email);
    const codeMatches = sameString(record.code, code);
    if (!emailMatches || !codeMatches) {
      if (tries >= this.limits.triesPerFlow) {
        this.logger.log(
          `Email verification code for user ${record.userId} ended after ${tries} wrong tries`,
        );
        await this.endFlow(hash, record.code);
      }
      this.logger.debug('Email verification code validation failed');
      return null;
    }

    const codeKey = this.getRedisKey(code);
    const data = await this.elastiCacheService.get<StoredCode>(codeKey);
    if (!data || data.flow !== hash || this.isExpired(data)) {
      this.logger.debug(`Email verification code not found or expired`);
      return null;
    }

    // Only the request whose delete removed the code succeeds, so a code is
    // accepted once even when two requests send it at the same moment.
    if ((await this.elastiCacheService.delCount(codeKey)) !== 1) {
      this.logger.debug('Email verification code was not removed');
      return null;
    }
    await this.elastiCacheService.del(this.flowKey(hash));
    await this.elastiCacheService.del(this.flowTriesKey(hash));

    this.logger.log(
      `Email verification code validated and consumed for user ${data.userId}`,
    );
    return this.publicData(data);
  }

  private async validateWithoutFlow(
    code: string,
    email: string,
    tenantId: string | undefined,
  ): Promise<EmailVerificationData | null> {
    const { limit, ttlSeconds } = this.limits.legacyTriesPerEmail;
    const tries = await this.elastiCacheService.incrWithTtl(
      this.legacyTriesKey(tenantId, email),
      ttlSeconds,
    );
    if (tries === null) {
      return null;
    }
    if (tries > limit) {
      throw new ThrottlerException(
        'Too many attempts for this email. Please ask for a new code and try again.',
      );
    }

    const key = this.getRedisKey(code);
    const data = await this.elastiCacheService.get<StoredCode>(key);

    if (!data) {
      this.logger.debug(`Email verification code not found or expired`);
      return null;
    }

    // Security check: email must match (constant-time comparison)
    if (!sameString(data.email.toLowerCase(), email)) {
      this.logger.debug('Email verification code validation failed');
      return null;
    }

    // Check if expired (redundant with Redis TTL, but good for logging)
    if (this.isExpired(data)) {
      this.logger.warn(
        `Email verification code expired for user ${data.userId}`,
      );
      await this.elastiCacheService.del(key);
      return null;
    }

    // Use the code up. Only the request whose delete removed it succeeds,
    // so a code is accepted once even when two requests send it at the
    // same moment. A code that failed the email check above stays for its
    // owner.
    const removed = await this.elastiCacheService.delCount(key);
    if (removed !== 1) {
      this.logger.debug('Email verification code was not removed');
      return null;
    }
    if (data.flow) {
      await this.elastiCacheService.del(this.flowKey(data.flow));
      await this.elastiCacheService.del(this.flowTriesKey(data.flow));
    }

    this.logger.log(
      `Email verification code validated and consumed for user ${data.userId}`,
    );

    return this.publicData(data);
  }

  /** Refuse a new code once the address has had sendsPerEmail of them */
  private async countSend(tenantId: string, email: string): Promise<void> {
    const { limit, ttlSeconds } = this.limits.sendsPerEmail;
    const sent = await this.elastiCacheService.incrWithTtl(
      `email_verification_sent:${tenantId}:${sha256(email)}`,
      ttlSeconds,
    );
    // When Redis can't count, it can't store the code either: let the
    // store fail rather than refuse here.
    if (sent !== null && sent > limit) {
      this.logger.warn(
        `Email verification send limit reached for an address (tenant ${tenantId})`,
      );
      throw new ThrottlerException(
        `Too many codes sent to this email. Please try again in ${Math.ceil(ttlSeconds / 60)} minutes.`,
      );
    }
  }

  /** The live flow this id names, if it belongs to this user and address */
  private async ownFlow(
    flowId: string | undefined,
    userId: number,
    tenantId: string,
    email: string,
  ): Promise<{ id: string; hash: string; record: FlowRecord } | null> {
    if (!flowId || !FLOW_ID_PATTERN.test(flowId)) return null;
    const hash = sha256(flowId);
    const record = await this.elastiCacheService.get<FlowRecord>(
      this.flowKey(hash),
    );
    if (
      !record ||
      record.userId !== userId ||
      record.tenantId !== tenantId ||
      record.email !== email
    ) {
      return null;
    }
    return { id: flowId, hash, record };
  }

  private async storeNewCode(data: StoredCode): Promise<string> {
    for (let attempt = 1; attempt <= this.maxCollisionRetries; attempt++) {
      const code = this.generateNumericCode(this.codeLength);
      const key = this.getRedisKey(code);

      if (!(await this.elastiCacheService.get(key))) {
        await this.elastiCacheService.set(key, data, this.codeExpirySeconds);
        return code;
      }

      this.logger.warn(
        `Email code collision detected (attempt ${attempt}/${this.maxCollisionRetries})`,
      );
    }

    throw new Error(
      'Failed to generate unique email verification code after maximum retries',
    );
  }

  /** Delete a flow, and its code if the code still belongs to it */
  private async endFlow(hash: string, code: string): Promise<void> {
    await this.retireCode(code, hash);
    await this.elastiCacheService.del(this.flowKey(hash));
    await this.elastiCacheService.del(this.flowTriesKey(hash));
  }

  /** Delete a code, only if it was sent to this flow */
  private async retireCode(code: string, hash: string): Promise<void> {
    const key = this.getRedisKey(code);
    const data = await this.elastiCacheService.get<StoredCode>(key);
    if (data?.flow === hash) {
      await this.elastiCacheService.del(key);
    }
  }

  private publicData({
    userId,
    tenantId,
    email,
    createdAt,
  }: StoredCode): EmailVerificationData {
    return { userId, tenantId, email, createdAt };
  }

  private isExpired(data: EmailVerificationData): boolean {
    return Date.now() - data.createdAt > this.codeExpirySeconds * 1000;
  }

  /**
   * Get Redis key for email verification code
   */
  private getRedisKey(code: string): string {
    return `email_verification:${code}`;
  }

  private flowKey(hash: string): string {
    return `email_verification_flow:${hash}`;
  }

  private flowTriesKey(hash: string): string {
    return `email_verification_flow_tries:${hash}`;
  }

  private legacyTriesKey(tenantId: string | undefined, email: string): string {
    return `email_verification_legacy_tries:${tenantId ?? '-'}:${sha256(email)}`;
  }

  /**
   * Generate a cryptographically secure random numeric code of specified length
   */
  private generateNumericCode(length: number): string {
    const min = Math.pow(10, length - 1);
    const max = Math.pow(10, length) - 1;
    const range = max - min + 1;

    // Use cryptographically secure random number generation
    const randomValue = crypto.randomInt(range);
    const code = min + randomValue;

    return code.toString().padStart(length, '0');
  }
}
