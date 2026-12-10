import type { ActivityEvent } from '../models/types';

export const ACTIVITY_DAY_MS = 24 * 60 * 60 * 1000;
export const ANNOUNCEMENT_WEEK_MS = 7 * ACTIVITY_DAY_MS;

export interface ActivityGroup { event: ActivityEvent; ids: string[] }

function changeValue(record: ActivityEvent['new_value']) {
  return Object.entries(record ?? {}).filter(([key]) => key !== 'acknowledged_at').sort(([a], [b]) => a.localeCompare(b));
}

function changeField(event: ActivityEvent) {
  switch (event.type) {
    case 'GRADE_CHANGED': case 'ASSIGNMENT_GRADED': case 'ASSIGNMENT_SCORE_CHANGED': return 'score';
    case 'DUE_DATE_CHANGED': return 'due';
    case 'ASSIGNMENT_SUBMITTED': case 'ASSIGNMENT_BECAME_MISSING': case 'ASSIGNMENT_NO_LONGER_MISSING': return 'missing';
    case 'ASSIGNMENT_ADDED': return 'added';
    default: return null;
  }
}

// Older syncs repeatedly reported absent assignments as removed. Collapse
// those reports before visibility filtering so acknowledging one hides all,
// and repeated syncs do not renew the original alert's 24-hour window.
// Other assignment activity ends a removal episode (the item returned).
export function groupActivity(events: ActivityEvent[]): ActivityGroup[] {
  const groups: ActivityGroup[] = [];
  const removals = new Map<string, ActivityGroup>();
  const transitions = new Map<string, Map<string, { values: string; group: ActivityGroup }>>();
  const ordered = [...new Map(events.map((event) => [event.id, event])).values()]
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
  for (const event of ordered) {
    const key = event.assignment_id;
    const entity = key ?? (event.type === 'GRADE_CHANGED' && event.course_id ? `course:${event.course_id}` : null);
    const field = changeField(event);
    const group = { event, ids: [event.id] };
    let prior: ActivityGroup | undefined;
    if (key && event.type === 'ASSIGNMENT_REMOVED') {
      prior = removals.get(key);
      if (!prior) {
        removals.set(key, group);
        transitions.delete(key);
      }
    } else if (key) removals.delete(key);

    if (entity && field) {
      const fields = transitions.get(entity) ?? new Map();
      const oldValue = changeValue(event.old_value);
      const newValue = changeValue(event.new_value);
      if (oldValue.length || newValue.length) {
        const values = JSON.stringify([event.type, oldValue, newValue]);
        const last = fields.get(field);
        if (last?.values === values) prior = last.group;
        else fields.set(field, { values, group });
      } else fields.delete(field);
      transitions.set(entity, fields);
    }
    if (prior) {
      prior.ids.push(event.id);
      if (event.new_value?.acknowledged_at) {
        prior.event = { ...prior.event, new_value: { ...prior.event.new_value, acknowledged_at: event.new_value.acknowledged_at } };
      }
      continue;
    }
    groups.push(group);
  }
  return groups.sort((a, b) => activityTime(b.event) - activityTime(a.event) || b.event.id.localeCompare(a.event.id));
}

export function activityTime(event: ActivityEvent): number {
  const sourceTime = event.type === 'ANNOUNCEMENT_POSTED' ? event.new_value?.posted_at : null;
  const time = Date.parse(typeof sourceTime === 'string' ? sourceTime : event.created_at);
  return Number.isFinite(time) ? time : 0;
}

export function visibleActivity(event: ActivityEvent, now: number): boolean {
  if (event.new_value?.acknowledged_at) return false;
  const age = now - activityTime(event);
  return age >= 0 && age <= (event.type === 'ANNOUNCEMENT_POSTED' ? ANNOUNCEMENT_WEEK_MS : ACTIVITY_DAY_MS);
}

export function activityLabel(event: ActivityEvent): string {
  switch (event.type) {
    case 'ANNOUNCEMENT_POSTED': return 'Announcement';
    case 'ASSIGNMENT_GRADED': case 'ASSIGNMENT_SCORE_CHANGED': return 'Grade';
    case 'ASSIGNMENT_ADDED': return 'New assignment';
    case 'DUE_DATE_CHANGED': return 'Due date';
    case 'GRADE_CHANGED': return 'Course grade';
    case 'ASSIGNMENT_SUBMITTED': return 'Submitted';
    case 'ASSIGNMENT_NO_LONGER_MISSING': return 'Missing cleared';
    case 'ASSIGNMENT_BECAME_MISSING': return 'Missing';
    case 'ASSIGNMENT_REMOVED': return 'Removal reported';
    default: return 'Assignment';
  }
}
