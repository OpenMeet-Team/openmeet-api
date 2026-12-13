import { promises as dns } from 'dns';
import net from 'net';
import request from 'supertest';
import {
  TESTING_APP_URL,
  TESTING_PDS_HANDLE_DOMAIN,
  TESTING_PDS_URL,
  TESTING_TENANT_ID,
} from '../utils/constants';

/**
 * Sealed network (Snowglobe) checks.
 *
 * Run by `npm run snowglobe:test`, where the API and these tests share a
 * network with no route off the machine and ATPROTO_SEALED_NETWORK=true. They
 * assert the seal from where the API runs: public atproto names do not
 * resolve, nothing outside is reachable, the local network answers, and the
 * API does not fall back to the public PLC directory.
 *
 * Skipped everywhere else. No test here contacts a real host: the one address
 * dialled, 203.0.113.1, is reserved for documentation (RFC 5737).
 */
const isSealed = process.env.ATPROTO_SEALED_NETWORK === 'true';
const describeIfSealed = isSealed ? describe : describe.skip;

const plcUrl = process.env.DID_PLC_URL as string;

/** Resolves with the error code of a failed TCP connect, or 'connected'. */
function dial(host: string, port: number, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (result: string) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => done('timeout'));
    socket.once('connect', () => done('connected'));
    socket.once('error', (error: NodeJS.ErrnoException) =>
      done(error.code ?? error.message),
    );
  });
}

describeIfSealed('Sealed atproto network (Snowglobe)', () => {
  describe('the public network is out of reach', () => {
    it.each([
      'plc.directory',
      'bsky.social',
      'public.api.bsky.app',
      'api.bsky.app',
      'jetstream2.us-east.bsky.network',
      'slingshot.microcosm.blue',
    ])('should not resolve %s', async (host) => {
      await expect(dns.lookup(host)).rejects.toMatchObject({
        code: expect.stringMatching(/^(ENOTFOUND|EAI_AGAIN|EAI_FAIL)$/),
      });
    });

    it('should fail a lookup at the public PLC directory', async () => {
      await expect(
        fetch('https://plc.directory/did:plc:ewvi7nxzyoun6zhxrhs64oiz'),
      ).rejects.toBeDefined();
    });

    it('should have no route to an address off the machine', async () => {
      const result = await dial('203.0.113.1', 443, 5000);
      expect(result).not.toBe('connected');
      // No route at all, not a firewall dropping packets: the failure is immediate.
      expect(result).toMatch(/^(ENETUNREACH|EHOSTUNREACH)$/);
    });
  });

  describe('the local network answers', () => {
    it('should reach the PDS at its https name', async () => {
      const response = await request(TESTING_PDS_URL).get('/xrpc/_health');
      expect(response.status).toBe(200);
      expect(new URL(TESTING_PDS_URL).protocol).toBe('https:');
    });

    it('should reach the PLC directory', async () => {
      const response = await request(plcUrl).get('/_health');
      expect(response.status).toBe(200);
    });

    it('should resolve a seeded synthetic account by handle and by DID, all locally', async () => {
      const handle = `alice${TESTING_PDS_HANDLE_DOMAIN}`;

      const resolved = await request(TESTING_PDS_URL)
        .get('/xrpc/com.atproto.identity.resolveHandle')
        .query({ handle })
        .expect(200);
      const did = resolved.body.did as string;
      expect(did).toMatch(/^did:plc:/);

      // The handle's own name answers too (wildcard DNS inside the network)
      const wellKnown = await fetch(
        `https://${handle}/.well-known/atproto-did`,
      );
      expect((await wellKnown.text()).trim()).toBe(did);

      const didDoc = await request(plcUrl).get(`/${did}`).expect(200);
      expect(didDoc.body.alsoKnownAs).toContain(`at://${handle}`);
      expect(didDoc.body.service[0].serviceEndpoint).toBe(TESTING_PDS_URL);
    });
  });

  describe('the API does not fall back to the public network', () => {
    it('should be configured sealed, with a PLC of its own', () => {
      expect(process.env.ATPROTO_SEALED_NETWORK).toBe('true');
      expect(plcUrl).toBeTruthy();
      expect(new URL(plcUrl).hostname).not.toBe('plc.directory');
    });

    it('should reject service auth for a DID the local PLC does not know, without asking plc.directory', async () => {
      const didJson = await request(TESTING_APP_URL)
        .get('/.well-known/did.json')
        .expect(200);

      // A well-formed token for a DID that exists nowhere on this network. The
      // API fails at DID resolution, before the signature is looked at.
      const encode = (value: object) =>
        Buffer.from(JSON.stringify(value)).toString('base64url');
      const now = Math.floor(Date.now() / 1000);
      const token = [
        encode({ alg: 'ES256K', typ: 'JWT' }),
        encode({
          iss: 'did:plc:sealednetworknosuchdid23',
          aud: didJson.body.id,
          lxm: 'net.openmeet.auth',
          exp: now + 60,
          jti: `sealed-${now}-${Math.random().toString(36).slice(2)}`,
        }),
        Buffer.from('not-a-signature').toString('base64url'),
      ].join('.');

      const started = Date.now();
      const response = await request(TESTING_APP_URL)
        .post('/api/v1/auth/atproto/service-auth')
        .set('x-tenant-id', TESTING_TENANT_ID)
        .send({ token });

      expect(response.status).toBe(401);
      expect(response.body.message).toBe('Could not resolve DID');
      // One local lookup, no second resolver timing out against the internet.
      expect(Date.now() - started).toBeLessThan(10000);
    });
  });
});
