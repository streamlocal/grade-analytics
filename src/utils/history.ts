import type { Course, CourseSnapshot, SyncRun } from '../models/types';
import { overallGpa, qualityPoints } from './gpa';

export interface GpaHistoryPoint {
  t: string;
  score: number;
  // Each class's share of the unrounded average, so differences add up even
  // when the number of graded classes changes between syncs.
  shares: Record<string, number>;
}

// The chart represents grade history, not the number of times the refresh
// button was pressed. Preserve the baseline, every actual change, and the
// latest endpoint. That gives unchanged courses a visible horizontal line and
// changed courses a complete path without a dot for every redundant sync.
export function collapseUnchangedSnapshots(snapshots: CourseSnapshot[]): CourseSnapshot[] {
  const byCourse = new Map<string, CourseSnapshot[]>();
  for (const snapshot of [...snapshots].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
    const series = byCourse.get(snapshot.course_id) ?? [];
    series.push(snapshot);
    byCourse.set(snapshot.course_id, series);
  }
  const compact = [...byCourse.values()].flatMap((series) => {
    if (series.length <= 2) return series;
    const kept = [series[0]];
    for (let index = 1; index < series.length; index++) {
      if (series[index].score !== series[index - 1].score) kept.push(series[index]);
    }
    const latest = series[series.length - 1];
    if (kept[kept.length - 1].id !== latest.id) kept.push(latest);
    return kept;
  });
  return compact.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

// Call with one course's snapshots. Keep the last known grade at the range
// boundary even when its unchanged syncs were removed from the compact series.
// A boundary point draws the line; it is not a newly saved grade marker.
export function courseHistoryInRange(snapshots: CourseSnapshot[], cutoff?: number): {
  t: string; score: number | null; boundary?: boolean;
}[] {
  const points = collapseUnchangedSnapshots(snapshots)
    .map((snapshot) => ({ t: snapshot.created_at, score: snapshot.score }));
  if (cutoff == null) return points;
  const inRange = points.filter((point) => Date.parse(point.t) >= cutoff);
  const earlier = points.filter((point) => Date.parse(point.t) < cutoff);
  const beforeRange = earlier[earlier.length - 1];
  if (!beforeRange || !inRange.length || Date.parse(inRange[0].t) === cutoff) return inRange;
  return [{ t: new Date(cutoff).toISOString(), score: beforeRange.score, boundary: true }, ...inRange];
}

export function collapseUnchangedPoints(points: { t: string; score: number }[]): { t: string; score: number }[] {
  const ordered = [...points].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  if (ordered.length <= 2) return ordered;
  const compact = [ordered[0]];
  for (let index = 1; index < ordered.length; index++) {
    if (ordered[index].score !== ordered[index - 1].score) compact.push(ordered[index]);
  }
  const latest = ordered[ordered.length - 1];
  if (compact[compact.length - 1].t !== latest.t) compact.push(latest);
  return compact;
}

export function buildGpaHistory(courses: Course[], snapshots: CourseSnapshot[], runs: SyncRun[]): GpaHistoryPoint[] {
  const tracked = courses.filter((course) => course.tracked);
  if (!tracked.length) return [];
  const ids = new Set(tracked.map((course) => course.id));
  const orderedSnapshots = snapshots.filter((snapshot) => ids.has(snapshot.course_id))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const completedRuns = runs.filter((run) => run.status === 'complete' && run.finished_at)
    .sort((a, b) => Date.parse(a.finished_at!) - Date.parse(b.finished_at!));
  const latest = new Map<string, number | null>();
  const points: GpaHistoryPoint[] = [];
  let index = 0;
  for (const run of completedRuns) {
    const time = run.finished_at!;
    const runTime = Date.parse(time);
    while (index < orderedSnapshots.length && Date.parse(orderedSnapshots[index].created_at) <= runTime) {
      const snapshot = orderedSnapshots[index++];
      latest.set(snapshot.course_id, snapshot.score);
    }
    // Earlier snapshots may contain only one or two classes. A partial GPA
    // isn't comparable with the student's full course load, so omit it.
    if (latest.size !== tracked.length) continue;
    const grades = tracked.map((course) => ({
      id: course.id,
      score: latest.get(course.id) ?? null,
      level: course.level ?? 'Regular',
    }));
    const score = overallGpa(grades);
    if (score != null) {
      const quality = grades.map((grade) => ({ id: grade.id, points: qualityPoints(grade.score, grade.level) }));
      const count = quality.filter((grade) => grade.points != null).length;
      points.push({
        t: time,
        score,
        shares: Object.fromEntries(quality.map((grade) => [grade.id, grade.points == null ? 0 : grade.points / count])),
      });
    }
  }
  return points;
}

export function buildGpaTimeline(courses: Course[], snapshots: CourseSnapshot[], runs: SyncRun[]): { t: string; score: number }[] {
  return collapseUnchangedPoints(buildGpaHistory(courses, snapshots, runs));
}
