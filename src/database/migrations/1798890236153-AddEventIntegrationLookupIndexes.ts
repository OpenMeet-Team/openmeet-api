import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEventIntegrationLookupIndexes1798890236153
  implements MigrationInterface
{
  name = 'AddEventIntegrationLookupIndexes1798890236153';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const schema = queryRunner.connection.options.name || 'public';

    // Bound lock acquisition wait so a blocked SHARE lock fails fast and rolls
    // back cleanly instead of queueing event writers up to the 15s timeout.
    await queryRunner.query(`SET LOCAL lock_timeout = '3s'`);

    // 1. Primary deduplication & AT URI lookup:
    //    EventQueryService.findBySourceAttributes (POST/DELETE /api/integration/events,
    //    AtprotoResolveController): WHERE "sourceType" = $1 AND "sourceId" = $2
    //    Non-unique because prod contains legacy duplicate (sourceType, sourceId) rows.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_events_sourceId_sourceType"
      ON "${schema}"."events" ("sourceId", "sourceType")
      WHERE "sourceId" IS NOT NULL
    `);

    // 2. Secondary deduplication lookup by source URL:
    //    EventIntegrationService: WHERE "sourceUrl" = $1 AND "sourceType" = $2
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_events_sourceUrl_sourceType"
      ON "${schema}"."events" ("sourceUrl", "sourceType")
      WHERE "sourceUrl" IS NOT NULL
    `);

    // 3. Native event self-heal lookup during firehose ingest:
    //    EventIntegrationService: WHERE "atprotoRkey" = $1 AND "sourceType" IS NULL
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_events_atprotoRkey_native"
      ON "${schema}"."events" ("atprotoRkey")
      WHERE "sourceType" IS NULL AND "atprotoRkey" IS NOT NULL
    `);

    // 4. Native published event lookup by AT URI:
    //    EventQueryService.findByAtprotoUri (AtprotoResolveController, RSVP fallback):
    //    WHERE "atprotoUri" = $1
    //    Existing IDX_events_atproto_pending_sync is partial on atprotoUri IS NULL.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_events_atprotoUri"
      ON "${schema}"."events" ("atprotoUri")
      WHERE "atprotoUri" IS NOT NULL
    `);

    // 5. Tertiary Bluesky deduplication by rkey in sourceData JSONB:
    //    EventIntegrationService: WHERE "sourceType" = $1 AND "sourceData"->>'rkey' = $2
    //    Predicate omits sourceType = 'bluesky' so Postgres can match the partial index
    //    even when :sourceType is bound as a parameter, and without enum search_path issues.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_events_sourceData_rkey"
      ON "${schema}"."events" (("sourceData"->>'rkey'))
      WHERE ("sourceData"->>'rkey') IS NOT NULL
    `);

    // 6. Tertiary Bluesky deduplication by cid in sourceData JSONB:
    //    EventIntegrationService: WHERE "sourceType" = $1 AND "sourceData"->>'cid' = $2
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_events_sourceData_cid"
      ON "${schema}"."events" (("sourceData"->>'cid'))
      WHERE ("sourceData"->>'cid') IS NOT NULL
    `);

    // Refresh planner statistics so the JSONB expression indexes have real stats immediately.
    await queryRunner.query(`ANALYZE "${schema}"."events"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const schema = queryRunner.connection.options.name || 'public';

    await queryRunner.query(`SET LOCAL lock_timeout = '3s'`);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "${schema}"."IDX_events_sourceData_cid"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "${schema}"."IDX_events_sourceData_rkey"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "${schema}"."IDX_events_atprotoUri"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "${schema}"."IDX_events_atprotoRkey_native"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "${schema}"."IDX_events_sourceUrl_sourceType"
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "${schema}"."IDX_events_sourceId_sourceType"
    `);
  }
}
