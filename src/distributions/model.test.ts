import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchCanvasDistribution, type CourseDistribution, type DistributionAssignment,
} from '../../supabase/functions/_shared/providers/canvas-distributions.ts';
import { combineStandings, estimateCourseAt, percentileOnCurve, summarizeCourse } from './model';

const stats = { low: 20, lowerQuartile: 50, median: 70, upperQuartile: 85, high: 100, mean: 69 };
function assignment(id: string, score: number | null, possible = 100, overrides: Partial<DistributionAssignment> = {}): DistributionAssignment {
  return { id, name: id, score, possible, excused: false, omitFromFinal: false, url: 'https://example.instructure.com', statistics: stats, ...overrides };
}
function course(): CourseDistribution {
  return {
    id: 'course', currentScore: 88.25, finalScore: 52.25, weighted: true, schoolGpaModel: true,
    period: null, checkedAt: '2026-11-30T12:00:00Z',
    groups: [
      { id: '1', name: 'Exams', weight: 70, dropLowest: 0, dropHighest: 0, neverDrop: [], assignments: [assignment('exam', 85)] },
      { id: '2', name: 'Homework', weight: 30, dropLowest: 0, dropHighest: 0, neverDrop: [], assignments: [
        assignment('hw', 96, 100, { statistics: { ...stats, mean: 80 } }),
        assignment('future', null, 100, { statistics: null }),
        assignment('excused', 0, 100, { excused: true }),
        assignment('practice', 100, 100, { omitFromFinal: true }),
      ] },
    ],
  };
}

describe('distribution estimates', () => {
  it('uses midpoint ranks for ties and interpolates between Canvas quartiles', () => {
    expect(percentileOnCurve([50, 75, 75, 75, 100], 75)).toBe(0.5);
    expect(percentileOnCurve([20, 50, 70, 85, 100], 77.5)).toBe(0.625);
    const rank = summarizeCourse(course()).groups[0].rank;
    expect(rank?.percentile).toBe(0.75);
  });

  it('applies group weights and keeps the rank based on matched score details', () => {
    const data = course();
    const graded = summarizeCourse(data);
    const all = summarizeCourse(data, false);
    expect(graded.grade).toBe(88.25);
    expect(graded.average).toBeCloseTo(0.7 * 69 + 0.3 * 80);
    expect(all.grade).toBe(52.25);
    expect(all.groups[1].grade).toBeCloseTo(48);
    expect(all.rank?.count).toBe(2);
    expect(all.eligible).toBe(2);
    expect(all.assignments.map(({ source }) => source.id)).toEqual(['exam', 'hw']);
    expect(graded.rank!.topFrom).toBeLessThanOrEqual(graded.rank!.topTo);
  });

  it('estimates grade changes, respects drop groups, and omits excluded work', () => {
    const data = course();
    data.groups[1].dropLowest = 1;
    data.groups[1].assignments.push(assignment('dropped', 10));
    const baseline = summarizeCourse(data);
    expect(baseline.assignments.find(({ source }) => source.id === 'dropped')?.dropped).toBe(true);
    expect(baseline.rank?.count).toBe(2);
    const simulation = summarizeCourse(data, true, { exam: 95 });
    expect(simulation.rank!.percentile).toBeGreaterThan(baseline.rank!.percentile);
    expect(simulation.grade).toBeCloseTo(0.7 * 95 + 0.3 * 96);
    expect(estimateCourseAt(baseline, 95).rank!.percentile).toBeGreaterThan(baseline.rank!.percentile);
    expect(data.groups[0].assignments[0].score).toBe(85);
    expect(combineStandings([{ standing: baseline, level: 'Honors', schoolGpaModel: true }])?.rankedCount).toBe(1);
  });


  it('matches extension parity on skewed quartiles and avoids double-counting combined range', () => {
    const makeSkewed = (id: string, grade: number, mean: number): CourseDistribution => ({
      id, currentScore: grade, finalScore: grade, weighted: false, schoolGpaModel: true,
      period: 'S1', checkedAt: '2026-12-01T14:00:00Z',
      groups: [{
        id: `${id}-g1`, name: 'Assignments', weight: 100, dropLowest: 0, dropHighest: 0, neverDrop: [],
        assignments: Array.from({ length: 10 }, (_, i) => assignment(`${id}-a${i}`, Math.min(100, grade + ((i % 4) - 1.5) * 1.2), 100, {
          statistics: {
            mean: mean + (i % 3 - 1) * 1.5,
            low: Math.max(40, mean - 32),
            lowerQuartile: Math.max(55, mean - 5.5),
            median: Math.min(99, mean + 1.8),
            upperQuartile: Math.min(100, mean + 6.5),
            high: 100,
          },
        })),
      }],
    });
    const rows = [
      { standing: summarizeCourse(makeSkewed('gov', 93.8, 88.8)), level: 'AP' as const, schoolGpaModel: true },
      { standing: summarizeCourse(makeSkewed('theo', 95.46, 89.6)), level: 'Regular' as const, schoolGpaModel: true },
      { standing: summarizeCourse(makeSkewed('eng', 91.3, 88.3)), level: 'Honors' as const, schoolGpaModel: true },
      { standing: summarizeCourse(makeSkewed('lat', 89.3, 91.8)), level: 'Honors' as const, schoolGpaModel: true },
      { standing: summarizeCourse(makeSkewed('calc', 82.6, 85.5)), level: 'AP' as const, schoolGpaModel: true },
    ];
    const combined = combineStandings(rows)!;
    expect(combined.grade).toBeCloseTo(90.492, 2);
    expect(combined.weightedGpa).toBeCloseTo(3.84, 2);
    expect(combined.unweightedGpa).toBeCloseTo(3.54, 2);
    // Extension parity: ~Top 27% with ~5 pt inter-course range (not ~14 pt double-counted range)
    const top = (1 - combined.percentile) * 100;
    expect(top).toBeGreaterThan(25);
    expect(top).toBeLessThan(29);
    expect(combined.topTo - combined.topFrom).toBeLessThan(6.5);
  });

  it('only uses the GPA fallback for the configured school when statistics are absent', () => {
    const data = course();
    data.groups = [];
    const standing = summarizeCourse(data);
    expect(standing.rank).toBeNull();
    expect(standing.average).toBeNull();
    expect(combineStandings([{ standing, level: 'Regular', schoolGpaModel: true }])?.gpaOnly).toBe(true);
    expect(combineStandings([{ standing, level: 'Regular', schoolGpaModel: false }])).toBeNull();
  });
});

describe('Canvas distribution adapter', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('requests the current period, paginates groups and omits unpublished scores', async () => {
    const base = 'https://example.instructure.com';
    const path = '/api/v1/courses/71/assignment_groups';
    const fetchMock = vi.fn(async (url: URL, options: RequestInit) => {
      expect(options.redirect).toBe('error');
      expect(url.origin).toBe(base);
      if (url.pathname.endsWith('/71')) return Response.json({
        apply_assignment_group_weights: true, enrollments: [{ type: 'student', current_grading_period_id: '17',
          current_grading_period_title: 'Quarter 2', current_period_computed_current_score: 0, current_period_computed_final_score: 0 }],
      });
      if (url.searchParams.has('page')) return Response.json([{ id: 4, name: 'Projects', assignments: [] }]);
      expect(url.searchParams.getAll('include[]')).toEqual(['assignments', 'submission', 'score_statistics']);
      expect(url.searchParams.get('grading_period_id')).toBe('17');
      return Response.json([{ id: 3, group_weight: 60, assignments: [{
        id: 11, name: 'Posted', points_possible: 100, submission: { score: 0, posted_at: '2026-10-01' },
        score_statistics: { min: 0, max: 100, mean: 50, lower_q: 25, median: 48, upper_q: 75 },
      }, { id: 12, name: 'Unposted', points_possible: 100, submission: { score: 81, posted_at: null },
        score_statistics: { min: 0, max: 100, mean: 50 },
      }] }], { headers: { Link: `<${base}${path}?page=2>; rel="next"` } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchCanvasDistribution(base, 'test-token', 'course', '71');
    expect(result.period).toBe('Quarter 2');
    expect(result.currentScore).toBe(0);
    expect(result.groups.length).toBe(2);
    expect(result.groups[0].assignments[0].statistics?.median).toBe(48);
    expect(result.groups[0].assignments[1]).toMatchObject({ score: null, statistics: null });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not follow pagination links away from the Canvas resource', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ enrollments: [] }))
      .mockResolvedValueOnce(Response.json([], { headers: { Link: '<https://example.org/other>; rel="next"' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchCanvasDistribution('https://example.instructure.com', 'test-token', 'course', '71')).rejects.toThrow('Canvas did not finish');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
