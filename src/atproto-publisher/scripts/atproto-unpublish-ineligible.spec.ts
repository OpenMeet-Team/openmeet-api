import {
  CANDIDATES_SQL,
  CandidateRow,
  MARK_PENDING_SQL,
  classifyCandidates,
  formatReport,
  parseArgs,
} from './atproto-unpublish-ineligible';

function row(overrides: Partial<CandidateRow> = {}): CandidateRow {
  return {
    id: 1,
    slug: 'event-1',
    name: 'Event one',
    visibility: 'public',
    requireGroupMembership: false,
    groupId: null,
    groupVisibility: null,
    ownerIsCustodial: true,
    rsvpRecords: 0,
    rsvpEchoRisk: 0,
    eventEchoRisk: false,
    ...overrides,
  };
}

describe('atproto-unpublish-ineligible script', () => {
  describe('classifyCandidates', () => {
    it('should list non-public, members-only and non-public-group events for take-down', () => {
      const { takeDown } = classifyCandidates([
        row({ id: 1, visibility: 'private' }),
        row({ id: 2, visibility: 'unlisted' }),
        row({ id: 3, requireGroupMembership: true }),
        row({ id: 4, groupId: 9, groupVisibility: 'private' }),
        row({ id: 5, groupId: 9, groupVisibility: 'unlisted' }),
      ]);
      expect(takeDown.map((c) => [c.id, c.reason])).toEqual([
        [1, 'visibility'],
        [2, 'visibility'],
        [3, 'members_only'],
        [4, 'group_not_public'],
        [5, 'group_not_public'],
      ]);
    });

    it('should drop rows that pass the rule (the SQL only narrows)', () => {
      const result = classifyCandidates([
        row({ id: 1 }),
        row({ id: 2, groupId: 9, groupVisibility: 'public' }),
      ]);
      expect(result.takeDown).toEqual([]);
      expect(result.keptEchoRisk).toEqual([]);
      expect(result.notHandled).toEqual([]);
    });

    it('should keep an event whose record an imported row carries', () => {
      const result = classifyCandidates([
        row({ id: 1, visibility: 'private', eventEchoRisk: true }),
      ]);
      expect(result.takeDown).toEqual([]);
      expect(result.keptEchoRisk.map((c) => c.id)).toEqual([1]);
    });

    it('should not take down an event whose group is missing', () => {
      const result = classifyCandidates([
        row({ id: 1, groupId: 9, groupVisibility: null }),
      ]);
      expect(result.takeDown).toEqual([]);
      expect(result.notHandled.map((c) => c.reason)).toEqual(['group_unknown']);
    });

    it('should name the owner account kind', () => {
      const { takeDown } = classifyCandidates([
        row({ id: 1, visibility: 'private', ownerIsCustodial: true }),
        row({ id: 2, visibility: 'private', ownerIsCustodial: false }),
        row({ id: 3, visibility: 'private', ownerIsCustodial: null }),
      ]);
      expect(takeDown.map((c) => c.ownerKind)).toEqual([
        'held',
        'own_server',
        'none',
      ]);
    });
  });

  describe('formatReport', () => {
    it('should give counts and one line per event with slug and title', () => {
      const report = formatReport(
        classifyCandidates([
          row({
            id: 1,
            slug: 'a-1',
            name: 'Board | games',
            visibility: 'private',
            rsvpRecords: 3,
            rsvpEchoRisk: 1,
          }),
          row({
            id: 2,
            slug: 'b-2',
            name: 'Walk',
            requireGroupMembership: true,
            ownerIsCustodial: false,
          }),
        ]),
        't1',
      );
      expect(report).toContain('Event records to take down: 2');
      expect(report).toContain('by reason: members_only 1, visibility 1');
      expect(report).toContain('by owner account: held 1, own_server 1');
      expect(report).toContain(
        'RSVP records on those events: 3, of which kept',
      );
      expect(report).toContain(': 1');
      expect(report).toContain(
        '| a-1 | Board \\| games | visibility | held | 3 | 1 |',
      );
      expect(report).toContain(
        '| b-2 | Walk | members_only | own_server | 0 | 0 |',
      );
    });

    it('should have no column for people (only event fields and counts)', () => {
      const report = formatReport(
        classifyCandidates([row({ visibility: 'private' })]),
        't1',
      );
      expect(report).not.toMatch(/email|handle|did:/i);
    });
  });

  describe('parseArgs', () => {
    it('should default to a dry run', () => {
      expect(parseArgs(['--tenant=t1'])).toEqual({
        tenantId: 't1',
        execute: false,
        limit: undefined,
      });
    });

    it('should read --execute and --limit', () => {
      expect(parseArgs(['--tenant=t1', '--execute', '--limit=2'])).toEqual({
        tenantId: 't1',
        execute: true,
        limit: 2,
      });
    });

    it('should require a tenant and a sane limit', () => {
      expect(() => parseArgs([])).toThrow('--tenant');
      expect(() => parseArgs(['--tenant=t1', '--limit=0'])).toThrow('--limit');
    });
  });

  describe('SQL', () => {
    it('should select native events with a record only', () => {
      expect(CANDIDATES_SQL).toContain('e."sourceType" IS NULL');
      expect(CANDIDATES_SQL).toContain('e."atprotoUri" IS NOT NULL');
    });

    it('should select no columns about people', () => {
      // Only event columns and counts come back; no user columns are selected.
      const selectList = CANDIDATES_SQL.split('FROM events e')[0];
      expect(selectList).not.toMatch(/u\.(email|name|firstName|lastName|slug)/);
    });

    it('should, on execute, touch only atprotoSyncedAt, so the event and its updatedAt stay as they are', () => {
      expect(MARK_PENDING_SQL).toMatch(
        /SET "atprotoSyncedAt" = "updatedAt" - interval '1 second'\s+WHERE/,
      );
      expect(MARK_PENDING_SQL).not.toMatch(
        /"status"|"visibility"|"deletedAt"|DELETE/,
      );
    });
  });
});
