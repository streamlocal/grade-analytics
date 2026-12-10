import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MultiLineChart, SERIES_COLORS } from './charts';
import { courseHistoryInRange } from '../utils/history';
import type { CourseSnapshot } from '../models/types';

describe('course history chart', () => {
  it('draws all six unchanged course lines in 7D without creating saved markers at the range boundary', () => {
    const cutoff = Date.parse('2026-10-01T18:00:00Z');
    const series = Array.from({ length: 6 }, (_, index) => {
      const id = `course-${index}`;
      const snapshots: CourseSnapshot[] = ['2026-09-22T12:00:00Z', '2026-10-08T12:00:00Z']
        .map((created_at, i) => ({ id: `${id}-${i}`, course_id: id, created_at,
          score: 90 + index, grade: null, points_possible: null }));
      return { id, name: id, color: SERIES_COLORS[index], points: courseHistoryInRange(snapshots, cutoff) };
    });
    const chart = renderToStaticMarkup(<MultiLineChart series={series} />);
    expect(chart.match(/<path /g)).toHaveLength(6);
    expect(chart.match(/<circle /g)).toHaveLength(6);
    for (const course of series) expect(chart).toContain(`stroke="${course.color}"`);
  });
});
