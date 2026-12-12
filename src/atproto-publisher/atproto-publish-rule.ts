import { Repository } from 'typeorm';
import { EventVisibility, GroupVisibility } from '../core/constants/constant';

/**
 * Publish rule v2 (switch `ATPROTO_PUBLISH_RULE_V2`, default off).
 *
 * With the switch on, an event goes out as an AT Protocol record only if, on
 * top of the existing rule (public, published/cancelled, native):
 * - it is not members-only (`requireGroupMembership`), and
 * - it has no group, or its group is public.
 *
 * An event that already has a record and is no longer eligible for one of
 * those reasons (or because its visibility is no longer public) is
 * unpublished: the record is deleted and the atproto fields are cleared.
 *
 * The switch is read at call time so a config change needs no code reload.
 */
export const PUBLISH_RULE_V2_ENV = 'ATPROTO_PUBLISH_RULE_V2';

export function isPublishRuleV2Enabled(): boolean {
  return process.env[PUBLISH_RULE_V2_ENV] === 'true';
}

/**
 * Why an event fails the v2 rule.
 * - visibility: event visibility is not public
 * - members_only: requireGroupMembership is set
 * - group_not_public: the event's group is unlisted or private
 * - group_unknown: the event has a group we could not load (fail closed)
 */
export type PublishRuleRejection =
  | 'visibility'
  | 'members_only'
  | 'group_not_public'
  | 'group_unknown';

/** Reasons for which an already-published event is taken down. */
export const UNPUBLISH_REASONS: ReadonlySet<PublishRuleRejection> = new Set([
  'visibility',
  'members_only',
  'group_not_public',
]);

/** The group as far as the rule needs it: null = no group; 'unknown' = could not load. */
export type RuleGroup = { visibility: GroupVisibility | string } | null;

/**
 * The privacy part of the v2 rule, as a pure function so the publisher and
 * the one-off script agree. Status and sourceType stay with the existing rule.
 */
export function publishRuleV2Rejection(
  event: {
    visibility: EventVisibility | string;
    requireGroupMembership?: boolean | null;
  },
  group: RuleGroup | 'unknown',
): PublishRuleRejection | null {
  if (event.visibility !== EventVisibility.Public) {
    return 'visibility';
  }
  if (event.requireGroupMembership === true) {
    return 'members_only';
  }
  if (group === 'unknown') {
    return 'group_unknown';
  }
  if (group !== null && group.visibility !== GroupVisibility.Public) {
    return 'group_not_public';
  }
  return null;
}

/**
 * Clear AT Protocol fields on an event or attendee row after its record has
 * been deleted. Clearing atprotoUri is what stops the sync scheduler from
 * re-selecting the event.
 */
export async function clearAtprotoFields<T extends object>(
  repo: Repository<T>,
  id: number,
  fields: string[],
): Promise<void> {
  const set: Record<string, null> = {};
  for (const field of fields) {
    set[field] = null;
  }
  await repo
    .createQueryBuilder()
    .update(repo.target)
    .set(set as any)
    .where('id = :id', { id })
    .execute();
}

export const EVENT_ATPROTO_FIELDS = [
  'atprotoUri',
  'atprotoRkey',
  'atprotoCid',
  'atprotoRecord',
  'atprotoSyncedAt',
];

export const ATTENDEE_ATPROTO_FIELDS = [
  'atprotoUri',
  'atprotoRkey',
  'atprotoSyncedAt',
];

/** Parse at://did/collection/rkey; null if malformed. */
export function parseAtUri(
  uri: string | null | undefined,
): { did: string; collection: string; rkey: string } | null {
  if (!uri || !uri.startsWith('at://')) return null;
  const parts = uri.slice('at://'.length).split('/');
  if (parts.length !== 3 || parts.some((p) => !p)) return null;
  return { did: parts[0], collection: parts[1], rkey: parts[2] };
}

export const ATPROTO_UNPUBLISH_METRIC = 'atproto_unpublish_total';
