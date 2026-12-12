import { EventVisibility, GroupVisibility } from '../core/constants/constant';
import {
  PUBLISH_RULE_V2_ENV,
  UNPUBLISH_REASONS,
  isPublishRuleV2Enabled,
  parseAtUri,
  publishRuleV2Rejection,
} from './atproto-publish-rule';

describe('publish rule v2', () => {
  describe('publishRuleV2Rejection', () => {
    const pub = { visibility: GroupVisibility.Public };
    const priv = { visibility: GroupVisibility.Private };
    const unlisted = { visibility: GroupVisibility.Unlisted };

    it.each([
      ['public, no group', EventVisibility.Public, false, null, null],
      ['public, public group', EventVisibility.Public, false, pub, null],
      [
        'public, private group',
        EventVisibility.Public,
        false,
        priv,
        'group_not_public',
      ],
      [
        'public, unlisted group',
        EventVisibility.Public,
        false,
        unlisted,
        'group_not_public',
      ],
      [
        'public, group not found',
        EventVisibility.Public,
        false,
        'unknown',
        'group_unknown',
      ],
      [
        'members-only, public group',
        EventVisibility.Public,
        true,
        pub,
        'members_only',
      ],
      [
        'members-only, no group',
        EventVisibility.Public,
        true,
        null,
        'members_only',
      ],
      ['private event', EventVisibility.Private, false, null, 'visibility'],
      ['unlisted event', EventVisibility.Unlisted, false, pub, 'visibility'],
      [
        'private event in private group',
        EventVisibility.Private,
        true,
        priv,
        'visibility',
      ],
    ] as const)(
      'should handle: %s',
      (_label, visibility, membersOnly, group, expected) => {
        expect(
          publishRuleV2Rejection(
            { visibility, requireGroupMembership: membersOnly },
            group,
          ),
        ).toBe(expected);
      },
    );

    it('should treat a null requireGroupMembership as not members-only', () => {
      expect(
        publishRuleV2Rejection(
          { visibility: EventVisibility.Public, requireGroupMembership: null },
          null,
        ),
      ).toBeNull();
    });
  });

  it('should take down for visibility, members-only and non-public group, but not for an unknown group', () => {
    expect([...UNPUBLISH_REASONS].sort()).toEqual([
      'group_not_public',
      'members_only',
      'visibility',
    ]);
  });

  describe('isPublishRuleV2Enabled', () => {
    const original = process.env[PUBLISH_RULE_V2_ENV];
    afterEach(() => {
      if (original === undefined) delete process.env[PUBLISH_RULE_V2_ENV];
      else process.env[PUBLISH_RULE_V2_ENV] = original;
    });

    it.each([
      [undefined, false],
      ['false', false],
      ['TRUE', false],
      ['1', false],
      ['true', true],
    ])('should read %s as %s', (value, expected) => {
      if (value === undefined) delete process.env[PUBLISH_RULE_V2_ENV];
      else process.env[PUBLISH_RULE_V2_ENV] = value;
      expect(isPublishRuleV2Enabled()).toBe(expected);
    });
  });

  describe('parseAtUri', () => {
    it('should parse a record URI', () => {
      expect(
        parseAtUri('at://did:plc:abc/community.lexicon.calendar.event/3kxyz'),
      ).toEqual({
        did: 'did:plc:abc',
        collection: 'community.lexicon.calendar.event',
        rkey: '3kxyz',
      });
    });

    it.each([
      null,
      undefined,
      '',
      'https://x/y/z',
      'at://did:plc:abc',
      'at://did/col/rkey/extra',
    ])('should reject %p', (uri) => {
      expect(parseAtUri(uri as string | null | undefined)).toBeNull();
    });
  });
});
