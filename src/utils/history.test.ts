import { describe, expect, it } from 'vitest';
import { buildGpaHistory, buildGpaTimeline, collapseUnchangedSnapshots, courseHistoryInRange } from './history';
import type { Course, CourseSnapshot, SyncRun } from '../models/types';

const base = '2026-09-22T12:00:00Z';
const iso = (minute: number) => new Date(Date.parse(base) + minute * 60_000).toISOString();
const course = (id: string): Course => ({ id, lms_course_id: id, name: id, course_code: null,
  teacher_names: [], current_score: null, current_grade: null, points_possible: null, tracked: true,
  level: 'Regular', categories: [] });
const snap = (id: string, minute: number, score: number): CourseSnapshot => ({ id: `${id}-${minute}`, course_id: id,
  score, grade: null, points_possible: null, created_at: iso(minute) });
const run = (minute: number): SyncRun => ({ id: String(minute), status: 'complete', stage: 'Complete', error: null,
  started_at: iso(minute - 4), finished_at: iso(minute) });

describe('GPA history', () => {
  it('plots only completed, full-course syncs and connects later changes', () => {
    const points = buildGpaTimeline([course('a'), course('b')], [
      snap('a', 1, 100), snap('b', 2, 80), snap('a', 1442, 90), snap('b', 1443, 80),
    ], [run(1), run(3), run(1444)]);
    expect(points).toHaveLength(2);
    expect(points.map((point) => point.t)).toEqual([iso(3), iso(1444)]);
    expect(points[0].score).toBeGreaterThan(points[1].score);
  });
  it('compares timestamps by instant, not by timezone-string order', () => {
    const first = snap('a', 1, 95);
    first.created_at = first.created_at.replace('Z', '+00:00');
    expect(buildGpaTimeline([course('a')], [first], [run(2)])).toHaveLength(1);
  });
  it('shows how a class percentage can change without changing its GPA share', () => {
    const history = buildGpaHistory([course('a'), course('b')], [
      snap('a', 1, 98.1), snap('b', 2, 90),
      snap('a', 11, 98.4), snap('b', 12, 90),
      snap('a', 21, 97.4), snap('b', 22, 91),
    ], [run(3), run(13), run(23)]);
    expect(history[1].score).toBe(history[0].score);
    expect(history[1].shares.a).toBe(history[0].shares.a);
    const contribution = Object.keys(history[2].shares).reduce((sum, id) =>
      sum + history[2].shares[id] - history[1].shares[id], 0);
    expect(contribution).toBeCloseTo(history[2].score - history[1].score, 3);
  });
  it('merges unchanged snapshots while keeping every grade change', () => {
    const snapshots = [snap('a', 1, 95), snap('a', 10, 95), snap('a', 15, 96), snap('a', 60, 96)];
    const collapsed = collapseUnchangedSnapshots(snapshots);
    expect(collapsed).toHaveLength(3);
    expect(collapsed.map((point) => point.score)).toEqual([95, 96, 96]);
    expect(collapsed.map((point) => point.created_at)).toEqual([iso(1), iso(15), iso(60)]);
  });
  it('keeps both endpoints for a course whose grade never changed', () => {
    const collapsed = collapseUnchangedSnapshots([snap('a', 1, 95), snap('a', 10, 95), snap('a', 60, 95)]);
    expect(collapsed.map((point) => point.created_at)).toEqual([iso(1), iso(60)]);
  });
});

describe('course history ranges', () => {
  it('keeps an unchanged course as a line when only its latest saved marker is in range', () => {
    const snapshots = [snap('a', 1, 91), snap('a', 10, 91), snap('a', 60, 91)];
    expect(courseHistoryInRange(snapshots, Date.parse(iso(30)))).toEqual([
      { t: iso(30), score: 91, boundary: true }, { t: iso(60), score: 91 },
    ]);
  });
  it('uses the latest earlier grade and retains each change inside the range', () => {
    const snapshots = [snap('a', 1, 80), snap('a', 10, 91), snap('a', 20, 91),
      snap('a', 40, 94), snap('a', 50, 92), snap('a', 60, 92)];
    expect(courseHistoryInRange(snapshots.reverse(), Date.parse(iso(30)))).toEqual([
      { t: iso(30), score: 91, boundary: true }, { t: iso(40), score: 94 },
      { t: iso(50), score: 92 }, { t: iso(60), score: 92 },
    ]);
  });
  it('does not invent earlier history for a newly recorded course or duplicate the boundary', () => {
    const snapshots = [snap('a', 40, 91), snap('a', 60, 92)];
    expect(courseHistoryInRange(snapshots, Date.parse(iso(30)))).toEqual([
      { t: iso(40), score: 91 }, { t: iso(60), score: 92 },
    ]);
    expect(courseHistoryInRange([snap('a', 1, 80), ...snapshots], Date.parse(iso(40))))
      .toEqual([{ t: iso(40), score: 91 }, { t: iso(60), score: 92 }]);
  });
  it('preserves the all-time series and handles a range with no saved grades', () => {
    const snapshots = [snap('a', 1, 91), snap('a', 10, 91), snap('a', 60, 92)];
    expect(courseHistoryInRange(snapshots)).toEqual([
      { t: iso(1), score: 91 }, { t: iso(60), score: 92 },
    ]);
    expect(courseHistoryInRange([], Date.parse(iso(30)))).toEqual([]);
    expect(courseHistoryInRange(snapshots, Date.parse(iso(70)))).toEqual([]);
  });
});
