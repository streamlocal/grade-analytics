import { useMemo, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { MultiLineChart, type Series } from '../charts/charts';
import { Card } from '../components/ui';
import { fmtPct } from '../utils/format';
import {
  comparisonMargin, normalQuantile, percentileText, summarizeCourse, topPercentText,
  type ComparedAssignment, type CourseDistribution, type GroupStanding, type Rank,
} from './model';
import { useDistributionPreferences, useDistributions } from './useDistributions';

type Range = Pick<Rank, 'percentile' | 'topFrom' | 'topTo'>;

export function rankRange(rank: Range) {
  const min = Math.max(1, Math.round(rank.topFrom));
  const max = Math.max(1, Math.round(rank.topTo));
  return min === max ? `${percentileText(rank.percentile)} percentile` : `Modeled range: top ${min}–${max}%`;
}

export function RankBadge({ percentile, href }: { percentile: number; href?: string }) {
  const cls = `distribution-badge${percentile >= 0.75 ? ' strong' : ''}`;
  const label = `Est. ${topPercentText(percentile).toLowerCase()}`;
  return href ? <Link className={cls} to={href}>{label}</Link> : <span className={cls}>{label}</span>;
}

export function difference(value: number) {
  return `${value > 0.045 ? '+' : ''}${value.toFixed(1)} pts`;
}

export function GroupTable({ groups }: { groups: GroupStanding[] }) {
  if (!groups.length) return <p className="muted">No graded categories yet.</p>;
  return <div className="distribution-table-scroll" tabIndex={0} role="region" aria-label="Assignment group grades">
    <table className="data distribution-group-table">
      <thead><tr><th scope="col">Category</th><th scope="col">Your grade</th><th scope="col">Class average</th><th scope="col">Estimated standing</th></tr></thead>
      <tbody>{groups.map((group) => <tr key={group.id}>
        <th scope="row">{group.name}{group.weight !== null && <small className="muted"> · {group.weight}% weight</small>}</th>
        <td>{fmtPct(group.grade)}</td><td>{fmtPct(group.average)}</td>
        <td>{group.rank ? <RankBadge percentile={group.rank.percentile} /> : '—'}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export function CourseComparison({ id }: { id: string }) {
  const { entries, refresh } = useDistributions([id]);
  const { preferences } = useDistributionPreferences();
  const entry = entries[id];
  const standing = useMemo(() => preferences.onlyGraded || !entry?.data
    ? entry?.standing : summarizeCourse(entry.data, false), [entry, preferences.onlyGraded]);
  return <Card className="distribution-course-panel">
    <div className="distribution-card-heading">
      <div><h3>Class comparison</h3>{entry?.data?.period && <p className="muted">{entry.data.period}</p>}</div>
      <Link className="btn" to={`/distributions?course=${id}`}>View distributions</Link>
    </div>
    {entry?.error ? <div className="distribution-inline-message" role="status">
      <span>{entry.error}</span><button className="btn" onClick={refresh}>Try again</button>
    </div> : !standing ? <p className="muted" role="status">Checking Canvas for class score details…</p> : <>
      <div className="distribution-course-facts">
        <div><small>Estimated class average</small><strong>{fmtPct(standing.average)}</strong></div>
        <div><small>Estimated class median</small><strong>{fmtPct(standing.rank?.median)}</strong></div>
        {standing.rank && <div><small>Your standing</small><RankBadge percentile={standing.rank.percentile} /></div>}
      </div>
      {standing.rank ? <p className="muted">{rankRange(standing.rank)} · Based on {standing.rank.count} of {standing.eligible} graded assignments.</p>
        : <p className="muted">Canvas hasn’t published usable class statistics for this course.</p>}
      <GroupTable groups={standing.groups} />
    </>}
  </Card>;
}

export function CourseAverageHistory({ id, period }: { id: string; period?: string | null }) {
  const { history, historyLoaded, syncError } = useDistributions([]);
  const courseHistory = history.filter((row) => row.id === id);
  const activePeriod = period === undefined ? courseHistory[courseHistory.length - 1]?.period : period;
  const points = courseHistory.filter((row) => row.period === activePeriod);
  const series: Series[] = [
    { id: 'your-grade', name: 'Your grade', color: 'var(--accent)', points: points.map((row) => ({ t: row.t, score: row.grade })) },
    { id: 'class-average', name: 'Class average', color: 'var(--up)', points: points.map((row) => ({ t: row.t, score: row.average })) },
  ];
  return <section className="distribution-history">
    <h3>Grade and class average history</h3>
    {!historyLoaded ? <p className="muted" role="status">{syncError
      ? 'Saved history is temporarily unavailable.'
      : 'Loading saved history from your account…'}</p>
      : points.length < 2 ? <p className="muted">Your account saves snapshots when Canvas class statistics are checked. The chart appears once snapshots are available for two different days.</p> : <>
      <div className="distribution-legend">
        {series.map((item) => <span key={item.id}><i style={{ background: item.color }} />{item.name}</span>)}
      </div>
      <MultiLineChart series={series} height={200} />
      <p className="muted">Showing snapshots of graded work saved to your account.</p>
    </>}
  </section>;
}

export function BellCurve({ percentile }: { percentile: number }) {
  const width = 430, left = 27, right = 403, bottom = 124;
  const points = Array.from({ length: 81 }, (_, index) => {
    const z = -3 + index * 6 / 80;
    return [left + (right - left) * index / 80, bottom - 92 * Math.exp(-z * z / 2)];
  });
  const path = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x},${y.toFixed(2)}`).join(' ');
  // The horizontal placement uses the percentile of the modeled normal curve.
  const z = normalQuantile(Math.max(0.001, Math.min(0.999, percentile)));
  const marker = Math.max(-3, Math.min(3, z));
  const x = left + (marker + 3) * (right - left) / 6;
  const y = bottom - 92 * Math.exp(-marker * marker / 2);

  return <figure className="distribution-bell">
    <svg viewBox={`0 0 ${width} 156`} role="img" aria-label={`Modeled standing at the ${percentileText(percentile)} percentile`}>
      <line x1={left} x2={right} y1={bottom} y2={bottom} stroke="var(--border)" />
      <line x1={width / 2} x2={width / 2} y1={32} y2={bottom} stroke="var(--muted)" opacity=".34" strokeDasharray="4 5" />
      <path d={`${path} L${right},${bottom} L${left},${bottom} Z`} fill="var(--accent)" fillOpacity=".12" />
      <path d={path} fill="none" stroke="var(--accent)" strokeWidth="2.5" />
      <line x1={x} x2={x} y1={y} y2={bottom} stroke="var(--accent)" strokeWidth="1.5" strokeDasharray="4 4" />
      <circle cx={x} cy={y} r="5.5" fill="var(--accent)" stroke="var(--card)" strokeWidth="2" />
      {[['Lower', left, 'start'], ['Median', width / 2, 'middle'], ['Higher', right, 'end']].map(([text, position, anchor]) =>
        <text key={text} x={position} y="148" textAnchor={anchor as 'start' | 'middle' | 'end'} fill="var(--muted)" fontSize="15">{text}</text>)}
    </svg>
    <figcaption>Modeled standing distribution</figcaption>
  </figure>;
}

export function AssignmentScoreDetails({ assignment, course, onlyGraded }: {
  assignment: ComparedAssignment; course: CourseDistribution; onlyGraded: boolean;
}) {
  const stats = assignment.source.statistics!;
  const [score, setScore] = useState('');
  const [submitted, setSubmitted] = useState<number | null>(null);
  const preview = useMemo(() => submitted === null ? null : summarizeCourse(course, onlyGraded, {
    [assignment.source.id]: submitted,
  }), [assignment.source.id, course, onlyGraded, submitted]);
  const previewAssignment = preview?.assignments.find((item) => item.source.id === assignment.source.id);
  const labels = [
    ['Low', stats.low], ['Lower quartile', stats.lowerQuartile], ['Median', stats.median],
    ['Upper quartile', stats.upperQuartile], ['High', stats.high], ['Mean', stats.mean],
  ] as const;
  const max = Math.max(assignment.possible, stats.high ?? 0, assignment.score);
  const min = Math.min(0, stats.low ?? 0, assignment.score);
  const percentage = (point: number) => `${100 * (point - min) / Math.max(max - min, 1)}%`;
  const position = (point: number | null, left = '--point'): CSSProperties => ({ [left]: point === null ? '0%' : percentage(point) });

  return <div className="distribution-score-details">
    <div className="distribution-boxplot" aria-hidden="true">
      {stats.high !== null && stats.low !== null && <i className="distribution-whisker" style={{ ...position(stats.low, '--from'), ...position(stats.high, '--to') }} />}
      {stats.lowerQuartile !== null && stats.upperQuartile !== null && <i className="distribution-box" style={{ ...position(stats.lowerQuartile, '--from'), ...position(stats.upperQuartile, '--to') }} />}
      {stats.median !== null && <i className="distribution-median" style={position(stats.median)} />}
      <i className="distribution-your-score" style={position(assignment.score)} />
    </div>
    <dl className="distribution-points">{labels.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl>
    <p className="muted">Your score: {assignment.score} of {assignment.possible} · {assignment.quartiles ? 'Published quartiles' : 'Estimated from available statistics'}{assignment.dropped ? ' · Dropped from the course model' : ''}</p>
    <form className="distribution-score-form" onSubmit={(event) => {
      event.preventDefault();
      const value = Number(score);
      if (score.trim() && Number.isFinite(value) && value >= 0) setSubmitted(value);
    }}>
      <label>What-If points<input type="number" step="any" min="0" required placeholder={String(assignment.score)} value={score}
        onChange={(event) => { setScore(event.target.value); setSubmitted(null); }} /></label>
      <button className="btn" type="submit">Preview score</button>
    </form>
    {previewAssignment && preview && <p className="distribution-preview-result" role="status">
      Assignment: <strong>{topPercentText(previewAssignment.percentile)}</strong>
      {preview.grade !== null && <> · Course grade: <strong>{fmtPct(preview.grade)}</strong></>}
      {preview.rank && <> · Course standing: <strong>{topPercentText(preview.rank.percentile)}</strong></>}
    </p>}
    <a href={assignment.source.url} target="_blank" rel="noopener noreferrer">Open assignment in Canvas</a>
  </div>;
}

export function AssignmentSummary({ assignment }: { assignment: ComparedAssignment }) {
  const margin = comparisonMargin(assignment);
  return <span className="muted">
    {fmtPct(assignment.score / assignment.possible * 100)} yours · {fmtPct(assignment.median / assignment.possible * 100)} {assignment.publishedMedian ? 'median' : 'est. median'}
    {' · '}<span className={margin >= 0 ? 'delta-up' : 'delta-down'}>{difference(margin)}</span>
  </span>;
}
