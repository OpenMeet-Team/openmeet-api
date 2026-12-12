/**
 * Switch for "records win": when an event publish hits a swapRecord conflict
 * (the PDS record changed since our merge base), fetch the record and apply
 * it to the native row instead of dropping one side.
 *
 * Read at call time (not module load) so a config change takes effect on the
 * next call. Default off; only the exact value 'true' turns it on.
 */
export const ATPROTO_RECORDS_WIN_ENV = 'ATPROTO_RECORDS_WIN';

export function isAtprotoRecordsWinEnabled(): boolean {
  return process.env[ATPROTO_RECORDS_WIN_ENV] === 'true';
}
