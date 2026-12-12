/**
 * A record read back from its owner's repo (com.atproto.repo.getRecord).
 */
export interface FetchedRecord {
  /** at:// URI of the record */
  uri: string;
  /** CID of the record version that was read */
  cid: string;
  /** The record itself */
  value: Record<string, unknown>;
}

export type RecordFetchFailureReason =
  | 'no_session'
  | 'not_found'
  | 'bad_uri'
  | 'fetch_failed';

/**
 * Thrown when a record cannot be read back. `reason` is a fixed code, safe to
 * use as a metric label.
 */
export class RecordFetchError extends Error {
  constructor(
    message: string,
    public readonly reason: RecordFetchFailureReason,
  ) {
    super(message);
    this.name = 'RecordFetchError';
  }
}
