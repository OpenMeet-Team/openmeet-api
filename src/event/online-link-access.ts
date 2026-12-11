import { DataSource, In, Not } from 'typeorm';
import {
  EventAttendeeRole,
  EventAttendeeStatus,
  GroupPermission,
} from '../core/constants/constant';
import { EventEntity } from './infrastructure/persistence/relational/entities/event.entity';
import { EventAttendeesEntity } from '../event-attendee/infrastructure/persistence/relational/entities/event-attendee.entity';
import { GroupMemberEntity } from '../group-member/infrastructure/persistence/relational/entities/group-member.entity';

/**
 * Which of these events may this user see the online link for?
 * Allowed: the event or series owner, hosts, confirmed attendees, and group
 * members who can manage the group's events (they can edit the event, and the
 * edit form must not lose the link).
 */
export async function findOnlineLinkEventSlugs(
  dataSource: DataSource,
  userId: number,
  slugs: string[],
): Promise<Set<string>> {
  if (!userId || slugs.length === 0) return new Set();

  const events = await dataSource.getRepository(EventEntity).find({
    where: { slug: In(slugs) },
    relations: ['user', 'group', 'series', 'series.user'],
  });
  const allowed = new Set(
    events
      .filter((e) => e.user?.id === userId || e.series?.user?.id === userId)
      .map((e) => e.slug),
  );

  const attendeeWhere = {
    user: { id: userId },
    event: { slug: In(slugs) },
  };
  const attendances = await dataSource
    .getRepository(EventAttendeesEntity)
    .find({
      where: [
        {
          ...attendeeWhere,
          status: In([
            EventAttendeeStatus.Confirmed,
            EventAttendeeStatus.Attended,
          ]),
        },
        {
          ...attendeeWhere,
          role: { name: EventAttendeeRole.Host },
          status: Not(
            In([EventAttendeeStatus.Cancelled, EventAttendeeStatus.Rejected]),
          ),
        },
      ],
      relations: ['event'],
    });
  attendances.forEach((a) => allowed.add(a.event.slug));

  const groupIds = events.flatMap((e) => (e.group ? [e.group.id] : []));
  if (groupIds.length > 0) {
    const memberships = await dataSource.getRepository(GroupMemberEntity).find({
      where: {
        user: { id: userId },
        group: { id: In(groupIds) },
        groupRole: {
          groupPermissions: { name: GroupPermission.ManageEvents },
        },
      },
      relations: ['group'],
    });
    const managed = new Set(memberships.map((m) => m.group.id));
    events
      .filter((e) => e.group && managed.has(e.group.id))
      .forEach((e) => allowed.add(e.slug));
  }

  return allowed;
}
