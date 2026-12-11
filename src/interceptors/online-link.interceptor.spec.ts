import { lastValueFrom, of } from 'rxjs';
import { OnlineLinkInterceptor } from './online-link.interceptor';
import { findOnlineLinkEventSlugs } from '../event/online-link-access';

jest.mock('../event/online-link-access');
const findSlugs = jest.mocked(findOnlineLinkEventSlugs);

const link = 'https://zoom.us/j/1';
const event = (slug: string) => ({
  slug,
  locationOnline: link,
  atprotoRecord: { uris: [{ uri: link }] },
  sourceData: { url: link },
});

describe('OnlineLinkInterceptor', () => {
  const tenantService = { getTenantConnection: jest.fn() };
  const interceptor = new OnlineLinkInterceptor(tenantService as any);

  const run = (data: unknown, user?: { id: number }) =>
    lastValueFrom(
      interceptor.intercept(
        {
          switchToHttp: () => ({
            getRequest: () => ({ user, tenantId: 't', headers: {} }),
          }),
        } as any,
        { handle: () => of(data) },
      ),
    ) as Promise<any>;

  beforeEach(() => findSlugs.mockReset());

  it('should remove the link and its copies for anonymous requests', async () => {
    const result = await run({ data: [event('a')] });

    expect(JSON.stringify(result)).not.toContain(link);
    expect(result.data[0].hasOnlineLink).toBe(true);
  });

  it('should keep the link only on events the user may see', async () => {
    findSlugs.mockResolvedValue(new Set(['a']));

    const result = await run([event('a'), { templateEvent: event('b') }], {
      id: 1,
    });

    expect(result[0].locationOnline).toBe(link);
    expect(result[1].templateEvent.locationOnline).toBeUndefined();
  });

  it('should hide the link if the access check fails', async () => {
    findSlugs.mockRejectedValue(new Error('db down'));

    const result = await run(event('a'), { id: 1 });

    expect(result.locationOnline).toBeUndefined();
  });

  it('should handle a response emitted as a Promise', async () => {
    const result = await run(Promise.resolve(event('a')));

    expect(result.locationOnline).toBeUndefined();
  });
});
