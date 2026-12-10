import { describe, expect, it } from 'vitest';
import { ACTIVITY_DAY_MS, ANNOUNCEMENT_WEEK_MS, activityTime, groupActivity, visibleActivity } from './activity';
import type { ActivityEvent } from '../models/types';

const now = Date.parse('2026-09-24T12:00:00Z');
function event(type: string, age: number, extra: Record<string, unknown> = {}): ActivityEvent {
  return { id: 'one', type, course_id: null, assignment_id: null, title: 'Test', message: '',
    old_value: null, new_value: extra, created_at: new Date(now - age).toISOString() };
}

describe('Activity visibility', () => {
  it('keeps ordinary events for 24 hours only', () => {
    expect(visibleActivity(event('ASSIGNMENT_GRADED', ACTIVITY_DAY_MS - 1), now)).toBe(true);
    expect(visibleActivity(event('ASSIGNMENT_GRADED', ACTIVITY_DAY_MS + 1), now)).toBe(false);
  });
  it('keeps unchecked announcements for no more than a week by Canvas post time', () => {
    const e = event('ANNOUNCEMENT_POSTED', 0, { posted_at: new Date(now - ANNOUNCEMENT_WEEK_MS + 1).toISOString() });
    expect(activityTime(e)).toBe(now - ANNOUNCEMENT_WEEK_MS + 1);
    expect(visibleActivity(e, now)).toBe(true);
    expect(visibleActivity({ ...e, new_value: { posted_at: new Date(now - ANNOUNCEMENT_WEEK_MS - 1).toISOString() } }, now)).toBe(false);
  });
  it('hides acknowledged items immediately', () => {
    expect(visibleActivity(event('ANNOUNCEMENT_POSTED', 0, { acknowledged_at: new Date(now).toISOString() }), now)).toBe(false);
  });
});

describe('duplicate removal alerts', () => {
  function removed(id: string, age: number, assignmentId = 'biology-guide'): ActivityEvent {
    return { ...event('ASSIGNMENT_REMOVED', age), id, assignment_id: assignmentId };
  }
  it('groups repeated removals by assignment, retaining the original timestamp', () => {
    const groups = groupActivity([removed('new', 0), removed('other', 1, 'other-guide'), removed('first', 1000)]);
    expect(groups).toHaveLength(2);
    expect(groups.find((group) => group.event.id === 'first')?.ids).toEqual(['first', 'new']);
  });
  it('keeps checked duplicates hidden and does not extend the alert lifetime', () => {
    const checked = { ...removed('checked', 2000), new_value: { acknowledged_at: new Date(now).toISOString() } };
    const group = groupActivity([removed('new', 0), checked, removed('first', 3000)])[0];
    expect(visibleActivity(group.event, now)).toBe(false);
    const expired = groupActivity([removed('new', 0), removed('first', ACTIVITY_DAY_MS + 1)])[0];
    expect(visibleActivity(expired.event, now)).toBe(false);
  });
  it('preserves real grade changes and a later removal after an assignment returns', () => {
    const returned = { ...removed('return', 2000), type: 'ASSIGNMENT_ADDED' };
    const scoreA = { ...removed('grade-a', 500, 'math'), type: 'ASSIGNMENT_SCORE_CHANGED' };
    const scoreB = { ...scoreA, id: 'grade-b', created_at: new Date(now).toISOString() };
    expect(groupActivity([removed('first', 4000), removed('repeat', 3000), returned, removed('again', 1000), scoreA, scoreB])).toHaveLength(5);
  });
});

it('folds repeated grade transitions without hiding a subsequent genuine reversal', () => {
  const change = (id: string, age: number, before: number, after: number, acknowledged_at?: string) => ({
    ...event('GRADE_CHANGED', age), id, course_id: 'math',
    old_value: { score: before }, new_value: { score: after, acknowledged_at },
  });
  const laterSeen = change('repeat', 4000, 90, 91, new Date(now).toISOString());
  const groups = groupActivity([
    change('first', 5000, 90, 91), laterSeen, change('returned', 3000, 91, 90),
    change('later-raise', 2000, 90, 91), change('later-raise', 2000, 90, 91),
  ]);
  expect(groups.map(({ ids }) => ids)).toEqual([['later-raise'], ['returned'], ['first', 'repeat']]);
  expect(visibleActivity(groups[2].event, now)).toBe(false);
});
