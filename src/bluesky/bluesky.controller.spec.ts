import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { BlueskyController } from './bluesky.controller';

describe('BlueskyController', () => {
  describe('routes', () => {
    const routes = () =>
      Object.getOwnPropertyNames(BlueskyController.prototype)
        .filter((name) => name !== 'constructor')
        .map((name) => BlueskyController.prototype[name])
        .filter(
          (handler) =>
            typeof handler === 'function' &&
            Reflect.hasMetadata(PATH_METADATA, handler),
        )
        .map(
          (handler) =>
            `${RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler)]} ${Reflect.getMetadata(PATH_METADATA, handler)}`,
        );

    it('should list the controller routes', () => {
      expect(routes()).toEqual(
        expect.arrayContaining([
          'POST connect',
          'DELETE disconnect',
          'GET status',
          'GET profile',
          'POST admin/session/reset/:did',
        ]),
      );
    });

    it('should not serve the removed event routes', () => {
      expect(routes()).not.toContain('GET events/:did');
      expect(routes()).not.toContain('DELETE events/:did/:rkey');
    });
  });
});
