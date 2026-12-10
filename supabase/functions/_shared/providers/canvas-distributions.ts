// The Canvas API exposes aggregate score statistics with the caller's own
// submission. There is no request for a roster or another student's grades.
export interface ScoreStatistics {
  low: number | null;
  lowerQuartile: number | null;
  median: number | null;
  upperQuartile: number | null;
  high: number | null;
  mean: number;
}

export interface DistributionAssignment {
  id: string;
  name: string;
  score: number | null;
  possible: number | null;
  excused: boolean;
  omitFromFinal: boolean;
  url: string;
  statistics: ScoreStatistics | null;
}

export interface DistributionGroup {
  id: string;
  name: string;
  weight: number;
  dropLowest: number;
  dropHighest: number;
  neverDrop: string[];
  assignments: DistributionAssignment[];
}

export interface CourseDistribution {
  id: string;
  currentScore: number | null;
  finalScore: number | null;
  period: string | null;
  weighted: boolean;
  schoolGpaModel: boolean;
  checkedAt: string;
  groups: DistributionGroup[];
}

export type DistributionResult = { id: string; data: CourseDistribution } | { id: string; error: string };
export const distributionBatchSize = 4;

interface Enrollment {
  type?: string;
  role?: string;
  current_grading_period_id?: string | number | null;
  current_grading_period_title?: string | null;
  current_period_computed_current_score?: number | null;
  current_period_computed_final_score?: number | null;
  computed_current_score?: number | null;
  computed_final_score?: number | null;
}

interface CanvasCourse {
  apply_assignment_group_weights?: boolean;
  enrollments?: Enrollment[];
}

interface CanvasStatistics {
  min?: number | null;
  lower_q?: number | null;
  median?: number | null;
  upper_q?: number | null;
  max?: number | null;
  mean?: number | null;
}

interface CanvasAssignment {
  id: string | number;
  name?: string;
  points_possible?: number | null;
  omit_from_final_grade?: boolean;
  grading_type?: string;
  submission?: { score?: number | null; excused?: boolean; posted_at?: string | null };
  score_statistics?: CanvasStatistics | null;
}

interface CanvasGroup {
  id: string | number;
  name?: string;
  group_weight?: number | null;
  rules?: {
    drop_lowest?: number | null;
    drop_highest?: number | null;
    never_drop?: (string | number)[];
  } | null;
  assignments?: CanvasAssignment[];
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function positiveInteger(value: unknown): number {
  return Math.max(0, Math.trunc(numberOrNull(value) ?? 0));
}

function canvasId(value: unknown): string | null {
  const id = String(value ?? '');
  return /^[1-9]\d{0,24}$/.test(id) ? id : null;
}

function statisticsOf(stats: CanvasStatistics | null | undefined): ScoreStatistics | null {
  const mean = numberOrNull(stats?.mean);
  if (mean === null) return null;
  return {
    mean,
    low: numberOrNull(stats?.min),
    lowerQuartile: numberOrNull(stats?.lower_q),
    median: numberOrNull(stats?.median),
    upperQuartile: numberOrNull(stats?.upper_q),
    high: numberOrNull(stats?.max),
  };
}

async function getCanvasJson<T>(url: URL, token: string): Promise<{ data: T; link: string }> {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json+canvas-string-ids' },
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
  });
  if (response.status === 401) throw new Error('Invalid or expired Canvas token.');
  if (response.status === 403 || response.status === 404) throw new Error('This course is unavailable in Canvas.');
  if (response.status === 429) throw new Error('Canvas is receiving too many requests. Try refreshing in a moment.');
  if (!response.ok) throw new Error('Canvas could not load score details for this course.');
  const body = (await response.text()).replace(/^while\(1\);\s*/, '');
  return { data: JSON.parse(body) as T, link: response.headers.get('link') ?? '' };
}

async function getGroups(firstPage: URL, token: string): Promise<CanvasGroup[]> {
  const groups: CanvasGroup[] = [];
  const seen = new Set<string>();
  let next: URL | null = firstPage;
  while (next) {
    if (next.origin !== firstPage.origin || next.pathname !== firstPage.pathname ||
        next.username || next.password || seen.has(next.href) || seen.size >= 20) {
      throw new Error('Canvas did not finish loading assignment groups.');
    }
    seen.add(next.href);
    const page: { data: CanvasGroup[]; link: string } = await getCanvasJson<CanvasGroup[]>(next, token);
    if (!Array.isArray(page.data)) throw new Error('Canvas returned an unexpected assignment group list.');
    groups.push(...page.data);
    const nextLink: string | undefined = page.link.match(/<([^>]+)>;\s*rel="?next"?(?:\s*[,;]|\s*$)/i)?.[1];
    next = nextLink ? new URL(nextLink, next) : null;
  }
  return groups;
}

export async function fetchCanvasDistribution(
  baseUrl: string, token: string, portalId: string, lmsId: string,
): Promise<CourseDistribution> {
  const base = new URL(baseUrl);
  if (base.protocol !== 'https:' || base.username || base.password || !canvasId(lmsId)) {
    throw new Error('This Canvas connection could not be used to load score details.');
  }
  const coursePath = `/api/v1/courses/${lmsId}`;
  const courseUrl = new URL(coursePath, base);
  courseUrl.searchParams.append('include[]', 'total_scores');
  courseUrl.searchParams.append('include[]', 'current_grading_period_scores');
  const { data: course } = await getCanvasJson<CanvasCourse>(courseUrl, token);
  const enrollment = course.enrollments?.find((entry) =>
    entry.type?.toLowerCase() === 'student' || entry.type === 'StudentEnrollment' || entry.role === 'StudentEnrollment');
  const periodId = canvasId(enrollment?.current_grading_period_id);

  const groupsUrl = new URL(`${coursePath}/assignment_groups`, base);
  groupsUrl.searchParams.set('per_page', '100');
  for (const include of ['assignments', 'submission', 'score_statistics']) groupsUrl.searchParams.append('include[]', include);
  for (const field of ['description', 'rubric', 'attachments', 'needs_grading_count']) groupsUrl.searchParams.append('exclude_response_fields[]', field);
  if (periodId) {
    groupsUrl.searchParams.set('grading_period_id', periodId);
    groupsUrl.searchParams.set('scope_assignments_to_student', 'true');
  }
  const groups = await getGroups(groupsUrl, token);

  return {
    id: portalId,
    currentScore: numberOrNull(periodId ? enrollment?.current_period_computed_current_score : enrollment?.computed_current_score),
    finalScore: numberOrNull(periodId ? enrollment?.current_period_computed_final_score : enrollment?.computed_final_score),
    period: periodId ? enrollment?.current_grading_period_title || 'Current grading period' : null,
    weighted: course.apply_assignment_group_weights === true,
    schoolGpaModel: base.hostname === 'saintignatius.instructure.com',
    checkedAt: new Date().toISOString(),
    groups: groups.flatMap((group) => {
      const id = canvasId(group.id);
      if (!id) return [];
      return [{
        id,
        name: group.name || 'Assignments',
        weight: Math.max(0, numberOrNull(group.group_weight) ?? 0),
        dropLowest: positiveInteger(group.rules?.drop_lowest),
        dropHighest: positiveInteger(group.rules?.drop_highest),
        neverDrop: (group.rules?.never_drop ?? []).map(String),
        assignments: (group.assignments ?? []).flatMap((assignment) => {
          const assignmentId = canvasId(assignment.id);
          if (!assignmentId) return [];
          const submission = assignment.submission;
          const excused = Boolean(submission?.excused);
          const score = excused || submission?.posted_at === null ? null : numberOrNull(submission?.score);
          return [{
            id: assignmentId,
            name: assignment.name || 'Assignment',
            score,
            possible: numberOrNull(assignment.points_possible),
            excused,
            omitFromFinal: assignment.omit_from_final_grade === true || assignment.grading_type === 'not_graded',
            url: new URL(`/courses/${lmsId}/assignments/${assignmentId}`, base).href,
            statistics: score === null ? null : statisticsOf(assignment.score_statistics),
          }];
        }),
      }];
    }),
  };
}
