import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { mergeMap } from 'rxjs/operators';
import { TenantConnectionService } from '../tenant/tenant.service';
import { findOnlineLinkEventSlugs } from '../event/online-link-access';

type EventLike = Record<string, any>;

/**
 * Removes the online link from every event in a response unless the requester
 * is allowed to see it. Done here, for all routes, because events are embedded
 * in many responses. Must be the outermost global interceptor so it receives
 * the serialized plain objects.
 */
@Injectable()
export class OnlineLinkInterceptor implements NestInterceptor {
  private readonly logger = new Logger(OnlineLinkInterceptor.name);

  constructor(private readonly tenantService: TenantConnectionService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest();

    return next.handle().pipe(
      mergeMap(async (value) => {
        // ResolvePromisesInterceptor emits a Promise, not the value
        const data = await value;
        const events: EventLike[] = [];
        collectEventsWithLink(data, events);
        if (events.length === 0) return data;

        const allowed = await this.findAllowed(request, events);
        events.filter((event) => !allowed.has(event.slug)).forEach(removeLink);
        return data;
      }),
    );
  }

  private async findAllowed(
    request: any,
    events: EventLike[],
  ): Promise<Set<string>> {
    const userId = request.user?.id;
    const tenantId = request.tenantId || request.headers?.['x-tenant-id'];
    if (!userId || !tenantId) return new Set();

    try {
      const dataSource = await this.tenantService.getTenantConnection(tenantId);
      const slugs = events.map((e) => e.slug).filter(Boolean);
      return await findOnlineLinkEventSlugs(dataSource, userId, slugs);
    } catch (error) {
      // Fail closed: hide the link rather than leak it or fail the request.
      this.logger.error('Could not check online link access', error);
      return new Set();
    }
  }
}

function collectEventsWithLink(value: unknown, found: EventLike[]): void {
  if (Array.isArray(value)) {
    value.forEach((item) => collectEventsWithLink(item, found));
    return;
  }
  if (!value || typeof value !== 'object') return;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return;

  if ((value as EventLike).locationOnline) found.push(value as EventLike);
  Object.values(value).forEach((item) => collectEventsWithLink(item, found));
}

function removeLink(event: EventLike): void {
  const link: string = event.locationOnline;
  delete event.locationOnline;
  // Lets clients say that a link exists and is shown after RSVP.
  event.hasOnlineLink = true;
  // Copies of the link held in the stored atproto record and source data.
  delete event.atprotoRecord;
  if (event.sourceData && JSON.stringify(event.sourceData).includes(link)) {
    delete event.sourceData;
  }
}
