import { useMemo, useState, type CSSProperties } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Card, Empty, Skeleton } from '../components/ui';
import { useCourses } from '../hooks/useData';
import type { Course } from '../models/types';
import { fmtDateTime, fmtPct } from '../utils/format';
import {
  AssignmentScoreDetails, AssignmentSummary, BellCurve, CourseAverageHistory,
  difference, GroupTable, RankBadge, rankRange,
} from '../distributions/components';
import {
  combineStandings, comparisonMargin, estimateCourseAt, summarizeCourse, topPercentText,
  type CombinedStanding, type ComparedAssignment, type CourseDistribution, type CourseStanding,
} from '../distributions/model';
import { useDistributionPreferences, useDistributions } from '../distributions/useDistributions';

interface CourseRow {
  course: Course;
  data?: CourseDistribution;
  standing?: CourseStanding;
  loading?: boolean;
  error?: string;
}

type RankedAssignment = ComparedAssignment & { course: Course; distribution: CourseDistribution };
type AssignmentSort = 'margin' | 'toughest' | 'percentile' | 'course';
type Chart = 'margin' | 'toughest';

function marginOrder(a: RankedAssignment, b: RankedAssignment) {
  return comparisonMargin(b) - comparisonMargin(a) || b.percentile - a.percentile;
}

function difficultyOrder(a: RankedAssignment, b: RankedAssignment) {
  return a.median / a.possible - b.median / b.possible || b.percentile - a.percentile;
}

function sortAssignments(order: AssignmentSort) {
  if (order === 'margin') return marginOrder;
  if (order === 'toughest') return difficultyOrder;
  if (order === 'percentile') return (a: RankedAssignment, b: RankedAssignment) => b.percentile - a.percentile;
  return (a: RankedAssignment, b: RankedAssignment) => a.course.name.localeCompare(b.course.name) || a.source.name.localeCompare(b.source.name);
}

function assignmentKey(item: RankedAssignment) {
  return `${item.course.id}:${item.source.id}`;
}

function collectAssignments(rows: CourseRow[]) {
  const byId = new Map<string, RankedAssignment>();
  for (const { course, standing, data } of rows) {
    if (!data || !standing) continue;
    for (const item of standing.assignments) {
      const row = { ...item, course, distribution: data };
      byId.set(assignmentKey(row), row);
    }
  }
  return [...byId.values()];
}

export default function Distributions() {
  const [params, setParams] = useSearchParams();
  const assignmentsView = params.get('view') === 'assignments';
  const requestedCourse = params.get('course');
  const targetAssignment = params.get('assignment');
  const { courses, loading, error } = useCourses();
  const tracked = useMemo(() => courses.filter((course) => course.tracked && course.level !== 'Free'), [courses]);
  const courseId = tracked.some((course) => course.id === requestedCourse) ? requestedCourse : null;
  const { preferences, changePreferences, syncError } = useDistributionPreferences();
  const { entries, refresh } = useDistributions(tracked.map((course) => course.id));
  const [whatIf, setWhatIf] = useState(false);
  const [scenarios, setScenarios] = useState<Record<string, number>>({});

  function updateView(assignments: boolean, course: string | null = courseId) {
    const next = new URLSearchParams();
    if (assignments) next.set('view', 'assignments');
    if (course) next.set('course', course);
    setParams(next);
  }

  const rows = useMemo(() => tracked.map((course): CourseRow => {
    const entry = entries[course.id];
    return {
      course, ...entry,
      standing: entry?.data && !preferences.onlyGraded ? summarizeCourse(entry.data, false) : entry?.standing,
    };
  }), [tracked, entries, preferences.onlyGraded]);

  const included = rows.filter((row) => !preferences.excluded.includes(row.course.id));
  const excluded = rows.filter((row) => preferences.excluded.includes(row.course.id));
  const scoped = courseId ? rows.filter(({ course }) => course.id === courseId) : included;
  const selectedCourse = courseId ? scoped[0] : null;
  const assignments = collectAssignments(scoped);
  const isLoading = rows.some((row) => row.loading || (!row.data && !row.error));
  const scopedLoading = scoped.some((row) => row.loading || (!row.data && !row.error));
  const loaded = rows.filter((row) => !row.loading && (row.data || row.error)).length;
  const checkedTimes = rows.flatMap((row) => row.data ? [row.data.checkedAt] : []).sort();
  const checked = checkedTimes[checkedTimes.length - 1];

  function toggleExclusion(id: string) {
    changePreferences({
      excluded: preferences.excluded.includes(id)
        ? preferences.excluded.filter((course) => course !== id)
        : [...preferences.excluded, id],
    });
  }

  function standings(simulated: boolean) {
    return included.flatMap(({ course, data, standing }) => {
      if (!data || !standing) return [];
      const simulatedGrade = simulated ? scenarios[course.id] : undefined;
      return [{ standing: simulatedGrade === undefined ? standing : estimateCourseAt(standing, simulatedGrade),
        level: course.level ?? 'Regular', schoolGpaModel: data.schoolGpaModel }];
    });
  }

  const baseline = combineStandings(standings(false));
  const combined = whatIf && Object.keys(scenarios).length ? combineStandings(standings(true)) : baseline;

  return <main className="distributions-page">
    <header className="page-heading distribution-page-heading">
      <div><h1>Distributions</h1><p className="page-subtitle">Compare your Canvas grades with published class scores.</p></div>
      <button className="btn" type="button" onClick={refresh} disabled={loading || isLoading || !rows.length}>
        {isLoading ? 'Refreshing Canvas…' : 'Refresh Canvas'}
      </button>
    </header>
    {syncError && <p className="error" role="status">{syncError}</p>}
    {loading && !rows.length ? <Skeleton lines={5} /> : error && !rows.length ? <div className="error" role="alert">{error}</div> :
      !rows.length ? <Empty title="No tracked courses" hint="Choose your Canvas courses in Settings to see their distributions." /> : <>
      <div className="distribution-topline">
        <div className="distribution-switch" role="group" aria-label="Distributions view">
          <button type="button" aria-pressed={!assignmentsView} onClick={() => updateView(false)}>Overview</button>
          <button type="button" aria-pressed={assignmentsView} onClick={() => updateView(true)}>Assignments</button>
        </div>
        <span className="muted" role="status">{isLoading ? `Checking Canvas · ${loaded} / ${rows.length} courses`
          : checked ? `Last checked ${fmtDateTime(checked)}` : 'Canvas score details unavailable'}</span>
      </div>
      <div className="distribution-controls">
        <label className="distribution-course-select">Course
          <select value={courseId ?? ''} onChange={(event) => updateView(assignmentsView, event.target.value || null)}>
            <option value="">All included courses</option>
            {rows.map(({ course }) => <option key={course.id} value={course.id}>{course.name}{preferences.excluded.includes(course.id) ? ' (excluded)' : ''}</option>)}
          </select>
        </label>
        <label className="distribution-check"><input type="checkbox" checked={preferences.onlyGraded}
          onChange={(event) => { changePreferences({ onlyGraded: event.target.checked }); setScenarios({}); }} />Graded assignments only</label>
        <details className="distribution-preferences">
          <summary>View options</summary>
          <label className="distribution-check"><input type="checkbox" checked={preferences.badges}
            onChange={(event) => changePreferences({ badges: event.target.checked })} />Show estimated rank on Dashboard</label>
        </details>
      </div>

      {scoped.some((row) => row.error) && <div className="distribution-inline-message" role="status">
        <div><strong>Some course details are unavailable</strong>
          <ul>{scoped.filter((row) => row.error).map(({ course, error: courseError }) => <li key={course.id}>{course.name} · {courseError}</li>)}</ul>
        </div>
        <button className="btn" type="button" onClick={refresh} disabled={isLoading}>Retry Canvas</button>
      </div>}

      {assignmentsView ? <AssignmentsView key={courseId ?? 'all'} assignments={assignments}
        selected={targetAssignment} loading={scopedLoading} onlyGraded={preferences.onlyGraded}
        hideCompletion={preferences.hideCompletion} onHideCompletion={(value) => changePreferences({ hideCompletion: value })} /> : <>
        {!selectedCourse && <StandingOverview value={combined} baseline={whatIf ? baseline : null} loading={scopedLoading} />}
        {!scoped.length && <Empty title="All courses are excluded" hint="Restore a course below to see its comparisons." />}
        {scoped.length > 0 && <div className="distribution-section-heading">
          <div><h2>{selectedCourse ? 'Course breakdown' : 'Course standings'}</h2>
            <p className="muted">{whatIf ? 'What-If scores are simulated in this browser.' : 'Open a course for category grades and history.'}</p></div>
          <div className="distribution-actions">
            {whatIf && <button type="button" className="btn" disabled={!Object.keys(scenarios).length} onClick={() => setScenarios({})}>Reset scores</button>}
            <button type="button" className={`btn${whatIf ? ' primary' : ''}`} aria-pressed={whatIf}
              onClick={() => { setWhatIf(!whatIf); if (whatIf) setScenarios({}); }}>What-If mode</button>
          </div>
        </div>}
        <div className={`distribution-course-grid${selectedCourse ? ' distribution-single-course' : ''}`}>
          {scoped.map((row) => <CourseCard key={row.course.id} row={row}
            expanded={Boolean(selectedCourse)} whatIf={whatIf ? scenarios[row.course.id] : undefined}
            showWhatIf={whatIf} onWhatIf={(value) => setScenarios((old) => ({ ...old, [row.course.id]: value }))}
            excluded={preferences.excluded.includes(row.course.id)} onToggleExclusion={() => toggleExclusion(row.course.id)} />)}
        </div>
        {assignments.length > 0 && <Highlights assignments={assignments.filter((assignment) =>
          !assignment.dropped && (!preferences.hideCompletion || !assignment.completion))}
          onViewAll={() => updateView(true)} />}
      </>}

      {excluded.length > 0 && <Card className="distribution-excluded">
        <h2>Excluded courses</h2>
        <div className="distribution-excluded-list">{excluded.map(({ course }) => <div key={course.id}>
          <Link to={`/distributions?course=${course.id}`}>{course.name}</Link>
          <button className="btn" type="button" onClick={() => toggleExclusion(course.id)}>Restore</button>
        </div>)}</div>
      </Card>}

      <details className="distribution-method">
        <summary>How the estimates work</summary>
        <p>Assignment ranks use Canvas’s published score ranges and quartiles. When Canvas only publishes a mean and range, the estimate uses those instead. Course estimates match your scores to the same assignments with class statistics and apply Canvas category weights where available.</p>
        <p>The modeled range reflects different assumptions about how students’ scores move together. Assignment drop rules, curves and gaps in published data can affect the estimate. The Ignatius GPA fallback uses the extension’s GPA model when there are no class statistics.</p>
      </details>
    </>}
  </main>;
}

function StandingOverview({ value, baseline, loading }: { value: CombinedStanding | null; baseline: CombinedStanding | null; loading: boolean }) {
  if (!value) return <Card className="distribution-hero-empty">
    <h2>Combined standing</h2>
    {loading ? <p className="muted" role="status">Loading published score details…</p> : <p className="muted">A standing appears when Canvas publishes usable scores for an included course.</p>}
  </Card>;
  return <Card className="distribution-hero">
    <div className="distribution-hero-copy">
      <h2>Combined estimated standing</h2>
      <strong className="distribution-hero-number">{topPercentText(value.percentile)}</strong>
      <p className="distribution-hero-range">{rankRange(value)}</p>
      <p className="muted">{value.gpaOnly ? 'GPA-only estimate' : `Class statistics from ${value.rankedCount} course${value.rankedCount === 1 ? '' : 's'}`}{loading ? ' · Still checking courses' : ''}</p>
      {baseline && value.percentile !== baseline.percentile && <p className="distribution-preview-result">Original estimate: {topPercentText(baseline.percentile)}</p>}
      <dl className="distribution-hero-metrics">
        <div><dt>Your average</dt><dd>{fmtPct(value.grade)}</dd></div>
        <div><dt>Class average</dt><dd>{fmtPct(value.average)}</dd></div>
        {value.weightedGpa !== null && <div><dt>Weighted GPA</dt><dd>{value.weightedGpa.toFixed(2)}</dd></div>}
        {value.unweightedGpa !== null && <div><dt>Unweighted GPA</dt><dd>{value.unweightedGpa.toFixed(2)}</dd></div>}
      </dl>
      {value.honors && <span className="distribution-badge strong">{value.honors}</span>}
    </div>
    <BellCurve percentile={value.percentile} />
  </Card>;
}

function CourseCard({ row: { course, data, standing, loading, error }, expanded, showWhatIf, whatIf, onWhatIf, excluded, onToggleExclusion }: {
  row: CourseRow; expanded: boolean; showWhatIf: boolean; whatIf?: number;
  onWhatIf: (value: number) => void; excluded: boolean; onToggleExclusion: () => void;
}) {
  const value = standing && whatIf !== undefined ? estimateCourseAt(standing, whatIf) : standing;
  const rank = value?.rank;
  const delta = rank && value?.average != null ? rank.matchedGrade - value.average : null;

  return <Card className="distribution-course-card">
    <div className="distribution-card-heading">
      <div><h3><Link to={`/course/${course.id}`}>{course.name}</Link></h3>
        {data?.period && <p className="muted">{data.period}</p>}</div>
      {rank && <RankBadge percentile={rank.percentile} />}
    </div>
    {error ? <p className="muted">{error}</p> : !value ? <p className="muted" role="status">Loading Canvas score details…</p> : <>
      <div className="distribution-course-facts">
        <div><small>{whatIf === undefined ? 'Your Canvas grade' : 'What-If grade'}</small><strong>{fmtPct(value.grade)}</strong></div>
        <div><small>Est. class average</small><strong>{fmtPct(value.average)}</strong></div>
        <div><small>Est. class median</small><strong>{fmtPct(rank?.median)}</strong></div>
      </div>
      {rank ? <div className="distribution-coverage">
        <strong>{rankRange(rank)}</strong>
        <span>{rank.count} of {value.eligible} graded assignments · {rank.quartiles} with quartiles</span>
        {delta !== null && <span className={delta >= 0 ? 'delta-up' : 'delta-down'}>{difference(delta)} vs. class average on matched work</span>}
        {value.hasDropRules && <span>{value.droppedCount} dropped by modeled assignment rules</span>}
      </div> : <p className="muted">{loading ? 'Refreshing score details…' : 'Canvas hasn’t published usable score details for this course.'}</p>}
      {showWhatIf && standing?.grade != null && <label className="distribution-slider">
        <span>What-If grade</span><output>{fmtPct(value.grade)}</output>
        <input type="range" min="0" max={Math.max(105, Math.ceil(standing.grade))} step="0.1" value={value.grade ?? 0}
          aria-label={`What-If grade for ${course.name}`}
          onChange={(event) => onWhatIf(Number(event.target.value))} />
      </label>}
    </>}
    {expanded ? <div className="distribution-course-breakdown">
      {!error && value && <><h3>Assignment groups</h3><GroupTable groups={value.groups} /></>}
      <CourseAverageHistory id={course.id} period={data?.period} />
    </div> : <details className="distribution-course-breakdown">
      <summary>{!error && value ? 'Assignment groups and history' : 'Grade and class average history'}</summary>
      {!error && value && <GroupTable groups={value.groups} />}
      <CourseAverageHistory id={course.id} period={data?.period} />
    </details>}
    <div className="distribution-card-footer">
      <Link to={`/distributions?view=assignments&course=${course.id}`}>Assignment distributions</Link>
      <button className="btn ghost" type="button" onClick={onToggleExclusion}>{excluded ? 'Include course' : 'Exclude from combined rank'}</button>
    </div>
  </Card>;
}

function Highlights({ assignments, onViewAll }: { assignments: RankedAssignment[]; onViewAll: () => void }) {
  if (!assignments.length) return null;
  return <section>
    <div className="distribution-section-heading"><h2>Assignment highlights</h2><button className="btn" onClick={onViewAll}>View all assignments</button></div>
    <div className="distribution-two-col">
      {([
        ['Strongest performances', [...assignments].sort((a, b) => b.percentile - a.percentile || marginOrder(a, b))],
        ['Toughest assignments', [...assignments].sort(difficultyOrder)],
      ] as const).map(([heading, ranked]) => <Card key={heading}>
        <h3>{heading}</h3>
        <div className="distribution-highlights">{ranked.slice(0, 5).map((item) => <div key={assignmentKey(item)}>
          <div><Link to={`/distributions?view=assignments&course=${item.course.id}&assignment=${item.source.id}`}>{item.source.name}</Link>
            <small>{item.course.name}</small><AssignmentSummary assignment={item} /></div>
          <RankBadge percentile={item.percentile} />
        </div>)}</div>
      </Card>)}
    </div>
  </section>;
}

interface Bin { label: string; rows: RankedAssignment[] }

function histogram(assignments: RankedAssignment[], kind: Chart): Bin[] {
  const isMargin = kind === 'margin';
  const bins: Bin[] = (isMargin
    ? ['≤0', '0–5', '5–10', '10–15', '15–20', '20+']
    : ['0–19', '20–39', '40–59', '60–79', '80–100']).map((label) => ({ label, rows: [] }));
  const sample = [...assignments].sort(isMargin ? marginOrder : difficultyOrder).slice(0, Math.ceil(assignments.length * 0.25));
  for (const item of sample) {
    const index = isMargin
      ? Math.max(0, Math.min(5, Math.ceil(comparisonMargin(item) / 5)))
      : Math.min(4, Math.floor(item.percentile * 5));
    bins[index].rows.push(item);
  }
  return bins;
}

function Histogram({ title, unit, bins, selected, onSelect }: {
  title: string; unit: string; bins: Bin[]; selected?: number; onSelect: (index: number) => void;
}) {
  const peak = Math.max(1, ...bins.map((bin) => bin.rows.length));
  const total = bins.reduce((sum, bin) => sum + bin.rows.length, 0);
  return <Card className="distribution-histogram-card">
    <h3>{title}</h3>
    <p className="muted">{total} assignment{total === 1 ? '' : 's'} in the top 25% of this view</p>
    <div className="distribution-histogram" role="group" aria-label={title}>
      {bins.map((bin, i) => <button key={bin.label} type="button" disabled={!bin.rows.length}
        aria-pressed={selected === i} aria-label={`${bin.label} ${unit}, ${bin.rows.length} assignments`}
        style={{ '--bar-height': `${100 * bin.rows.length / peak}%` } as CSSProperties} onClick={() => onSelect(i)}>
        <span className="distribution-bar-space"><span className="distribution-bar"><b>{bin.rows.length || ''}</b></span></span>
        <span className="distribution-bin-label">{bin.label}</span>
      </button>)}
    </div>
    <p className="distribution-histogram-unit">{unit}</p>
  </Card>;
}

const pageSize = 25;

function AssignmentsView({ assignments, selected, loading, onlyGraded, hideCompletion, onHideCompletion }: {
  assignments: RankedAssignment[]; selected: string | null; loading: boolean;
  onlyGraded: boolean; hideCompletion: boolean; onHideCompletion: (value: boolean) => void;
}) {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<AssignmentSort>('margin');
  const [filter, setFilter] = useState<{ kind: Chart; index: number } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [closedTarget, setClosedTarget] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const normalized = search.trim().toLocaleLowerCase();
  const eligible = assignments.filter((item) =>
    item.source.id === selected ||
    ((!hideCompletion || !item.completion) && `${item.source.name} ${item.course.name} ${item.group.name}`.toLocaleLowerCase().includes(normalized)));
  const chartAssignments = eligible.filter((item) => !item.dropped);
  const histograms = { margin: histogram(chartAssignments, 'margin'), toughest: histogram(chartAssignments, 'toughest') };
  const activeBin = filter ? histograms[filter.kind][filter.index] : null;
  const top = eligible.find((item) => item.source.id === selected);
  const selectedKey = top ? assignmentKey(top) : null;
  const openKey = open ?? (closedTarget !== selectedKey ? selectedKey : null);
  const displayed = [...(activeBin ? activeBin.rows : eligible)].sort(sortAssignments(sort));
  const selectedIndex = top && !filter ? displayed.indexOf(top) : -1;
  if (selectedIndex > 0) displayed.unshift(...displayed.splice(selectedIndex, 1));
  const pages = Math.max(1, Math.ceil(displayed.length / pageSize));
  const showPage = Math.min(page, pages - 1);
  const pageItems = displayed.slice(showPage * pageSize, (showPage + 1) * pageSize);

  function selectBin(kind: Chart, index: number) {
    setFilter(filter?.kind === kind && filter.index === index ? null : { kind, index });
    setSort(kind);
    setPage(0);
  }

  return <section className="distribution-assignment-view" aria-label="Assignment distributions">
    <div className="distribution-assignment-controls">
      <label>Search assignments<input type="search" value={search} onChange={(event) => {
        setSearch(event.target.value); setPage(0); setFilter(null);
      }} placeholder="Assignment or course name" /></label>
      <label>Sort by<select value={sort} onChange={(event) => { setSort(event.target.value as AssignmentSort); setPage(0); }}>
        <option value="margin">Largest margin above median</option><option value="toughest">Lowest class median</option>
        <option value="percentile">Highest estimated percentile</option><option value="course">Course and assignment</option>
      </select></label>
      <label className="distribution-check"><input type="checkbox" checked={hideCompletion}
        onChange={(event) => { onHideCompletion(event.target.checked); setPage(0); setFilter(null); }} />Hide completion assignments</label>
    </div>
    {chartAssignments.length > 0 && <div className="distribution-two-col">
      <Histogram title="Strongest performances" unit="Points above class median" bins={histograms.margin}
        selected={filter?.kind === 'margin' ? filter.index : undefined} onSelect={(index) => selectBin('margin', index)} />
      <Histogram title="Standing on the toughest assignments" unit="Estimated percentile" bins={histograms.toughest}
        selected={filter?.kind === 'toughest' ? filter.index : undefined} onSelect={(index) => selectBin('toughest', index)} />
    </div>}
    <div className="distribution-section-heading">
      <div><h2>Assignment score details</h2>
        <p className="muted" role="status">{displayed.length} assignment{displayed.length === 1 ? '' : 's'}{loading ? ' · Checking Canvas' : ''}</p></div>
      {activeBin && <button className="btn" onClick={() => { setFilter(null); setPage(0); }}>Clear chart filter</button>}
    </div>
    {pageItems.length === 0 ? (loading ? <Skeleton /> : <Empty title="No matching score details"
      hint={assignments.length ? 'Try another search or include completion assignments.' : 'Canvas shows comparisons once your score and class statistics are published.'} />) :
      <Card className="distribution-assignment-list">{pageItems.map((item) => {
        const key = assignmentKey(item);
        const expanded = openKey === key;
        return <article className="distribution-assignment" key={key}>
          <button type="button" className="distribution-assignment-row" aria-expanded={expanded} onClick={() => {
            if (expanded) { setOpen(null); setClosedTarget(key); }
            else { setOpen(key); if (selectedKey) setClosedTarget(selectedKey); }
          }}>
            <span className="distribution-assignment-name"><strong>{item.source.name}</strong><small>{item.course.name} · {item.group.name}</small></span>
            <AssignmentSummary assignment={item} />
            <RankBadge percentile={item.percentile} />
          </button>
          {expanded && <AssignmentScoreDetails assignment={item} course={item.distribution} onlyGraded={onlyGraded} />}
        </article>;
      })}</Card>}
    {pages > 1 && <div className="distribution-pagination">
      <button className="btn" type="button" disabled={showPage === 0} onClick={() => setPage(showPage - 1)}>Previous</button>
      <span className="muted">Page {showPage + 1} of {pages}</span>
      <button className="btn" type="button" disabled={showPage + 1 >= pages} onClick={() => setPage(showPage + 1)}>Next</button>
    </div>}
  </section>;
}
