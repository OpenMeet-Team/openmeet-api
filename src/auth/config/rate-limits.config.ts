/**
 * Rate limiting configuration for authentication endpoints
 *
 * These limits are applied per-IP, per-email, per-resource, or composite
 * to prevent abuse while maintaining good UX.
 *
 * Limits are set conservatively for production, higher for development.
 */

const isProduction = process.env.NODE_ENV === 'production';

/**
 * Quick RSVP rate limits
 * Applied to /auth/quick-rsvp endpoint
 */
export const QUICK_RSVP_RATE_LIMITS = {
  /** Per-IP limit: prevents mass signups from single IP */
  perIp: {
    limit: isProduction ? 3 : 10000,
    ttl: 60000, // 1 minute
  },
  /** Per-email limit: prevents spam to single email address */
  perEmail: {
    limit: isProduction ? 5 : 10000,
    ttl: 3600000, // 1 hour
  },
  /** Per-event limit: prevents mass fake RSVPs to single event */
  perEvent: {
    limit: isProduction ? 100 : 10000,
    ttl: 3600000, // 1 hour
  },
  /** Composite email+event: prevents repeated RSVP attempts */
  composite: {
    limit: isProduction ? 3 : 10000,
    ttl: 3600000, // 1 hour
  },
} as const;

/**
 * Email verification code rate limits
 * Applied to /auth/verify-email-code endpoint
 */
export const EMAIL_VERIFICATION_RATE_LIMITS = {
  /** Per-IP limit: prevents brute force code guessing */
  perIp: {
    limit: isProduction ? 5 : 10000,
    ttl: 60000, // 1 minute
  },
  // No per-email limit here: anyone who knows an address could use it up and
  // lock the owner out. Wrong tries are counted per flow instead
  // (EMAIL_CODE_LIMITS).
  /** Composite email+code: prevents brute force specific combinations */
  composite: {
    limit: isProduction ? 5 : 10000,
    ttl: 3600000, // 1 hour
  },
} as const;

/**
 * Login code request rate limits
 * Applied to /auth/request-login-code endpoint
 */
export const REQUEST_LOGIN_CODE_RATE_LIMITS = {
  /** Per-IP limit: prevents mass code requests */
  perIp: {
    limit: isProduction ? 3 : 10000,
    ttl: 60000, // 1 minute
  },
  // Codes sent per address are capped where they are issued, for every route
  // that sends one (EMAIL_CODE_LIMITS.sendsPerEmail).
} as const;

/**
 * Emailed sign-in codes, enforced in EmailVerificationCodeService.
 *
 * Each code belongs to the flow (the browser) that asked for it. A stranger
 * who knows only the address can't use up the owner's tries or cancel the
 * owner's code; the most they can do is ask for codes of their own, and each
 * of those sends the owner an email. So the most guesses at one address in an
 * hour is sendsPerEmail x triesPerFlow, plus legacyTriesPerEmail.
 */
export const EMAIL_CODE_LIMITS = {
  /** Wrong tries a flow gets before its code is dead (every environment) */
  triesPerFlow: 5,
  /**
   * Codes sent to one address: only against flooding a mailbox. Refuses new
   * codes; a code already sent keeps working.
   */
  sendsPerEmail: {
    limit: isProduction ? 10 : 10000,
    ttlSeconds: 3600,
  },
  /**
   * Tries from clients that send no flow id (released before flow ids).
   * Counted per address, so a stranger can still lock those clients out, as
   * before; a client that sends its flow id isn't affected.
   */
  legacyTriesPerEmail: {
    limit: isProduction ? 10 : 10000,
    ttlSeconds: 3600,
  },
} as const;

/**
 * Login link rate limits
 * Applied to /auth/create-login-link and /auth/exchange-login-link endpoints
 */
export const LOGIN_LINK_RATE_LIMITS = {
  /** Per-IP limit for creating login links */
  createPerIp: { limit: isProduction ? 10 : 10000, ttl: 60000 },
  /** Per-IP limit for exchanging login links */
  exchangePerIp: { limit: isProduction ? 10 : 10000, ttl: 60000 },
} as const;
