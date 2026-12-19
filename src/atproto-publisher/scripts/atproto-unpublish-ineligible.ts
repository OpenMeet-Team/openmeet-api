import { AppDataSource } from '../../database/data-source';
import {
  PUBLISH_RULE_V2_ENV,
  PublishRuleRejection,
  RuleGroup,
  UNPUBLISH_REASONS,
  isPublishRuleV2Enabled,
  publishRuleV2Rejection,
} from '../atproto-publish-rule';

/**
 * One-off list (and take-down) of native events that still have a public
 * AT Protocol record but fail publish rule v2 (non-public, members-only, or in
 * a non-public group).
 *
 *   --tenant=<id>   required
 *   (default)       dry run: read-only transaction, prints the list, changes nothing
 *   --execute       marks the listed events as pending sync, so the sync
 *                   scheduler (running with ATPROTO_PUBLISH_RULE_V2=true) takes
 *                   their records down through the publisher's unpublish path
 *                   within ~5 minutes. Refuses to run unless that switch is on
 *                   in this process's environment.
 *   --limit=<n>     with --execute: mark at most n events (for a first run)
 *
 * The take-down never goes through the normal event delete path: OpenMeet
 * events are not deleted or cancelled and no email is sent. Only records are
 * removed, and only where their delete echo can't change OpenMeet data.
 *
 * Prod (inside an api pod): node dist/atproto-publisher/scripts/atproto-unpublish-ineligible.js --tenant=<id>
 * Local: npm run atproto:unpublish-ineligible -- --tenant=<id>
 *
 * Output holds event slugs and titles and counts only: no names, emails,
 * handles or DIDs of people.
 */

export interface CandidateRow {
  id: number;
  slug: string;
  name: string;
  visibility: string;
  requireGroupMembership: boolean | null;
  groupId: number | null;
  groupVisibility: string | null;
  ownerIsCustodial: boolean | null;
  rsvpRecords: number;
  rsvpEchoRisk: number;
  eventEchoRisk: boolean;
}

export type OwnerKind = 'held' | 'own_server' | 'none';

export interface Candidate extends CandidateRow {
  reason: PublishRuleRejection;
  ownerKind: OwnerKind;
}

/**
 * Native events with a record whose privacy columns may fail rule v2. The
 * exact rule is applied in TypeScript (classifyCandidates) with the same
 * function the publisher uses; this query only narrows the rows.
 *
 * rsvpEchoRisk / eventEchoRisk mirror the publisher's echo guards: a record
 * whose delete, echoed back by the firehose, would cancel OpenMeet RSVPs or
 * remove an imported row is kept.
 */
export const CANDIDATES_SQL = `
SELECT
  e.id,
  e.slug,
  e.name,
  e.visibility,
  e."requireGroupMembership",
  e."groupId",
  g.visibility AS "groupVisibility",
  i."isCustodial" AS "ownerIsCustodial",
  (
    SELECT count(*) FROM "eventAttendees" a
    WHERE a."eventId" = e.id AND a."atprotoUri" IS NOT NULL
  )::int AS "rsvpRecords",
  (
    SELECT count(*) FROM "eventAttendees" a
    WHERE a."eventId" = e.id AND a."atprotoUri" IS NOT NULL
      AND (
        EXISTS (SELECT 1 FROM "eventAttendees" s WHERE s."sourceId" = a."atprotoUri")
        OR EXISTS (
          SELECT 1 FROM users su
          WHERE su."socialId" = split_part(substr(a."atprotoUri", 6), '/', 1)
        )
      )
  )::int AS "rsvpEchoRisk",
  EXISTS (
    SELECT 1 FROM events d
    WHERE d."sourceType" = 'bluesky' AND d."sourceId" = e."atprotoUri"
  ) AS "eventEchoRisk"
FROM events e
LEFT JOIN groups g ON g.id = e."groupId"
LEFT JOIN users u ON u.id = e."userId"
LEFT JOIN "userAtprotoIdentities" i ON i."userUlid" = u.ulid
WHERE e."sourceType" IS NULL
  AND e."atprotoUri" IS NOT NULL
  AND (
    e.visibility <> 'public'
    OR e."requireGroupMembership" = true
    OR (e."groupId" IS NOT NULL AND (g.id IS NULL OR g.visibility <> 'public'))
  )
ORDER BY e.id
`;

/**
 * Makes the scheduler pick the events up: it selects native events with a
 * record and updatedAt > atprotoSyncedAt. Touches only atprotoSyncedAt, so
 * updatedAt and everything users see stay as they are.
 */
export const MARK_PENDING_SQL = `
UPDATE events
SET "atprotoSyncedAt" = "updatedAt" - interval '1 second'
WHERE id = ANY($1::int[])
  AND "sourceType" IS NULL
  AND "atprotoUri" IS NOT NULL
`;

function ruleGroup(row: CandidateRow): RuleGroup | 'unknown' {
  if (row.groupId === null || row.groupId === undefined) return null;
  if (!row.groupVisibility) return 'unknown';
  return { visibility: row.groupVisibility };
}

function ownerKind(row: CandidateRow): OwnerKind {
  if (row.ownerIsCustodial === true) return 'held';
  if (row.ownerIsCustodial === false) return 'own_server';
  return 'none';
}

/** Apply the publisher's rule to the rows; split take-downs from the rest. */
export function classifyCandidates(rows: CandidateRow[]): {
  takeDown: Candidate[];
  keptEchoRisk: Candidate[];
  notHandled: Candidate[];
} {
  const takeDown: Candidate[] = [];
  const keptEchoRisk: Candidate[] = [];
  const notHandled: Candidate[] = [];

  for (const row of rows) {
    const reason = publishRuleV2Rejection(
      {
        visibility: row.visibility,
        requireGroupMembership: row.requireGroupMembership,
      },
      ruleGroup(row),
    );
    if (!reason) continue;
    const candidate: Candidate = { ...row, reason, ownerKind: ownerKind(row) };
    if (!UNPUBLISH_REASONS.has(reason)) {
      notHandled.push(candidate);
    } else if (row.eventEchoRisk) {
      keptEchoRisk.push(candidate);
    } else {
      takeDown.push(candidate);
    }
  }

  return { takeDown, keptEchoRisk, notHandled };
}

function countBy<T>(items: T[], key: (item: T) => string): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  }
  return (
    [...counts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k} ${v}`)
      .join(', ') || 'none'
  );
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

/** Markdown report: counts, then one line per event (slug and title). */
export function formatReport(
  result: ReturnType<typeof classifyCandidates>,
  tenantId: string,
): string {
  const { takeDown, keptEchoRisk, notHandled } = result;
  const rsvpTotal = takeDown.reduce((n, c) => n + c.rsvpRecords, 0);
  const rsvpKept = takeDown.reduce((n, c) => n + c.rsvpEchoRisk, 0);

  const lines: string[] = [
    `# Publish rule v2: records to take down (tenant ${tenantId})`,
    '',
    `- Event records to take down: ${takeDown.length} (by reason: ${countBy(takeDown, (c) => c.reason)}; by owner account: ${countBy(takeDown, (c) => c.ownerKind)})`,
    `- RSVP records on those events: ${rsvpTotal}, of which kept because their delete would cancel OpenMeet RSVPs: ${rsvpKept}`,
    `- Event records kept because an imported row carries the same record: ${keptEchoRisk.length}`,
    `- Events with a record whose group could not be found (not taken down): ${notHandled.length}`,
    '',
    'Owner account "own_server" records can be deleted only while the owner\'s saved login works; the run reports the ones it could not reach.',
    '',
  ];

  const table = (title: string, items: Candidate[]): void => {
    if (items.length === 0) return;
    lines.push(`## ${title}`, '');
    lines.push(
      '| slug | title | reason | owner account | RSVP records | RSVP kept |',
    );
    lines.push('|---|---|---|---|---|---|');
    for (const c of items) {
      lines.push(
        `| ${cell(c.slug)} | ${cell(c.name ?? '')} | ${c.reason} | ${c.ownerKind} | ${c.rsvpRecords} | ${c.rsvpEchoRisk} |`,
      );
    }
    lines.push('');
  };

  table('To take down', takeDown);
  table('Kept: imported copy carries the record', keptEchoRisk);
  table('Not handled: group missing', notHandled);
  return lines.join('\n');
}

export interface Args {
  tenantId: string;
  execute: boolean;
  limit?: number;
}

export function parseArgs(argv: string[]): Args {
  const get = (name: string): string | undefined =>
    argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
  const tenantId = get('tenant');
  if (!tenantId) {
    throw new Error('--tenant=<id> is required');
  }
  const limitRaw = get('limit');
  const limit = limitRaw === undefined ? undefined : Number(limitRaw);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new Error('--limit must be a positive integer');
  }
  return { tenantId, execute: argv.includes('--execute'), limit };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.execute && !isPublishRuleV2Enabled()) {
    throw new Error(
      `--execute needs ${PUBLISH_RULE_V2_ENV}=true in this environment (the scheduler does the take-down under that switch)`,
    );
  }

  const dataSource = AppDataSource(args.tenantId);
  await dataSource.initialize();
  const queryRunner = dataSource.createQueryRunner();
  try {
    await queryRunner.query(`SET search_path TO "tenant_${args.tenantId}"`);
    await queryRunner.startTransaction();
    if (!args.execute) {
      await queryRunner.query('SET TRANSACTION READ ONLY');
    }

    const rows: CandidateRow[] = await queryRunner.query(CANDIDATES_SQL);
    const result = classifyCandidates(rows);
    console.log(formatReport(result, args.tenantId));

    if (!args.execute) {
      await queryRunner.rollbackTransaction();
      console.log('Dry run: nothing changed.');
      return;
    }

    const ids = result.takeDown
      .slice(0, args.limit ?? result.takeDown.length)
      .map((c) => c.id);
    await queryRunner.query(MARK_PENDING_SQL, [ids]);
    await queryRunner.commitTransaction();
    console.log(
      `Marked ${ids.length} event(s) pending; the sync scheduler takes their records down within ~5 minutes. Re-run without --execute to check.`,
    );
  } catch (error) {
    if (queryRunner.isTransactionActive) {
      await queryRunner.rollbackTransaction();
    }
    throw error;
  } finally {
    await queryRunner.release();
    await dataSource.destroy();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
