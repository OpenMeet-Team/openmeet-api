import { CanActivate, GoneException, Injectable } from '@nestjs/common';

export const EVENT_SERIES_UNAVAILABLE_MESSAGE =
  'Event series are no longer available. Existing events are unchanged.';

/**
 * Answers 410 Gone for every route it guards. Class-level guards run before
 * method-level ones. On EventSeriesController it is first in the class
 * @UseGuards, so every caller gets 410, signed in or not. On EventController
 * the class-level JWTAuthGuard runs first: on a route that is not @Public a
 * signed-out caller gets 401, and a signed-in caller gets 410.
 */
@Injectable()
export class EventSeriesUnavailableGuard implements CanActivate {
  canActivate(): boolean {
    throw new GoneException(EVENT_SERIES_UNAVAILABLE_MESSAGE);
  }
}
