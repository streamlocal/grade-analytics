import { describe, expect, it } from 'vitest';
import { detectAssignmentChanges, type NextAssign } from '../../supabase/functions/_shared/detect.ts';
import type { ActivityEvent, Assignment, Course } from '../models/types';
import { formatGradeMovement, summarizeChanges } from './changeSummary';

const courses = [{ id: 'math', name: 'AP Precalculus' }, { id: 'latin', name: 'Latin' }] as Course[];
const assignments = [
  { id: 'quiz', name: 'Quiz', points_possible: 20 }, { id: 'test', name: 'Test', points_possible: 40 },
  { id: 'other', name: 'Other assignment', points_possible: 100 },
] as Assignment[];

function event(id: string, time: number, type: string, assignment: string | null,
  oldValue: ActivityEvent['old_value'], newValue: ActivityEvent['new_value'], course = 'math'): ActivityEvent {
  return { id, course_id: course, assignment_id: assignment, old_value: oldValue, new_value: newValue,
    type, title: assignment ?? 'Grade change', message: '', created_at: new Date(Date.UTC(2026, 11, 9, 18, time)).toISOString() };
}

describe('dashboard change summary', () => {
  it('shows net course and assignment movement once, with same-batch explanations', () => {
    const updates = summarizeChanges([
      event('grade-2', 20, 'GRADE_CHANGED', null, { score: 88.2 }, { score: 89 }),
      event('test-score', 19, 'ASSIGNMENT_GRADED', 'test', { score: null }, { score: 35 }),
      event('quiz-due', 9, 'DUE_DATE_CHANGED', 'quiz', { dueAt: null }, { dueAt: '2026-12-12T16:00:00Z' }),
      event('quiz-score-2', 20, 'ASSIGNMENT_SCORE_CHANGED', 'quiz', { score: 17 }, { score: 19 }),
      event('grade-1', 9, 'GRADE_CHANGED', null, { score: 88 }, { score: 88.2 }),
      event('quiz-score-1', 9, 'ASSIGNMENT_SCORE_CHANGED', 'quiz', { score: 16 }, { score: 17 }),
      event('other-course', 20, 'ASSIGNMENT_GRADED', 'other', { score: null }, { score: 100 }, 'latin'),
    ], courses, assignments);
    expect(updates.courses).toHaveLength(2);
    const [math, latin] = updates.courses;
    expect(formatGradeMovement(math.movement!)).toBe('88.0% → 89.0%');
    expect(math.assignments.find(({ id }) => id === 'quiz')?.details).toEqual(['Score 16/20 → 19/20', expect.stringMatching(/^Due /)]);
    expect(math.related).toEqual([{ id: 'quiz', name: 'Quiz', details: ['16/20 → 19/20'] }]);
    expect(latin.related).toEqual([]);
  });

  it('suppresses rounding, cancelled changes, legacy removals, and timestamp noise', () => {
    const result = summarizeChanges([
      event('grade', 1, 'GRADE_CHANGED', null, { score: 90 }, { score: 90.2 }),
      event('score', 1, 'ASSIGNMENT_SCORE_CHANGED', 'test', { score: 33 }, { score: 33.01 }),
      event('removal', 1, 'ASSIGNMENT_REMOVED', 'test', null, null),
      event('due', 1, 'DUE_DATE_CHANGED', 'test', { dueAt: '2026-12-12T16:00:00Z' }, { dueAt: '2026-12-12T11:00:00-05:00' }),
      event('quiz-down', 1, 'ASSIGNMENT_SCORE_CHANGED', 'quiz', { score: 18 }, { score: 12 }),
      event('quiz-restored', 2, 'ASSIGNMENT_SCORE_CHANGED', 'quiz', { score: 12 }, { score: 18 }),
      event('marked-missing', 1, 'ASSIGNMENT_BECAME_MISSING', 'test', { missing: false }, { missing: true }),
      event('unmarked', 2, 'ASSIGNMENT_NO_LONGER_MISSING', 'test', { missing: true }, { missing: false }),
    ], courses, assignments);
    expect(result.courses).toEqual([]);
    expect(result.important.size).toBe(0);
  });

  it('preserves zeros, newly added graded work, real missing flags and cleared deadlines', () => {
    const result = summarizeChanges([
      event('zero', 1, 'ASSIGNMENT_GRADED', 'test', { score: null }, { score: 0 }),
      event('missing', 1, 'ASSIGNMENT_BECAME_MISSING', 'test', { missing: false }, { missing: true }),
      event('new', 2, 'ASSIGNMENT_ADDED', 'quiz', null, { score: 10 }),
      event('cleared', 3, 'DUE_DATE_CHANGED', 'other', { dueAt: '2026-12-12T16:00:00Z' }, { dueAt: null }),
    ], courses, assignments);
    expect(result.courses[0].assignments.map(({ details }) => details)).toEqual([
      ['Due date cleared'], ['New assignment', 'Graded 10/20'], ['Graded 0/40', 'Marked missing'],
    ]);
  });
});

it('ignores assignments absent from a Canvas response and reports a confirmed due-date removal', () => {
  const previous: NextAssign = {
    key: 'math:quiz', id: 'quiz', name: 'Quiz', courseId: 'math', courseName: 'Math',
    score: null, points: 20, missing: false, submittedAt: null, dueAt: '2026-12-12T16:00:00Z',
  };
  const map = new Map([[previous.key, previous]]);
  expect(detectAssignmentChanges(map, [])).toEqual([]);
  expect(detectAssignmentChanges(map, [{ ...previous, dueAt: null }])).toEqual([
    expect.objectContaining({ type: 'DUE_DATE_CHANGED', newValue: { dueAt: null } }),
  ]);
});
