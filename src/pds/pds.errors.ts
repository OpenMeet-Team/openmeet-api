/**
 * Error thrown when a PDS API call fails.
 *
 * Contains the HTTP status code and AT Protocol error code if available.
 */
export class PdsApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number,
    public readonly atError?: string,
  ) {
    super(message);
    this.name = 'PdsApiError';
  }
}

/**
 * Error thrown when credential decryption fails.
 *
 * This can occur when:
 * - The key version is unknown
 * - KEY_2 is required but not configured
 * - The ciphertext is corrupted or tampered with
 */
export class PdsCredentialDecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdsCredentialDecryptionError';
  }
}

/**
 * Error thrown when PDS session operations fail.
 *
 * This can occur when:
 * - The PDS is unavailable
 * - Credentials are invalid or expired
 * - Session restoration fails
 */
export class PdsSessionError extends Error {
  constructor(
    message: string,
    public readonly cause?: string,
    public readonly isRecoverable: boolean = true,
  ) {
    super(message);
    this.name = 'PdsSessionError';
  }
}

/**
 * Error thrown when a session cannot be obtained for an AT Protocol identity.
 *
 * This specifically indicates that the user needs to re-link their account
 * via OAuth. Common scenarios:
 * - Orphan account: User took ownership of custodial account but no OAuth session exists
 * - OAuth session expired: User's OAuth session in Redis has expired and needs refresh
 *
 * The `needsOAuthLink` flag indicates the user should be prompted to
 * re-authenticate via the AT Protocol OAuth flow.
 */
export class SessionUnavailableError extends Error {
  constructor(
    message: string,
    public readonly needsOAuthLink: boolean = true,
    public readonly did?: string,
  ) {
    super(message);
    this.name = 'SessionUnavailableError';
  }
}

/**
 * The XRPC errors the PDS gives on createSession when it refuses the
 * password itself: 'AuthenticationRequired' (wrong password; the same answer
 * as an unknown account) and 'AuthFactorTokenRequired' (the password is
 * right, but the account now needs an emailed sign-in code).
 */
const REFUSED_PASSWORD_ERRORS: ReadonlySet<string> = new Set([
  'AuthenticationRequired',
  'AuthFactorTokenRequired',
]);

/**
 * Whether a createSession failure means the stored password no longer opens
 * the account. Passing failures never count: no response, 5xx, 429, a bare
 * 401 without an XRPC error name (not the PDS's own answer), and
 * 'AccountTakedown' (signing in again would not help).
 */
export function isStoredPasswordRefused(error: unknown): boolean {
  return (
    error instanceof PdsApiError &&
    error.statusCode === 401 &&
    typeof error.atError === 'string' &&
    REFUSED_PASSWORD_ERRORS.has(error.atError)
  );
}
