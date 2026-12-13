import {
  assertSealedAtprotoConfig,
  isAtprotoNetworkSealed,
  sealedAtprotoConfigProblems,
} from './atproto-network';

describe('sealed atproto network', () => {
  const sealed = {
    ATPROTO_SEALED_NETWORK: 'true',
    PDS_URL: 'https://main.globe.local.snowglobe.at',
    DID_PLC_URL: 'https://plc.globe.local.snowglobe.at',
  };

  describe('isAtprotoNetworkSealed', () => {
    it('should be off unless the setting is exactly "true"', () => {
      expect(isAtprotoNetworkSealed({})).toBe(false);
      expect(isAtprotoNetworkSealed({ ATPROTO_SEALED_NETWORK: '' })).toBe(
        false,
      );
      expect(isAtprotoNetworkSealed({ ATPROTO_SEALED_NETWORK: '1' })).toBe(
        false,
      );
      expect(isAtprotoNetworkSealed({ ATPROTO_SEALED_NETWORK: 'true' })).toBe(
        true,
      );
    });
  });

  describe('sealedAtprotoConfigProblems', () => {
    it('should find nothing when the network is not sealed, whatever is configured', () => {
      expect(
        sealedAtprotoConfigProblems({ PDS_URL: 'https://bsky.social' }),
      ).toEqual([]);
      expect(sealedAtprotoConfigProblems({})).toEqual([]);
    });

    it('should accept a configuration that names only its own network', () => {
      expect(
        sealedAtprotoConfigProblems({
          ...sealed,
          CONTRAIL_JETSTREAM_URLS: 'https://jetstream.globe.local.snowglobe.at',
          CONTRAIL_SLINGSHOT_URL: 'https://slingshot.globe.local.snowglobe.at',
        }),
      ).toEqual([]);
    });

    it('should require a PDS and a PLC directory of its own', () => {
      expect(
        sealedAtprotoConfigProblems({ ATPROTO_SEALED_NETWORK: 'true' }),
      ).toEqual([
        expect.stringContaining('PDS_URL is not set'),
        expect.stringContaining('DID_PLC_URL is not set'),
      ]);
    });

    it.each([
      ['DID_PLC_URL', 'https://plc.directory'],
      ['PDS_URL', 'https://bsky.social'],
      ['BLUESKY_SERVICE_URL', 'https://bsky.social'],
      ['CONTRAIL_PLC_URL', 'https://plc.directory'],
      [
        'CONTRAIL_JETSTREAM_URLS',
        'https://jetstream.globe.local.snowglobe.at,wss://jetstream2.us-east.bsky.network',
      ],
      ['CONTRAIL_SLINGSHOT_URL', 'https://slingshot.microcosm.blue'],
      ['CONTRAIL_RELAYS', 'https://relay1.us-east.bsky.network'],
    ])(
      'should refuse %s pointed at the public network (%s)',
      (setting, value) => {
        const problems = sealedAtprotoConfigProblems({
          ...sealed,
          [setting]: value,
        });
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain(setting);
        expect(problems[0]).toContain('public atproto network');
      },
    );

    it('should not mistake a look-alike host for a public one', () => {
      expect(
        sealedAtprotoConfigProblems({
          ...sealed,
          PDS_URL: 'https://notbsky.social.local.snowglobe.at',
        }),
      ).toEqual([]);
    });
  });

  describe('assertSealedAtprotoConfig', () => {
    it('should throw, naming each problem', () => {
      expect(() =>
        assertSealedAtprotoConfig({
          ...sealed,
          DID_PLC_URL: 'https://plc.directory',
        }),
      ).toThrow(/DID_PLC_URL names plc\.directory/);
    });

    it('should pass when unsealed or sound', () => {
      expect(() => assertSealedAtprotoConfig({})).not.toThrow();
      expect(() => assertSealedAtprotoConfig(sealed)).not.toThrow();
    });
  });
});
