import { CanActivate, GoneException, Injectable } from '@nestjs/common';

export const EVENT_SERIES_UNAVAILABLE_MESSAGE =
  'Event series are no longer available. Existing events are unchanged.';

/**
 * Answers 410 Gone for every route it guards. List it first in @UseGuards so
 * the answer is the same whether or not the caller is signed in.
 */
@Injectable()
export class EventSeriesUnavailableGuard implements CanActivate {
  canActivate(): boolean {
    throw new GoneException(EVENT_SERIES_UNAVAILABLE_MESSAGE);
  }
}
