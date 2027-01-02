import { QueryRunner } from 'typeorm';
import { AddEventIntegrationLookupIndexes1798890236153 } from './1798890236153-AddEventIntegrationLookupIndexes';

describe('AddEventIntegrationLookupIndexes1798890236153', () => {
  let migration: AddEventIntegrationLookupIndexes1798890236153;
  let queries: string[];

  const createQueryRunner = (schemaName?: string): QueryRunner => {
    queries = [];
    return {
      connection: {
        options: {
          name: schemaName,
        },
      },
      query: jest.fn((sql: string) => {
        queries.push(sql);
        return Promise.resolve();
      }),
    } as unknown as QueryRunner;
  };

  beforeEach(() => {
    migration = new AddEventIntegrationLookupIndexes1798890236153();
  });

  it('should run inside the runner transaction without CONCURRENTLY', () => {
    expect(
      (migration as { transaction?: boolean }).transaction,
    ).toBeUndefined();
  });

  it('should set lock_timeout, create all six non-unique partial indexes, and analyze events', async () => {
    const queryRunner = createQueryRunner('tenant_lsdfaopkljdfs');

    await migration.up(queryRunner);

    expect(queries).toHaveLength(8);
    expect(queries[0]).toBe(`SET LOCAL lock_timeout = '3s'`);

    expect(queries[1]).toContain(
      'CREATE INDEX IF NOT EXISTS "IDX_events_sourceId_sourceType"',
    );
    expect(queries[1]).toContain(
      'ON "tenant_lsdfaopkljdfs"."events" ("sourceId", "sourceType")',
    );
    expect(queries[1]).toContain('WHERE "sourceId" IS NOT NULL');

    expect(queries[2]).toContain(
      'CREATE INDEX IF NOT EXISTS "IDX_events_sourceUrl_sourceType"',
    );
    expect(queries[2]).toContain(
      'ON "tenant_lsdfaopkljdfs"."events" ("sourceUrl", "sourceType")',
    );
    expect(queries[2]).toContain('WHERE "sourceUrl" IS NOT NULL');

    expect(queries[3]).toContain(
      'CREATE INDEX IF NOT EXISTS "IDX_events_atprotoRkey_native"',
    );
    expect(queries[3]).toContain(
      'ON "tenant_lsdfaopkljdfs"."events" ("atprotoRkey")',
    );
    expect(queries[3]).toContain(
      'WHERE "sourceType" IS NULL AND "atprotoRkey" IS NOT NULL',
    );

    expect(queries[4]).toContain(
      'CREATE INDEX IF NOT EXISTS "IDX_events_atprotoUri"',
    );
    expect(queries[4]).toContain(
      'ON "tenant_lsdfaopkljdfs"."events" ("atprotoUri")',
    );
    expect(queries[4]).toContain('WHERE "atprotoUri" IS NOT NULL');

    expect(queries[5]).toContain(
      'CREATE INDEX IF NOT EXISTS "IDX_events_sourceData_rkey"',
    );
    expect(queries[5]).toContain(
      `ON "tenant_lsdfaopkljdfs"."events" (("sourceData"->>'rkey'))`,
    );
    expect(queries[5]).toContain(`WHERE ("sourceData"->>'rkey') IS NOT NULL`);

    expect(queries[6]).toContain(
      'CREATE INDEX IF NOT EXISTS "IDX_events_sourceData_cid"',
    );
    expect(queries[6]).toContain(
      `ON "tenant_lsdfaopkljdfs"."events" (("sourceData"->>'cid'))`,
    );
    expect(queries[6]).toContain(`WHERE ("sourceData"->>'cid') IS NOT NULL`);

    expect(queries[7]).toBe(`ANALYZE "tenant_lsdfaopkljdfs"."events"`);

    for (const sql of queries) {
      expect(sql).not.toMatch(/UNIQUE/i);
      expect(sql).not.toMatch(/CONCURRENTLY/i);
    }
  });

  it('should default to the public schema for up() and down() when connection name is empty', async () => {
    const queryRunner = createQueryRunner('');

    await migration.up(queryRunner);
    expect(queries[1]).toContain('ON "public"."events"');
    expect(queries[7]).toBe(`ANALYZE "public"."events"`);

    queries.length = 0;
    await migration.down(queryRunner);
    expect(queries[0]).toBe(`SET LOCAL lock_timeout = '3s'`);
    expect(queries[1]).toContain(
      'DROP INDEX IF EXISTS "public"."IDX_events_sourceData_cid"',
    );
    expect(queries[6]).toContain(
      'DROP INDEX IF EXISTS "public"."IDX_events_sourceId_sourceType"',
    );
  });

  it('should set lock_timeout and drop all six indexes in reverse order on down()', async () => {
    const queryRunner = createQueryRunner('tenant_lsdfaopkljdfs');

    await migration.down(queryRunner);

    expect(queries).toHaveLength(7);
    expect(queries[0]).toBe(`SET LOCAL lock_timeout = '3s'`);
    expect(queries[1]).toContain(
      'DROP INDEX IF EXISTS "tenant_lsdfaopkljdfs"."IDX_events_sourceData_cid"',
    );
    expect(queries[2]).toContain(
      'DROP INDEX IF EXISTS "tenant_lsdfaopkljdfs"."IDX_events_sourceData_rkey"',
    );
    expect(queries[3]).toContain(
      'DROP INDEX IF EXISTS "tenant_lsdfaopkljdfs"."IDX_events_atprotoUri"',
    );
    expect(queries[4]).toContain(
      'DROP INDEX IF EXISTS "tenant_lsdfaopkljdfs"."IDX_events_atprotoRkey_native"',
    );
    expect(queries[5]).toContain(
      'DROP INDEX IF EXISTS "tenant_lsdfaopkljdfs"."IDX_events_sourceUrl_sourceType"',
    );
    expect(queries[6]).toContain(
      'DROP INDEX IF EXISTS "tenant_lsdfaopkljdfs"."IDX_events_sourceId_sourceType"',
    );
  });
});
