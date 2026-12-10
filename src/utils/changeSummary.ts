import type { ActivityEvent, Assignment, Course } from '../models/types';
import { fmtDateTime, fmtPct } from './format';

export const significantCourseMove = 0.25;
export interface GradeMovement { before: number; after: number }
interface AssignmentUpdate {
  id: string;
  name: string;
  details: string[];
}
export interface CourseUpdate {
  id: string;
  name: string;
  movement: GradeMovement | null;
  assignments: AssignmentUpdate[];
  related: AssignmentUpdate[];
}

function score(value: unknown) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function differenceIsAtLeast(a: number, b: number, minimum: number) {
  return Math.abs(a - b) >= minimum - 1e-9;
}

function gradeText(value: number | null, total?: number | null) {
  if (value === null) return 'Ungraded';
  const points = Number(value.toFixed(2));
  return total == null ? `${points} pts` : `${points}/${total}`;
}

function asDueDate(value: unknown) {
  if (typeof value !== 'string') return null;
  const date = Date.parse(value);
  return Number.isFinite(date) ? date : null;
}

function assignmentName(event: ActivityEvent) {
  return event.title.replace(/^New assignment: /, '')
    .replace(/ graded -?[\d.]+\/(?:-?[\d.]+|null)$/, '')
    .replace(/ score changed -?[\d.]+ → -?[\d.]+$/, '')
    .replace(/^"(.+)" (?:due date changed|is now missing|is no longer marked missing)$/, '$1')
    .replace(/^Previously missing "(.+)" was submitted$/, '$1');
}

function assignmentChanges(events: ActivityEvent[], assignment?: Assignment) {
  const added = events.find((event) => event.type === 'ASSIGNMENT_ADDED');
  const scores = events.filter((event) => event.type === 'ASSIGNMENT_GRADED' || event.type === 'ASSIGNMENT_SCORE_CHANGED');
  const due = events.filter((event) => event.type === 'DUE_DATE_CHANGED');
  const missing = events.filter((event) => typeof event.new_value?.missing === 'boolean');
  const details: string[] = [];
  const included: ActivityEvent[] = [];
  const scoreEvents = [...(added && score(added.new_value?.score) !== null ? [added] : []), ...scores];
  const total = assignment?.points_possible;
  if (added) {
    details.push('New assignment');
    included.push(added);
  }
  if (scoreEvents.length) {
    const before = score(scoreEvents[0].old_value?.score);
    const after = score(scoreEvents[scoreEvents.length - 1].new_value?.score);
    const threshold = total && total > 0 ? Math.min(0.25, total * 0.01) : 0.25;
    if (after !== null && (before === null || differenceIsAtLeast(before, after, threshold))) {
      details.push(before === null ? `Graded ${gradeText(after, total)}` : `Score ${gradeText(before, total)} → ${gradeText(after, total)}`);
      included.push(...scoreEvents);
    }
  }
  if (due.length) {
    const before = asDueDate(due[0].old_value?.dueAt);
    const after = asDueDate(due[due.length - 1].new_value?.dueAt);
    if (before !== after && (before === null || after === null || Math.abs(after - before) >= 60_000)) {
      details.push(after === null ? 'Due date cleared' : before === null
        ? `Due ${fmtDateTime(new Date(after).toISOString())}`
        : `Due ${fmtDateTime(new Date(before).toISOString())} → ${fmtDateTime(new Date(after).toISOString())}`);
      included.push(...due);
    }
  }
  if (missing.length) {
    const last = missing[missing.length - 1];
    if (missing[0].old_value?.missing !== last.new_value?.missing) {
      details.push(last.new_value?.missing ? 'Marked missing' : last.type === 'ASSIGNMENT_SUBMITTED' ? 'Submitted' : 'Missing status cleared');
      included.push(...missing);
    }
  }
  return { details, included, scoreEvents: scoreEvents.filter((event) => included.includes(event)) };
}

export function summarizeChanges(events: ActivityEvent[], courses: Course[], assignments: Assignment[]) {
  const names = new Map(courses.map((course) => [course.id, course.name]));
  const assignmentById = new Map(assignments.map((assignment) => [assignment.id, assignment]));
  const courseEvents = new Map<string, ActivityEvent[]>();
  const important = new Set<string>();
  const courseGrades = new Set<string>();
  const updates: CourseUpdate[] = [];
  const ordered = [...events].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
  for (const event of ordered) {
    if (!event.course_id || !names.has(event.course_id) || event.type === 'ANNOUNCEMENT_POSTED') continue;
    const list = courseEvents.get(event.course_id) ?? [];
    list.push(event);
    courseEvents.set(event.course_id, list);
  }
  for (const [id, rows] of courseEvents) {
    const grades = rows.filter((event) => event.type === 'GRADE_CHANGED' &&
      score(event.old_value?.score) !== null && score(event.new_value?.score) !== null);
    const before = score(grades[0]?.old_value?.score);
    const after = score(grades[grades.length - 1]?.new_value?.score);
    const movement = before !== null && after !== null && differenceIsAtLeast(before, after, significantCourseMove) ? { before, after } : null;
    const batches = new Set<number>();
    if (movement) {
      for (const event of grades) {
        courseGrades.add(event.id);
        important.add(event.id);
        batches.add(Date.parse(event.created_at));
      }
    }
    const byAssignment = new Map<string, ActivityEvent[]>();
    for (const event of rows) {
      if (event.type === 'GRADE_CHANGED' || event.type === 'ASSIGNMENT_REMOVED') continue;
      const key = event.assignment_id ?? event.id;
      const list = byAssignment.get(key) ?? [];
      list.push(event);
      byAssignment.set(key, list);
    }
    const related: AssignmentUpdate[] = [];
    const updated: AssignmentUpdate[] = [];
    for (const [key, list] of byAssignment) {
      const assignment = assignmentById.get(key);
      const { details, included, scoreEvents } = assignmentChanges(list, assignment);
      if (!details.length) continue;
      const name = assignment?.name || assignmentName(list[list.length - 1]);
      const item = { id: key, name, details };
      updated.push(item);
      for (const event of included) important.add(event.id);
      const sameSync = scoreEvents.filter((event) => batches.has(Date.parse(event.created_at)));
      if (sameSync.length) {
        const total = assignment?.points_possible;
        const start = score(sameSync[0].old_value?.score);
        const end = score(sameSync[sameSync.length - 1].new_value?.score);
        if (end !== null && start !== end) related.push({
          id: key, name, details: [start === null ? `Graded ${gradeText(end, total)}` : `${gradeText(start, total)} → ${gradeText(end, total)}`],
        });
      }
    }
    if (movement || updated.length) updates.push({ id, name: names.get(id)!, movement, assignments: updated.reverse(), related: related.reverse() });
  }
  return {
    courses: updates.sort((a, b) => Number(Boolean(b.movement)) - Number(Boolean(a.movement)) || a.name.localeCompare(b.name)),
    important,
    courseGrades,
  };
}

export function formatGradeMovement(movement: GradeMovement) {
  return `${fmtPct(movement.before)} → ${fmtPct(movement.after)}`;
}
