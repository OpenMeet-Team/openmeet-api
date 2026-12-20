import { readdirSync, statSync } from 'fs';
import { join, relative } from 'path';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { IS_PUBLIC_KEY } from '../core/constants/constant';

/**
 * Guard rail. On a @Public() route behind JWTAuthGuard, a bad or expired
 * token does not get 401: the handler runs with no user. That is right for
 * pages anyone may read, and wrong for anything that writes as the caller.
 *
 * This lists every @Public() route that writes (POST, PUT, PATCH, DELETE or
 * ALL). A new one fails here until it is added below on purpose, with a line
 * on why it is safe without a signed-in user.
 */
const ALLOWED_PUBLIC_WRITES: Record<string, string> = {
  // Sign-in routes: the caller proves who they are in the body, not with a
  // bearer token, and no JWTAuthGuard runs on them.
  'auth/auth.controller.ts#AuthController.atprotoServiceAuth':
    'sign-in with an atproto service-auth token in the body',
  'auth/auth.controller.ts#AuthController.exchangeLoginLink':
    'sign-in with a one-time login link code in the body',
  // Test helpers: the controller's TestOnlyGuard refuses them in production,
  // and the module is only loaded outside production.
  'test-helpers/test-helpers.controller.ts#TestHelpersController.createShadowAccount':
    'test only (TestOnlyGuard)',
  'test-helpers/test-helpers.controller.ts#TestHelpersController.simulateBlueskyDirectLogin':
    'test only (TestOnlyGuard)',
  'test-helpers/test-helpers.controller.ts#TestHelpersController.simulateBlueskyLink':
    'test only (TestOnlyGuard)',
  'test-helpers/test-helpers.controller.ts#TestHelpersController.simulateBlueskyLogin':
    'test only (TestOnlyGuard)',
};

const WRITE_METHODS = new Set<RequestMethod>([
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.PATCH,
  RequestMethod.DELETE,
  RequestMethod.ALL,
]);

function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return controllerFiles(path);
    return name.endsWith('.controller.ts') ? [path] : [];
  });
}

function publicWriteRoutes(): string[] {
  const srcDir = join(__dirname, '..');
  const found: string[] = [];
  for (const file of controllerFiles(srcDir)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const exported = require(file) as Record<string, unknown>;
    for (const candidate of Object.values(exported)) {
      if (typeof candidate !== 'function') continue;
      if (Reflect.getMetadata(PATH_METADATA, candidate) === undefined) continue;
      const classIsPublic = !!Reflect.getMetadata(IS_PUBLIC_KEY, candidate);
      const proto = candidate.prototype;
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === 'constructor') continue;
        const handler = Object.getOwnPropertyDescriptor(proto, name)?.value;
        if (typeof handler !== 'function') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler);
        if (method === undefined || !WRITE_METHODS.has(method)) continue;
        const isPublic =
          Reflect.getMetadata(IS_PUBLIC_KEY, handler) ?? classIsPublic;
        if (!isPublic) continue;
        found.push(
          `${relative(srcDir, file).replace(/\\/g, '/')}#${candidate.name}.${name}`,
        );
      }
    }
  }
  return found.sort();
}

describe('@Public() routes that write', () => {
  jest.setTimeout(120000);

  it('should all be on the allowlist', () => {
    const unexpected = publicWriteRoutes().filter(
      (route) => !(route in ALLOWED_PUBLIC_WRITES),
    );
    expect(unexpected).toEqual([]);
  });

  it('should never list attend, join or leave', () => {
    const routes = publicWriteRoutes();
    expect(routes).not.toContain(
      'event/event.controller.ts#EventController.attendEvent',
    );
    expect(routes).not.toContain(
      'group/group.controller.ts#GroupController.joinGroup',
    );
    expect(routes).not.toContain(
      'group/group.controller.ts#GroupController.leaveGroup',
    );
  });
});
