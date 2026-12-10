import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { GradeExplanations, SyncChanges } from './BetaInsights';
import type { CourseUpdate } from '../utils/changeSummary';

vi.mock('../services/supabaseClient', () => ({ supabase: {} }));

const quiz = { id: 'quiz', name: 'Quiz', details: ['Graded 14/15'] };
const updates: CourseUpdate[] = [{
  id: 'math', name: 'Precalculus', movement: { before: 88, after: 89 },
  assignments: [quiz, { id: 'exam', name: 'Exam', details: ['Due Dec 12'] }],
  related: [quiz],
}];

it('renders one class and assignment entry with its explanation and one catch-up action', () => {
  const html = renderToStaticMarkup(<SyncChanges updates={updates} explain loading={false} error={null}
    action={<button type="button">Mark all as seen</button>} />);
  expect(html.match(/Precalculus/g)).toHaveLength(1);
  expect(html.match(/Quiz/g)).toHaveLength(1);
  expect(html.match(/Mark all as seen/g)).toHaveLength(1);
  expect(html).toContain('88.0% → 89.0%');
  expect(html).toContain('May have contributed to the course grade');
  expect(html).toContain('Due Dec 12');
});

it('shows matching scores when explanations are enabled on their own', () => {
  const html = renderToStaticMarkup(<GradeExplanations updates={updates} loading={false} error={null} />);
  expect(html).toContain('Grade-change explanations');
  expect(html).toContain('Graded 14/15');
  expect(html).not.toContain('Due Dec 12');
});
