/**
 * Sealed atproto network mode.
 *
 * With ATPROTO_SEALED_NETWORK=true the API talks only to the atproto network it
 * is configured with (PDS_URL, DID_PLC_URL, CONTRAIL_*), and never falls back to
 * the public one (plc.directory, bsky.social) when a lookup there fails or a
 * dependency is down. Local and CI integration tests on a Snowglobe set it.
 *
 * Unset (every deployed environment), nothing changes: the fallbacks stay.
 */

type Env = Record<string, string | undefined>;

export function isAtprotoNetworkSealed(env: Env = process.env): boolean {
  return env.ATPROTO_SEALED_NETWORK === 'true';
}

/** Hosts of the public atproto network that a sealed API must not be pointed at. */
const PUBLIC_ATPROTO_HOSTS = [
  'plc.directory',
  'bsky.social',
  'bsky.app',
  'bsky.network',
  'microcosm.blue',
];

/** The settings that name an atproto server; each may hold several, comma-separated. */
const ATPROTO_ENDPOINT_SETTINGS = [
  'PDS_URL',
  'DID_PLC_URL',
  'BLUESKY_SERVICE_URL',
  'CONTRAIL_PLC_URL',
  'CONTRAIL_ALLOWED_PDS_ENDPOINTS',
  'CONTRAIL_JETSTREAM_URLS',
  'CONTRAIL_SLINGSHOT_URL',
  'CONTRAIL_RELAYS',
];

function isPublicAtprotoHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return PUBLIC_ATPROTO_HOSTS.some(
    (publicHost) => host === publicHost || host.endsWith(`.${publicHost}`),
  );
}

/**
 * What is wrong with a sealed configuration, one line per problem; empty when
 * it is sound or the network is not sealed. A sealed API needs its own PDS and
 * PLC directory, and none of its atproto settings may name a public host.
 */
export function sealedAtprotoConfigProblems(env: Env = process.env): string[] {
  if (!isAtprotoNetworkSealed(env)) return [];

  const problems: string[] = [];
  for (const required of ['PDS_URL', 'DID_PLC_URL']) {
    if (!env[required]) {
      problems.push(
        `${required} is not set: a sealed API would use the public default`,
      );
    }
  }

  for (const setting of ATPROTO_ENDPOINT_SETTINGS) {
    for (const value of (env[setting] ?? '').split(',')) {
      const endpoint = value.trim();
      if (!endpoint) continue;
      let hostname: string;
      try {
        hostname = new URL(endpoint).hostname;
      } catch {
        problems.push(`${setting} holds ${endpoint}, which is not a URL`);
        continue;
      }
      if (isPublicAtprotoHost(hostname)) {
        problems.push(
          `${setting} names ${hostname}, which is on the public atproto network`,
        );
      }
    }
  }
  return problems;
}

/** Refuses to start a sealed API whose configuration reaches the public network. */
export function assertSealedAtprotoConfig(env: Env = process.env): void {
  const problems = sealedAtprotoConfigProblems(env);
  if (problems.length > 0) {
    throw new Error(
      `ATPROTO_SEALED_NETWORK=true, but the configuration is not sealed:\n  ${problems.join('\n  ')}`,
    );
  }
}
